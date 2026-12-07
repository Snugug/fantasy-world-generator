//! Port of packages/generator/src/routes/resolve-river-mouth-exit-2.ts.

use super::build_safe_sea_coordinates::get_adjacent_ocean_cells;
use super::find_nearest_drawn_coast_point::find_nearest_drawn_coast_point;
use super::land_clearance_at::{LandmassPolygonIndex, DEG_TO_RAD};
use super::landmass_index_of::landmass_index_of;
use super::routes_resolve_river_mouth_exit_args::RoutesResolveRiverMouthExitArgs;
use super::segment_stays_ocean::{is_point_in_drawn_ocean, pick_safe_harbor_point, segment_stays_ocean};
use crate::core::{River, WorldState};
use crate::gen::det_math::det_cos;
use crate::gen::road_graph::is_ocean_cell;
use crate::gen::spline::Point2D;
use crate::gen::voronoi_geom::{find_nearest_cell, get_shared_voronoi_edge};
use fmg_js::fround;
use std::rc::Rc;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RiverMouthExit {
    pub mouth_cell: usize,
    pub mouth_ocean_cell: usize,
    pub mouth_sea_pt: Point2D,
    pub river_end_idx: usize,
}

/// The values `routesResolveRiverMouthExitResolveRiverMouthExit` adds to the parts it is given
/// (the rest are read from `RoutesEmitSeaRoute`), and its `resolveRiverMouthExit` closure.
pub struct RoutesResolveRiverMouthExitResolveRiverMouthExit {
    pub diag_meters: f64,
    pub avg_cell_span_meters: f64,
    pub max_river_bank_snap_meters: f64,
    pub max_cross_cell_river_snap_meters: f64,
    pub max_mouth_port_snap_meters: f64,
    pub land_idx: Rc<LandmassPolygonIndex>,
}

/// Part of `routesResolveRiverMouthExit`.
pub fn routes_resolve_river_mouth_exit_resolve_river_mouth_exit(given: &RoutesResolveRiverMouthExitArgs) -> RoutesResolveRiverMouthExitResolveRiverMouthExit {
    let state = given.state;
    let diag_meters = given.diag_meters;
    let avg_cell_span_meters = diag_meters / fmg_js::max(12.0, (state.mesh.cell_count as f64).sqrt());
    RoutesResolveRiverMouthExitResolveRiverMouthExit {
        diag_meters,
        avg_cell_span_meters,
        max_river_bank_snap_meters: fmg_js::max(1200.0, avg_cell_span_meters * 0.22),
        max_cross_cell_river_snap_meters: fmg_js::min(1200.0, avg_cell_span_meters * 0.12),
        max_mouth_port_snap_meters: fmg_js::max(1500.0, avg_cell_span_meters * 0.25),
        land_idx: landmass_index_of(state),
    }
}

