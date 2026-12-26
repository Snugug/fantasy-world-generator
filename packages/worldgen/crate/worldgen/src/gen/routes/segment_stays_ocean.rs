//! Segment stays ocean (`ResolvedHarbor`, `segment_stays_ocean`, `is_point_in_drawn_ocean`) for routes.

use super::find_nearest_drawn_coast_point::{ocean_clearance_of, segment_crosses_drawn_coast};
use super::land_clearance_at::{are_mesh_neighbors_or_equal, clamp_floor, land_clearance_at, LandmassPolygonIndex, OceanClearance};
use super::landmass_index_of::{is_inside_drawn_landmass, landmass_index_of};
use crate::core::WorldState;
use crate::gen::road_graph::{get_route_spatial_cache, is_ocean_cell, RouteSpatialCache};
use crate::gen::spline::Point2D;
use crate::gen::voronoi_geom::{get_shared_voronoi_edge, SharedVoronoiEdge};

pub use crate::gen::road_graph::OceanCrossing;

pub fn segment_stays_ocean(state: &WorldState, p0: Point2D, p1: Point2D, hint_cell: usize) -> bool {
    // Pure in its arguments for a fixed world: memoised while a `MemoScope` is open.
    crate::memo::memo_bool(|m| &mut m.segment_stays_ocean, crate::memo::seg_key(p0, p1, hint_cell), || {
        segment_stays_ocean_uncached(state, p0, p1, hint_cell)
    })
}

/// Whether both ends of the segment lie in deep-ocean cells that are the same or neighbours
/// (no land can then be near it).
fn spans_adjacent_deep_ocean(state: &WorldState, spatial: &RouteSpatialCache, [x0, y0]: Point2D, [x1, y1]: Point2D, hint_cell: usize) -> bool {
    let mesh = &state.mesh;
    if spatial.deep_ocean[hint_cell] == 1 {
        let c_start = mesh.nearest_cell(x0, y0, hint_cell);
        if spatial.deep_ocean[c_start] == 1 {
            let c_end = mesh.nearest_cell(x1, y1, c_start);
            if spatial.deep_ocean[c_end] == 1 && are_mesh_neighbors_or_equal(mesh, c_start, c_end) {
                return true;
            }
        }
    }
    false
}

/// How far (degrees) the walk along a segment may jump ahead from (lon64, lat64), in ocean cell
/// `hint`, with no land in reach; not positive when the point must be probed instead.
fn land_free_reach_deg(state: &WorldState, clearance: &OceanClearance, lon64: f64, lat64: f64, hint: usize) -> f64 {
    let mesh = &state.mesh;
    let bx = clamp_floor((lon64 - clearance.min_lon) * clearance.inv_step_lon, clearance.size) as usize;
    let by = clamp_floor((lat64 - clearance.min_lat) * clearance.inv_step_lat, clearance.size) as usize;
    let dx_c = mesh.cell_lon[hint] as f64 - lon64;
    let dy_c = mesh.cell_lat[hint] as f64 - lat64;
    let d = (dx_c * dx_c + dy_c * dy_c).sqrt();
    let mut reach = (clearance.clear_deg[by * clearance.size + bx] as f64 - d) / 2.0 - 2e-4;
    if reach <= 0.0 || reach.is_nan() {
        reach = (land_clearance_at(state, clearance, lon64, lat64) * (1.0 - 1e-9) - d) / 2.0 - 2e-4;
    }
    reach
}

/// Whether (lon, lat) and the four points `eps` degrees east, west, north and south of it are
/// all in ocean cells.
fn point_and_probes_in_ocean(state: &WorldState, lon: f64, lat: f64, hint: usize, eps: f64) -> bool {
    let mesh = &state.mesh;
    is_ocean_cell(state, mesh.nearest_cell(lon, lat, hint))
        && is_ocean_cell(state, mesh.nearest_cell(lon + eps, lat, hint))
        && is_ocean_cell(state, mesh.nearest_cell(lon - eps, lat, hint))
        && is_ocean_cell(state, mesh.nearest_cell(lon, lat + eps, hint))
        && is_ocean_cell(state, mesh.nearest_cell(lon, lat - eps, hint))
}

