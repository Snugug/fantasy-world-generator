//! Shoreline snapping for `Saltworks` (ocean coastlines & `WaterbodyKind::SaltwaterLake` only),
//! truthful `is_near_real_river`, and post-snap dry Voronoi cell re-binding.

use super::route_clearance::{compound_clear_m, RouteClearanceIndex};
use super::snap_waterfront::{waterfront_footprint_is_dry, waterward_orientation, WaterfrontFootprint, WaterfrontSnap};
use crate::core::{RuralSiteKind, WorldState};
use crate::gen::polities::open_edge::is_edge_on_map_frame;
use crate::gen::polities::rendered_dry_land_index::{get_rendered_dry_land_index, RenderedDryLandIndex, ShoreEdge};
use crate::gen::road_graph::river_crossing_index::{get_river_crossing_index, RiverCrossingIndex};
use std::f64::consts::PI;

const DEG_TO_RAD: f64 = PI / 180.0;

/// Snaps a `Saltworks` site strictly to an ocean coastline (`state.landmass_polygons`) OR a
/// `WaterbodyKind::SaltwaterLake` ring (never freshwater lakes!) at `110–230 m` inland setback,
/// oriented with `+y` pointing seaward/lakeward, fully dry, and clear of highways & rivers.
pub fn snap_saltworks_to_shoreline(
    state: &WorldState,
    routes: &RouteClearanceIndex,
    lon: f64,
    lat: f64,
    max_dist_m: f64,
) -> Option<WaterfrontSnap> {
    let river_idx = get_river_crossing_index(state);
    let dry_idx = get_rendered_dry_land_index(state);
    let m_lat = state.meta.planet_radius_meters * DEG_TO_RAD;
    let m_lon = m_lat * f64::cos(lat * DEG_TO_RAD).max(0.15);
    let clear_m = compound_clear_m(RuralSiteKind::Saltworks);
    let snapper =
        SaltShoreSnapper { state, routes, river_idx: &river_idx, dry_idx: &dry_idx, lon, lat, max_dist_m, m_lat, m_lon, clear_m };

    let mut best: Option<(f64, WaterfrontSnap)> = None;
    let pad_lat = max_dist_m / m_lat;
    let pad_lon = max_dist_m / m_lon;

    dry_idx.for_each_salt_shore_edge(lon, lat, pad_lon, pad_lat, |edge| snapper.snap_to_edge(edge, &mut best));

    best.map(|(_, s)| s)
}

/// Dry landward compound probes of a saltworks, in site-local meters.
const SALT_PROBES: &[[f64; 2]] = &[
    [0.0, 0.0],
    [-115.0, 48.0],
    [75.0, 48.0],
    [-115.0, -56.0],
    [75.0, -56.0],
    [135.0, 28.0],
    [135.0, -28.0],
];

/// The point a saltworks is being snapped from and the indexes its shore search reads.
struct SaltShoreSnapper<'a> {
    state: &'a WorldState,
    routes: &'a RouteClearanceIndex,
    river_idx: &'a RiverCrossingIndex,
    dry_idx: &'a RenderedDryLandIndex,
    lon: f64,
    lat: f64,
    max_dist_m: f64,
    m_lat: f64,
    m_lon: f64,
    clear_m: f64,
}