impl RoutesResolveRiverMouthExitResolveRiverMouthExit {
    /// Resolves the exact ocean exit of an ocean-draining river.
    pub fn resolve_river_mouth_exit(&self, state: &WorldState, rv: &River, hint_cell: usize) -> Option<RiverMouthExit> {
        let mesh = &state.mesh;
        let meta = &state.meta;
        let land_idx = &self.land_idx;
        let coords = &rv.coordinates;
        let c = |k: usize| coords[k] as f64;
        let vc = coords.len() / 2;
        if vc < 3 {
            return None;
        }
        let mouth_lon = c((vc - 1) * 2);
        let mouth_lat = c((vc - 1) * 2 + 1);
        let pre_lon = c((vc - 2) * 2);
        let pre_lat = c((vc - 2) * 2 + 1);

        let mut mouth_cell = find_nearest_cell(mesh, pre_lon, pre_lat, hint_cell as f64);
        if is_ocean_cell(state, mouth_cell) {
            let lo = (vc as i64 - 6).max(0);
            let mut vi = vc as i64 - 3;
            while vi >= lo {
                let v = vi as usize;
                let cid = find_nearest_cell(mesh, c(v * 2), c(v * 2 + 1), mouth_cell as f64);
                if !is_ocean_cell(state, cid) {
                    mouth_cell = cid;
                    break;
                }
                vi -= 1;
            }
        }
        let adj_oceans = get_adjacent_ocean_cells(state, mouth_cell);
        if adj_oceans.is_empty() {
            return None;
        }

        let mut best_mouth_oc = adj_oceans[0];
        let mut best_edge_dist = f64::INFINITY;
        for &oc in &adj_oceans {
            let Some(edge) = get_shared_voronoi_edge(mesh, mouth_cell, oc) else { continue };
            let d = fmg_js::math::hypot2(edge.midpoint[0] - mouth_lon, edge.midpoint[1] - mouth_lat);
            if d < best_edge_dist {
                best_edge_dist = d;
                best_mouth_oc = oc;
            }
        }

        let cos_lat = fmg_js::max(0.15, det_cos(mouth_lat * DEG_TO_RAD));
        let t_dx = (mouth_lon - pre_lon) * cos_lat;
        let t_dy = mouth_lat - pre_lat;
        let t_len = fmg_js::math::hypot2(t_dx, t_dy);
        if t_len < 1e-9 {
            return None;
        }
        let u_lon = (t_dx / t_len) / cos_lat;
        let u_lat = t_dy / t_len;
        let meters_to_deg_lat = 180.0 / (std::f64::consts::PI * meta.planet_radius_meters);

        let mut river_end_idx = vc - 1;
        if !land_idx.empty {
            while river_end_idx > 1 && is_point_in_drawn_ocean(state, [c(river_end_idx * 2), c(river_end_idx * 2 + 1)], best_mouth_oc) {
                river_end_idx -= 1;
            }
        }

        let try_ocean_exit_candidate = |cand: Point2D| -> Option<RiverMouthExit> {
            if !is_point_in_drawn_ocean(state, cand, best_mouth_oc) {
                return None;
            }
            let oc_at_cand = find_nearest_cell(mesh, cand[0], cand[1], best_mouth_oc as f64);
            if !is_ocean_cell(state, oc_at_cand) {
                return None;
            }
            let oc_center: Point2D = [mesh.cell_lon[oc_at_cand] as f64, mesh.cell_lat[oc_at_cand] as f64];
            let edge = get_shared_voronoi_edge(mesh, mouth_cell, oc_at_cand);
            let h_pt = pick_safe_harbor_point(state, oc_at_cand, edge.as_ref());
            if segment_stays_ocean(state, cand, oc_center, oc_at_cand)
                || (segment_stays_ocean(state, cand, h_pt, oc_at_cand) && segment_stays_ocean(state, h_pt, oc_center, oc_at_cand))
            {
                return Some(RiverMouthExit { mouth_cell, mouth_ocean_cell: oc_at_cand, mouth_sea_pt: cand, river_end_idx });
            }
            None
        };

        if river_end_idx + 1 < vc {
            if let Some(direct) = try_ocean_exit_candidate([fround(c((river_end_idx + 1) * 2)), fround(c((river_end_idx + 1) * 2 + 1))]) {
                return Some(direct);
            }
        }

        let step_m = fmg_js::max(40.0, self.avg_cell_span_meters * 0.004);
        let max_steps = 40;
        for step in 0..=max_steps {
            let dist_deg = step as f64 * step_m * meters_to_deg_lat;
            let cand: Point2D = [fround(mouth_lon + u_lon * dist_deg), fround(mouth_lat + u_lat * dist_deg)];
            if let Some(found) = try_ocean_exit_candidate(cand) {
                return Some(found);
            }
        }

        if !land_idx.empty {
            let max_deg = fmg_js::max(1200.0, self.avg_cell_span_meters * 0.15) * meters_to_deg_lat;
            if let Some(coast) = find_nearest_drawn_coast_point(land_idx, mouth_lon, mouth_lat, max_deg, &meta.bounds) {
                let [nx, ny] = coast.outward_normal;
                for dist_m in [65.0, 120.0, 220.0, 400.0] {
                    let cand: Point2D =
                        [fround(coast.pt[0] + (nx * dist_m * meters_to_deg_lat) / cos_lat), fround(coast.pt[1] + ny * dist_m * meters_to_deg_lat)];
                    if let Some(found) = try_ocean_exit_candidate(cand) {
                        return Some(found);
                    }
                }
            }
        } else {
            let edge = get_shared_voronoi_edge(mesh, mouth_cell, best_mouth_oc);
            let h_pt = pick_safe_harbor_point(state, best_mouth_oc, edge.as_ref());
            return Some(RiverMouthExit { mouth_cell, mouth_ocean_cell: best_mouth_oc, mouth_sea_pt: h_pt, river_end_idx });
        }
        None
    }
}