fn segment_stays_ocean_uncached(state: &WorldState, p0: Point2D, p1: Point2D, hint_cell: usize) -> bool {
    let x0 = p0[0] as f32 as f64;
    let y0 = p0[1] as f32 as f64;
    let x1 = p1[0] as f32 as f64;
    let y1 = p1[1] as f32 as f64;
    let mesh = &state.mesh;
    let spatial = get_route_spatial_cache(state);
    if spans_adjacent_deep_ocean(state, &spatial, [x0, y0], [x1, y1], hint_cell) {
        return true;
    }
    let eps = 3.5e-5;
    let land_idx = landmass_index_of(state);
    if !land_idx.empty {
        // The TS tests (x0, y0), (x1, y1), the coast crossing, then the four probes around each
        // end and the midpoint, returning false on the first hit: the answer is the OR of pure
        // tests, so they are taken here in the order cheapest first (each end with its probes
        // memoised, as ends recur across segments).
        let mx = ((x0 + x1) * 0.5) as f32 as f64;
        let my = ((y0 + y1) * 0.5) as f32 as f64;
        if drawn_land_near(&land_idx, x0, y0)
            || drawn_land_near(&land_idx, x1, y1)
            || is_inside_drawn_landmass(&land_idx, mx, my)
            || segment_crosses_drawn_coast(&land_idx, x0, y0, x1, y1)
        {
            return false;
        }
    }
    let dx_s = x1 - x0;
    let dy_s = y1 - y0;
    let span = (dx_s * dx_s + dy_s * dy_s).sqrt();
    let steps = crate::math::clamp_nan_hi((span / 0.00075).ceil(), 48.0, 512.0);
    let clearance = ocean_clearance_of(state);
    let step_deg = span / steps;
    let mut hint = hint_cell;
    let mut s = 0.0f64;
    while s <= steps {
        let t = s / steps;
        let lon64 = x0 + (x1 - x0) * t;
        let lat64 = y0 + (y1 - y0) * t;
        hint = mesh.nearest_cell(lon64, lat64, hint);
        if !is_ocean_cell(state, hint) {
            return false;
        }
        let reach = land_free_reach_deg(state, &clearance, lon64, lat64, hint);
        if reach > 0.0 {
            if step_deg > 0.0 {
                s += (reach / step_deg).floor();
            }
            s += 1.0;
            continue;
        }
        let lon = lon64 as f32 as f64;
        let lat = lat64 as f32 as f64;
        if !point_and_probes_in_ocean(state, lon, lat, hint, eps) {
            return false;
        }
        s += 1.0;
    }
    true
}

const DRAWN_PROBE_EPS: f64 = 3.5e-5;

/// Whether the drawn landmass holds (x, y) or any of (x +/- 3.5e-5, y), (x, y +/- 3.5e-5): pure
/// for a fixed world, memoised by the point's bits while a `MemoScope` is open.
fn drawn_land_near(land_idx: &LandmassPolygonIndex, x: f64, y: f64) -> bool {
    crate::memo::memo_point_bool(|m| &mut m.drawn_land_near, (x.to_bits(), y.to_bits()), || {
        let eps = DRAWN_PROBE_EPS;
        is_inside_drawn_landmass(land_idx, x, y)
            || is_inside_drawn_landmass(land_idx, x + eps, y)
            || is_inside_drawn_landmass(land_idx, x - eps, y)
            || is_inside_drawn_landmass(land_idx, x, y + eps)
            || is_inside_drawn_landmass(land_idx, x, y - eps)
    })
}

pub fn is_point_in_drawn_ocean(state: &WorldState, pt: Point2D, hint_cell: usize) -> bool {
    let x = pt[0] as f32 as f64;
    let y = pt[1] as f32 as f64;
    let eps = DRAWN_PROBE_EPS;
    let land_idx = landmass_index_of(state);
    if !land_idx.empty && drawn_land_near(&land_idx, x, y) {
        return false;
    }
    let mesh = &state.mesh;
    let c = mesh.nearest_cell(x, y, hint_cell);
    is_ocean_cell(state, c)
        && is_ocean_cell(state, mesh.nearest_cell(x + eps, y, c))
        && is_ocean_cell(state, mesh.nearest_cell(x - eps, y, c))
        && is_ocean_cell(state, mesh.nearest_cell(x, y + eps, c))
        && is_ocean_cell(state, mesh.nearest_cell(x, y - eps, c))
}

