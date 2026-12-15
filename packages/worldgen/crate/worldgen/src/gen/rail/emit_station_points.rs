//! Dry-land-verified through-station offset computation (`compute_station_points`),
//! split from `emit_trunks.rs` so coastal/riverside stations NEVER shift into ocean, lake,
//! or river water.

use super::emit::Emit;
use super::rules::{STATION_OFF_CENTRE_SHARE, STATION_SIGHT_CELLS};
use super::services_rules::THROUGH_RUNNING_MAX_TURN_DEG;
use crate::gen::det_math::det_cos;
use crate::gen::polities::rendered_dry_land_index::get_rendered_dry_land_index;
use crate::gen::road_graph::lake_dry_index::get_lake_polygon_index;
use crate::gen::road_graph::river_crossing_index::get_river_crossing_index;
use crate::gen::voronoi_geom::find_nearest_cell;
use fmg_js::collections::js_map;
use fmg_js::math::hypot2;
use fmg_js::JsMap;
use rustc_hash::{FxHashMap, FxHashSet};
use std::f64::consts::PI;

impl Emit<'_, '_> {
    /// Computes per-station `(lon, lat)` rail anchors, ensuring every station point (whether
    /// off-center through-station or coastal terminus) lies strictly on dry land outside lakes
    /// and major river channels.
    pub(super) fn compute_station_points(&self) -> FxHashMap<u32, [f64; 2]> {
        let state = self.args.state;
        let rail_graph = self.args.rail_graph;
        let sbc = self.args.settlement_by_cell;
        let mesh = &state.mesh;
        let meta = &state.meta;
        let dry_idx = get_rendered_dry_land_index(state);
        let lake_idx = get_lake_polygon_index(state);
        let river_idx = get_river_crossing_index(state);

        let is_dry_station = |lon: f64, lat: f64| -> bool {
            dry_idx.is_dry_land(lon, lat)
                && !lake_idx.point_in_any_lake(lon, lat)
                && river_idx.query_river_water(lon, lat, 10.0, 10.0).is_none()
        };

        let mut station_point: FxHashMap<u32, [f64; 2]> = FxHashMap::default();
        let mut pinned_at: FxHashSet<u32> = FxHashSet::default();
        for r in self.args.existing_pinned_rail_routes {
            for &c in r.cell_path.iter() {
                if sbc(c).is_some() {
                    pinned_at.insert(c);
                }
            }
        }

        // (first, sight) of each way out of each station.
        let mut ways: JsMap<u32, Vec<(u32, u32)>> = js_map();
        for ch in &self.chains.chains {
            let n = ch.cells.len();
            let k = (STATION_SIGHT_CELLS as usize).min(n - 1);
            ways.entry(ch.u).or_default().push((ch.cells[1], ch.cells[k]));
            ways.entry(ch.v).or_default().push((ch.cells[n - 2], ch.cells[n - 1 - k]));
        }

        for (&station, list) in ways.iter() {
            let Some(st) = sbc(station) else { continue };
            let cl = det_cos((st.lat * PI) / 180.0).max(0.15);
            let m = (PI / 180.0) * meta.planet_radius_meters;

            // Ensure even unshifted coastal/riverside stations snap onto dry land inside their cell!
            if !pinned_at.contains(&station) && !is_dry_station(st.lon, st.lat) {
                'snap: for step in 1..=24 {
                    let rad = step as f64 * 20.0;
                    for k in 0..16 {
                        let a = (k as f64) * std::f64::consts::TAU / 16.0;
                        let cand_lon = st.lon + (a.cos() * rad) / (cl * m);
                        let cand_lat = st.lat + (a.sin() * rad) / m;
                        if is_dry_station(cand_lon, cand_lat)
                            && find_nearest_cell(mesh, cand_lon, cand_lat, station as f64) == station as usize
                        {
                            station_point.insert(station, [cand_lon, cand_lat]);
                            break 'snap;
                        }
                    }
                }
            }

            if list.len() != 2 || pinned_at.contains(&station) || !rail_graph.station_axis.contains_key(&station) {
                continue;
            }
            let xy = |c: u32| -> [f64; 2] {
                [
                    (mesh.cell_lon[c as usize] as f64 - st.lon) * cl * m,
                    (mesh.cell_lat[c as usize] as f64 - st.lat) * m,
                ]
            };
            let mut best: Option<[f64; 4]> = None;
            let mut best_cos = f64::INFINITY;
            for i in 0..list.len() {
                for j in i + 1..list.len() {
                    let a = list[i];
                    let b = list[j];
                    if self.side_of_start(station, a.0) == self.side_of_start(station, b.0) {
                        continue;
                    }
                    let [ax, ay] = xy(a.1);
                    let [bx, by] = xy(b.1);
                    let c = (ax * bx + ay * by) / fmg_js::max(1e-9, hypot2(ax, ay) * hypot2(bx, by));
                    if c < best_cos {
                        best_cos = c;
                        best = Some([ax, ay, bx, by]);
                    }
                }
            }
            let Some([ax, ay, bx, by]) = best else { continue };
            if best_cos > -det_cos((THROUGH_RUNNING_MAX_TURN_DEG * PI) / 180.0) {
                continue;
            }
            let dx = bx - ax;
            let dy = by - ay;
            let t = fmg_js::max(0.0, fmg_js::min(1.0, -(ax * dx + ay * dy) / (dx * dx + dy * dy)));
            let mut px = ax + t * dx;
            let mut py = ay + t * dy;
            let town_r = fmg_js::max(
                160.0,
                (((fmg_js::max(500.0, st.population) / 3_200.0) * 1_000_000.0) / PI).sqrt(),
            );
            let off = hypot2(px, py);
            let max_off = fmg_js::min(STATION_OFF_CENTRE_SHARE * town_r, 680.0);
            if off < 1.0 {
                continue;
            }
            if off > max_off {
                px *= max_off / off;
                py *= max_off / off;
            }
            // Keep the shifted station point strictly inside its Voronoi cell AND on dry land!
            for _shrink in 0..8 {
                let cand_lon = st.lon + px / (cl * m);
                let cand_lat = st.lat + py / m;
                if is_dry_station(cand_lon, cand_lat)
                    && find_nearest_cell(mesh, cand_lon, cand_lat, station as f64) == station as usize
                {
                    station_point.insert(station, [cand_lon, cand_lat]);
                    break;
                }
                px *= 0.5;
                py *= 0.5;
            }
        }
        station_point
    }
}