impl SaltShoreSnapper<'_> {
    /// Replaces `best` with a site set back inland of this shore edge, if the edge is nearer than
    /// `best` and some setback is road-clear and dry.
    fn snap_to_edge(&self, edge: ShoreEdge, best: &mut Option<(f64, WaterfrontSnap)>) {
        if edge.is_ocean && is_edge_on_map_frame(edge.a, edge.b, &self.state.meta.bounds) {
            return;
        }
        let (lon, lat, m_lon, m_lat) = (self.lon, self.lat, self.m_lon, self.m_lat);
        let a = edge.a;
        let b = edge.b;
        let abx = (b[0] - a[0]) * m_lon;
        let aby = (b[1] - a[1]) * m_lat;
        let ab2 = abx * abx + aby * aby;
        if ab2 < 4.0 {
            return;
        }
        let apx = (lon - a[0]) * m_lon;
        let apy = (lat - a[1]) * m_lat;
        let t = ((apx * abx + apy * aby) / ab2).clamp(0.0, 1.0);
        let sx = a[0] + (b[0] - a[0]) * t;
        let sy = a[1] + (b[1] - a[1]) * t;
        let d = crate::math::len2((lon - sx) * m_lon, (lat - sy) * m_lat);
        if d > self.max_dist_m || best.is_some_and(|(bd, _)| d >= bd) {
            return;
        }

        let ab_l = ab2.sqrt();
        let nx0 = -aby / ab_l;
        let ny0 = abx / ab_l;
        let p_pos = (sx + (nx0 * 35.0) / m_lon, sy + (ny0 * 35.0) / m_lat);
        let p_neg = (sx - (nx0 * 35.0) / m_lon, sy - (ny0 * 35.0) / m_lat);
        let pos_dry = self.dry_idx.is_dry_land(p_pos.0, p_pos.1);
        let neg_dry = self.dry_idx.is_dry_land(p_neg.0, p_neg.1);
        let (in_nx, in_ny) = match (pos_dry, neg_dry) {
            (true, false) => (nx0, ny0),
            (false, true) => (-nx0, -ny0),
            _ => return,
        };
        if let Some(snap) = self.site_inland_of(sx, sy, in_nx, in_ny, edge.is_ocean) {
            *best = Some((d, snap));
        }
    }

    /// The first setback inland of shore point `(sx, sy)` along `(in_nx, in_ny)` that is clear of
    /// roads and keeps the compound dry.
    fn site_inland_of(&self, sx: f64, sy: f64, in_nx: f64, in_ny: f64, is_ocean: bool) -> Option<WaterfrontSnap> {
        let (m_lon, m_lat) = (self.m_lon, self.m_lat);
        let orient = waterward_orientation(-in_nx, -in_ny);

        for &setback in &[110.0, 145.0, 185.0, 230.0] {
            let bx = sx + (in_nx * setback) / m_lon;
            let by = sy + (in_ny * setback) / m_lat;
            if !self.routes.is_clear_of_routes(bx, by, self.clear_m) {
                continue;
            }
            let footprint =
                WaterfrontFootprint { lon: bx, lat: by, orientation_rad: orient, probes_local: SALT_PROBES, m_lon, m_lat };
            if !waterfront_footprint_is_dry(self.state, self.river_idx, &footprint) {
                continue;
            }
            return Some(WaterfrontSnap {
                lon: bx,
                lat: by,
                orientation_rad: orient,
                on_coast: is_ocean,
                on_river: self.river_idx.query_river_water(bx, by, 500.0, 4.0).is_some(),
            });
        }
        None
    }
}

/// Truthful river proximity for `RuralSiteContext::on_river` across ALL 13 `RuralSiteKind`s
/// (replaces the old bogus `flux >= 6.0` check).
pub fn is_near_real_river(state: &WorldState, lon: f64, lat: f64, max_dist_m: f64) -> bool {
    let river_idx = get_river_crossing_index(state);
    river_idx.query_river_water(lon, lat, max_dist_m, 4.0).is_some()
}

/// Re-binds a snapped or offset rural site to the nearest dry Voronoi cell so biome, polity,
/// culture, elevation, and specialty descriptors always match its true geographic coordinates.
pub fn find_nearest_dry_cell(state: &WorldState, lon: f64, lat: f64, hint_cell: u32) -> u32 {
    let mesh = &state.mesh;
    let cells = &state.cells;
    let n = mesh.cell_count as usize;
    if n == 0 {
        return hint_cell;
    }
    let cos_lat = f64::cos(lat * DEG_TO_RAD).max(0.15);
    let dist_sq = |c: usize| -> f64 {
        let dx = (mesh.cell_lon[c] as f64 - lon) * cos_lat;
        let dy = mesh.cell_lat[c] as f64 - lat;
        dx * dx + dy * dy
    };
    let is_dry = |c: usize| cells.elevation_meters[c] as f64 >= 0.0 && cells.waterbody_id[c] == -1;

    let mut cur = (hint_cell as usize).min(n - 1);
    let mut best_c = if is_dry(cur) { Some((dist_sq(cur), cur)) } else { None };
    for _ in 0..16 {
        let mut moved = false;
        let s_off = mesh.cell_neighbor_offsets[cur] as usize;
        let e_off = mesh.cell_neighbor_offsets[cur + 1] as usize;
        let mut next_cur = cur;
        let mut next_d = dist_sq(cur);
        for k in s_off..e_off {
            let nb = mesh.cell_neighbor_ids[k] as usize;
            let d = dist_sq(nb);
            if is_dry(nb) && best_c.is_none_or(|(bd, _)| d < bd) {
                best_c = Some((d, nb));
            }
            if d < next_d {
                next_d = d;
                next_cur = nb;
                moved = true;
            }
        }
        if !moved {
            break;
        }
        cur = next_cur;
    }
    if let Some((_, bc)) = best_c {
        let s_off = mesh.cell_neighbor_offsets[bc] as usize;
        let e_off = mesh.cell_neighbor_offsets[bc + 1] as usize;
        for k in s_off..e_off {
            let nb = mesh.cell_neighbor_ids[k] as usize;
            if is_dry(nb) {
                let d = dist_sq(nb);
                if best_c.is_none_or(|(bd, _)| d < bd) {
                    best_c = Some((d, nb));
                }
            }
        }
        return best_c.unwrap().1 as u32;
    }
    hint_cell
}