#[derive(Clone, Debug, PartialEq)]
pub struct ResolvedHarbor {
    /// Offshore point right at the settlement's drawn waterfront, strictly in ocean water.
    pub sea_pt: Point2D,
    /// Adjacent ocean cells reachable directly from `sea_pt` without crossing land.
    pub ocean_cells: Vec<usize>,
    /// Unit outward shore-normal pointing from the harbor into open ocean.
    pub outward_normal: [f64; 2],
}

pub fn find_safe_ocean_crossing(state: &WorldState, u: usize, v: usize) -> Option<OceanCrossing> {
    find_safe_ocean_crossing_in(&get_route_spatial_cache(state), state, u, v)
}

/// [`find_safe_ocean_crossing`] with the world's route spatial cache already in hand.
#[inline]
pub fn find_safe_ocean_crossing_in(spatial: &RouteSpatialCache, state: &WorldState, u: usize, v: usize) -> Option<OceanCrossing> {
    if spatial.deep_ocean[u] == 1 && spatial.deep_ocean[v] == 1 {
        return Some(OceanCrossing::Direct);
    }
    let lo = u.min(v);
    let hi = u.max(v);
    let key = (lo, hi);
    if let Some(&hit) = spatial.ocean_crossings.lock().unwrap().get(&key) {
        return hit;
    }
    let result = compute_safe_ocean_crossing(state, lo, hi);
    spatial.ocean_crossings.lock().unwrap().insert(key, result);
    result
}

fn compute_safe_ocean_crossing(state: &WorldState, lo: usize, hi: usize) -> Option<OceanCrossing> {
    let mesh = &state.mesh;
    let p_lo: Point2D = [mesh.cell_lon[lo] as f64, mesh.cell_lat[lo] as f64];
    let p_hi: Point2D = [mesh.cell_lon[hi] as f64, mesh.cell_lat[hi] as f64];
    let edge = get_shared_voronoi_edge(mesh, lo, hi)?;
    for alpha in [0.5, 0.38, 0.62, 0.25, 0.75, 0.15, 0.85, 0.08, 0.92] {
        let ex = edge.v0[0] + (edge.v1[0] - edge.v0[0]) * alpha;
        let ey = edge.v0[1] + (edge.v1[1] - edge.v0[1]) * alpha;
        let blended: Point2D = [((ex * 0.72 + (p_lo[0] + p_hi[0]) * 0.5 * 0.28) as f32 as f64), ((ey * 0.72 + (p_lo[1] + p_hi[1]) * 0.5 * 0.28) as f32 as f64)];
        if segment_stays_ocean(state, p_lo, blended, lo) && segment_stays_ocean(state, blended, p_hi, hi) {
            return Some(OceanCrossing::Point(blended));
        }
        let raw: Point2D = [(ex as f32 as f64), (ey as f32 as f64)];
        if segment_stays_ocean(state, p_lo, raw, lo) && segment_stays_ocean(state, raw, p_hi, hi) {
            return Some(OceanCrossing::Point(raw));
        }
    }
    if segment_stays_ocean(state, p_lo, p_hi, lo) {
        return Some(OceanCrossing::Direct);
    }
    None
}

pub fn pick_safe_harbor_point(state: &WorldState, ocean_cell: usize, edge: Option<&SharedVoronoiEdge>) -> Point2D {
    let mesh = &state.mesh;
    let center: Point2D = [mesh.cell_lon[ocean_cell] as f64, mesh.cell_lat[ocean_cell] as f64];
    let Some(edge) = edge else { return center };
    for w_edge in [0.9, 0.78, 0.65, 0.5, 0.35, 0.2] {
        let cand: Point2D =
            [((edge.midpoint[0] * w_edge + center[0] * (1.0 - w_edge)) as f32 as f64), ((edge.midpoint[1] * w_edge + center[1] * (1.0 - w_edge)) as f32 as f64)];
        if segment_stays_ocean(state, cand, center, ocean_cell) {
            return cand;
        }
    }
    center
}
