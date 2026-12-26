//! Where each station stands on its track: through stations set off-centre towards the line, and
//! every station point on dry land outside lakes and river channels.

use super::emit::Emit;
use super::rules::{STATION_OFF_CENTRE_SHARE, STATION_SIGHT_CELLS};
use super::services_rules::THROUGH_RUNNING_MAX_TURN_DEG;
use crate::core::Settlement;
use crate::gen::polities::rendered_dry_land_index::RenderedDryLandIndex;
use crate::gen::road_graph::lake_dry_index::LakePolygonIndex;
use crate::gen::road_graph::river_crossing_index::RiverCrossingIndex;
use crate::gen::voronoi_geom::find_nearest_cell;
use rustc_hash::{FxHashMap, FxHashSet};
use std::f64::consts::PI;
use std::sync::Arc;

/// Metres east and north of a station, on the flat.
struct StationFrame<'s> {
    st: &'s Settlement,
    /// cos(lat), at least 0.15.
    cl: f64,
    /// Metres a degree of latitude.
    m: f64,
}

impl StationFrame<'_> {
    fn lon_lat(&self, x: f64, y: f64) -> [f64; 2] {
        [self.st.lon + x / (self.cl * self.m), self.st.lat + y / self.m]
    }
}

/// The world's dry land, lakes and river channels.
struct DryGround {
    dry: Arc<RenderedDryLandIndex>,
    lakes: Arc<LakePolygonIndex>,
    rivers: Arc<RiverCrossingIndex>,
}

impl DryGround {
    fn is_dry(&self, [lon, lat]: [f64; 2]) -> bool {
        self.dry.is_dry_land(lon, lat) && !self.lakes.point_in_any_lake(lon, lat) && self.rivers.query_river_water(lon, lat, 10.0, 10.0).is_none()
    }
}

impl Emit<'_, '_> {
    /// Per-station `(lon, lat)` rail anchors: every station point (off-centre through-station or
    /// coastal terminus) strictly on dry land outside lakes and major river channels.
    pub(super) fn compute_station_points(&mut self) -> FxHashMap<u32, [f64; 2]> {
        let state = self.args.state;
        self.args.laid_ground.ensure_world(state);
        let lw = self.args.laid_ground.world();
        let ground = DryGround {
            dry: Arc::clone(&lw.dry_idx),
            lakes: Arc::clone(&lw.lake_idx),
            rivers: Arc::clone(&lw.river_idx),
        };
        let pinned_at: FxHashSet<u32> = self
            .args
            .existing_pinned_rail_routes
            .iter()
            .flat_map(|r| r.cell_path.iter().copied())
            .filter(|&c| (self.args.settlement_by_cell)(c).is_some())
            .collect();
        let mut station_point: FxHashMap<u32, [f64; 2]> = FxHashMap::default();
        // Each station's point is its own: the order the stations are read in does not matter.
        for (&station, list) in self.station_ways().iter() {
            let Some(st) = (self.args.settlement_by_cell)(station) else { continue };
            let frame = StationFrame { st, cl: f64::cos((st.lat * PI) / 180.0).max(0.15), m: (PI / 180.0) * state.meta.planet_radius_meters };
            let pinned = pinned_at.contains(&station);
            // Even unshifted coastal or riverside stations snap onto dry land inside their cell.
            if !pinned && !ground.is_dry([st.lon, st.lat]) {
                if let Some(p) = self.snap_to_dry(station, &frame, &ground) {
                    station_point.insert(station, p);
                }
            }
            if list.len() == 2 && !pinned && self.args.rail_graph.station_axis.contains_key(&station) {
                if let Some(p) = self.through_point(station, &frame, list, &ground) {
                    station_point.insert(station, p);
                }
            }
        }
        station_point
    }

