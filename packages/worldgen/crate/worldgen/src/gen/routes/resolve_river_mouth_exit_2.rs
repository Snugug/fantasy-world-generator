//! Port of packages/generator/src/routes/resolve-river-mouth-exit-2.ts.

use super::build_safe_sea_coordinates::get_adjacent_ocean_cells;
use super::find_nearest_drawn_coast_point::find_nearest_drawn_coast_point;
use super::land_clearance_at::{LandmassPolygonIndex, DEG_TO_RAD};
use super::landmass_index_of::landmass_index_of;
use super::routes_resolve_river_mouth_exit_args::RoutesResolveRiverMouthExitArgs;
use super::segment_stays_ocean::{is_point_in_drawn_ocean, pick_safe_harbor_point, segment_stays_ocean};
use crate::core::{River, WorldState};
use crate::gen::road_graph::is_ocean_cell;
use crate::gen::spline::Point2D;
use crate::gen::voronoi_geom::{find_nearest_cell, get_shared_voronoi_edge};
use std::rc::Rc;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RiverMouthExit {
    pub mouth_cell: usize,
    pub mouth_ocean_cell: usize,
    pub mouth_sea_pt: Point2D,
    pub river_end_idx: usize,
    /// Unit downstream exit tangent `(east, north)` at `river_end_idx` in meter-scaled directions.
    pub exit_dir: [f64; 2],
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
    let avg_cell_span_meters = diag_meters / f64::max(12.0, (state.mesh.cell_count as f64).sqrt());
    RoutesResolveRiverMouthExitResolveRiverMouthExit {
        diag_meters,
        avg_cell_span_meters,
        max_river_bank_snap_meters: f64::max(1200.0, avg_cell_span_meters * 0.22),
        max_cross_cell_river_snap_meters: f64::min(1200.0, avg_cell_span_meters * 0.12),
        max_mouth_port_snap_meters: f64::max(1500.0, avg_cell_span_meters * 0.25),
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
            let mut vi = vc as i64 - 3;
            while vi >= 0 {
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
            let d = crate::math::len2(edge.midpoint[0] - mouth_lon, edge.midpoint[1] - mouth_lat);
            if d < best_edge_dist {
                best_edge_dist = d;
                best_mouth_oc = oc;
            }
        }

        let mut river_end_idx = vc - 1;
        if !land_idx.empty {
            // Prefer forward scan across the final coastal reach (within `<= 3.5 km` of mouth) so
            // we clamp at the FIRST drawn-ocean shoreline crossing (never exiting at a second dip
            // across a dry peninsula!). Fall back to standard backward scan if no earlier hit.
            let scan_start = vc.saturating_sub(24).max(1);
            let m_lat_r = std::f64::consts::PI * meta.planet_radius_meters / 180.0;
            let m_lon_r = m_lat_r * f64::cos(mouth_lat * DEG_TO_RAD).max(0.15);
            let mut first_ocean: Option<usize> = None;
            for vi in scan_start..vc {
                let vx = c(vi * 2);
                let vy = c(vi * 2 + 1);
                let d_mouth = crate::math::len2((vx - mouth_lon) * m_lon_r, (vy - mouth_lat) * m_lat_r);
                if d_mouth <= 3500.0 && is_point_in_drawn_ocean(state, [vx, vy], best_mouth_oc) {
                    first_ocean = Some(vi);
                    break;
                }
            }
            if let Some(fo) = first_ocean {
                let fo_end = fo.saturating_sub(1).max(1);
                let mut cand_mc = mouth_cell;
                let mut cand_oc = best_mouth_oc;
                let cc = find_nearest_cell(mesh, c(fo_end * 2), c(fo_end * 2 + 1), mouth_cell as f64);
                if !is_ocean_cell(state, cc) {
                    let cadj = get_adjacent_ocean_cells(state, cc);
                    if !cadj.is_empty() {
                        cand_mc = cc;
                        let mut best_d = f64::INFINITY;
                        for &oc in &cadj {
                            if let Some(edge) = get_shared_voronoi_edge(mesh, cand_mc, oc) {
                                let d = crate::math::len2(edge.midpoint[0] - c(fo * 2), edge.midpoint[1] - c(fo * 2 + 1));
                                if d < best_d {
                                    best_d = d;
                                    cand_oc = oc;
                                }
                            }
                        }
                    }
                }
                // Only commit `fo_end` if `fo` actually has an ocean sightline out of `cand_oc`;
                // otherwise keep the main mouth exit so coastal harbors never lose connectivity.
                let fo_pt = [((c(fo * 2)) as f32 as f64), ((c(fo * 2 + 1)) as f32 as f64)];
                let oc_at_fo = find_nearest_cell(mesh, fo_pt[0], fo_pt[1], cand_oc as f64);
                let oc_center = [mesh.cell_lon[oc_at_fo] as f64, mesh.cell_lat[oc_at_fo] as f64];
                if is_ocean_cell(state, oc_at_fo) && segment_stays_ocean(state, fo_pt, oc_center, oc_at_fo) {
                    river_end_idx = fo_end;
                    mouth_cell = cand_mc;
                    best_mouth_oc = cand_oc;
                } else {
                    while river_end_idx > 1 && is_point_in_drawn_ocean(state, [c(river_end_idx * 2), c(river_end_idx * 2 + 1)], best_mouth_oc) {
                        river_end_idx -= 1;
                    }
                }
            }
        }

        let end_lon = c(river_end_idx * 2);
        let end_lat = c(river_end_idx * 2 + 1);
        let tan_start = river_end_idx.saturating_sub(3);
        let tan_end = (river_end_idx + 1).min(vc - 1);
        let cos_lat = f64::max(0.15, f64::cos(end_lat * DEG_TO_RAD));
        let t_dx = (c(tan_end * 2) - c(tan_start * 2)) * cos_lat;
        let t_dy = c(tan_end * 2 + 1) - c(tan_start * 2 + 1);
        let t_len = crate::math::len2(t_dx, t_dy);
        if t_len < 1e-9 {
            return None;
        }
        let exit_dir = [t_dx / t_len, t_dy / t_len];
        let u_lon = exit_dir[0] / cos_lat;
        let u_lat = exit_dir[1];
        let meters_to_deg_lat = 180.0 / (std::f64::consts::PI * meta.planet_radius_meters);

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
                return Some(RiverMouthExit { mouth_cell, mouth_ocean_cell: oc_at_cand, mouth_sea_pt: cand, river_end_idx, exit_dir });
            }
            // Relaxed 2-segment ocean-safe exit: step further seaward along exit_dir to clear coves.
            for lead_m in [350.0, 750.0, 1400.0] {
                let mid: Point2D = [
                    ((cand[0] + u_lon * lead_m * meters_to_deg_lat) as f32 as f64),
                    ((cand[1] + u_lat * lead_m * meters_to_deg_lat) as f32 as f64),
                ];
                if segment_stays_ocean(state, cand, mid, oc_at_cand)
                    && (segment_stays_ocean(state, mid, oc_center, oc_at_cand)
                        || (segment_stays_ocean(state, mid, h_pt, oc_at_cand) && segment_stays_ocean(state, h_pt, oc_center, oc_at_cand)))
                {
                    return Some(RiverMouthExit { mouth_cell, mouth_ocean_cell: oc_at_cand, mouth_sea_pt: cand, river_end_idx, exit_dir });
                }
            }
            None
        };

        if river_end_idx + 1 < vc {
            if let Some(direct) = try_ocean_exit_candidate([((c((river_end_idx + 1) * 2)) as f32 as f64), ((c((river_end_idx + 1) * 2 + 1)) as f32 as f64)]) {
                return Some(direct);
            }
        }

        let step_m = f64::max(40.0, self.avg_cell_span_meters * 0.004);
        let max_steps = 48;
        for step in 1..=max_steps {
            let dist_deg = step as f64 * step_m * meters_to_deg_lat;
            let cand: Point2D = [((end_lon + u_lon * dist_deg) as f32 as f64), ((end_lat + u_lat * dist_deg) as f32 as f64)];
            if let Some(found) = try_ocean_exit_candidate(cand) {
                return Some(found);
            }
        }

        if !land_idx.empty {
            let max_deg = f64::max(1400.0, self.avg_cell_span_meters * 0.18) * meters_to_deg_lat;
            if let Some(coast) = find_nearest_drawn_coast_point(land_idx, end_lon, end_lat, max_deg, &meta.bounds) {
                let [nx, ny] = coast.outward_normal;
                for dist_m in [65.0, 120.0, 220.0, 400.0, 700.0] {
                    let cand: Point2D =
                        [((coast.pt[0] + (nx * dist_m * meters_to_deg_lat) / cos_lat) as f32 as f64), ((coast.pt[1] + ny * dist_m * meters_to_deg_lat) as f32 as f64)];
                    if let Some(found) = try_ocean_exit_candidate(cand) {
                        return Some(found);
                    }
                }
            }
        } else {
            let edge = get_shared_voronoi_edge(mesh, mouth_cell, best_mouth_oc);
            let h_pt = pick_safe_harbor_point(state, best_mouth_oc, edge.as_ref());
            return Some(RiverMouthExit { mouth_cell, mouth_ocean_cell: best_mouth_oc, mouth_sea_pt: h_pt, river_end_idx, exit_dir });
        }
        None
    }
}