    /// (first cell, sight cell) of each way out of each station.
    fn station_ways(&self) -> FxHashMap<u32, Vec<(u32, u32)>> {
        let mut ways: FxHashMap<u32, Vec<(u32, u32)>> = FxHashMap::default();
        for ch in &self.chains.chains {
            let n = ch.cells.len();
            let k = (STATION_SIGHT_CELLS as usize).min(n - 1);
            ways.entry(ch.u).or_default().push((ch.cells[1], ch.cells[k]));
            ways.entry(ch.v).or_default().push((ch.cells[n - 2], ch.cells[n - 1 - k]));
        }
        ways
    }

    /// Whether point `p` is on dry ground and still in `station`'s own cell.
    fn in_own_dry_cell(&self, station: u32, p: [f64; 2], ground: &DryGround) -> bool {
        ground.is_dry(p) && find_nearest_cell(&self.args.state.mesh, p[0], p[1], station as f64) == station as usize
    }

    /// The first dry point in the station's cell on rings 20 m apart out to 480 m.
    fn snap_to_dry(&self, station: u32, frame: &StationFrame, ground: &DryGround) -> Option<[f64; 2]> {
        for step in 1..=24 {
            let rad = step as f64 * 20.0;
            for k in 0..16 {
                let a = (k as f64) * std::f64::consts::TAU / 16.0;
                let p = [frame.st.lon + (a.cos() * rad) / (frame.cl * frame.m), frame.st.lat + (a.sin() * rad) / frame.m];
                if self.in_own_dry_cell(station, p, ground) {
                    return Some(p);
                }
            }
        }
        None
    }

    /// A through station (two ways out on opposite sides, near straight on) set off-centre towards
    /// its line, as far as the town's size allows, kept in its cell and on dry land.
    fn through_point(&self, station: u32, frame: &StationFrame, list: &[(u32, u32)], ground: &DryGround) -> Option<[f64; 2]> {
        let mesh = &self.args.state.mesh;
        let (st, cl, m) = (frame.st, frame.cl, frame.m);
        let xy = |c: u32| [(mesh.cell_lon[c as usize] as f64 - st.lon) * cl * m, (mesh.cell_lat[c as usize] as f64 - st.lat) * m];
        let mut best: Option<[f64; 4]> = None;
        let mut best_cos = f64::INFINITY;
        for (i, a) in list.iter().enumerate() {
            for b in &list[i + 1..] {
                if self.side_of_start(station, a.0) == self.side_of_start(station, b.0) {
                    continue;
                }
                let ([ax, ay], [bx, by]) = (xy(a.1), xy(b.1));
                let c = (ax * bx + ay * by) / f64::max(1e-9, crate::math::len2(ax, ay) * crate::math::len2(bx, by));
                if c < best_cos {
                    best_cos = c;
                    best = Some([ax, ay, bx, by]);
                }
            }
        }
        let [ax, ay, bx, by] = best?;
        if best_cos > -f64::cos((THROUGH_RUNNING_MAX_TURN_DEG * PI) / 180.0) {
            return None;
        }
        let (dx, dy) = (bx - ax, by - ay);
        let t = crate::math::clamp_nan_hi(-(ax * dx + ay * dy) / (dx * dx + dy * dy), 0.0, 1.0);
        let (mut px, mut py) = (ax + t * dx, ay + t * dy);
        let town_r = f64::max(160.0, (((f64::max(500.0, st.population) / 3_200.0) * 1_000_000.0) / PI).sqrt());
        let off = crate::math::len2(px, py);
        let max_off = f64::min(STATION_OFF_CENTRE_SHARE * town_r, 680.0);
        if off < 1.0 {
            return None;
        }
        if off > max_off {
            px *= max_off / off;
            py *= max_off / off;
        }
        for _ in 0..8 {
            let p = frame.lon_lat(px, py);
            if self.in_own_dry_cell(station, p, ground) {
                return Some(p);
            }
            px *= 0.5;
            py *= 0.5;
        }
        None
    }
}
