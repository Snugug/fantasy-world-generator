//! Port of packages/generator/src/routes/resolve-river-mouth-exit-2.ts: the exact ocean exit of a river.

use super::build_safe_sea_coordinates::get_adjacent_ocean_cells;
use super::find_nearest_drawn_coast_point::find_nearest_drawn_coast_point;
use super::land_clearance_at::LandmassPolygonIndex;
use super::landmass_index_of::landmass_index_of;
use super::river_mouth_site::{clamp_to_first_shoreline_crossing, closest_ocean_across_edge, mouth_land_cell, MouthSite, OceanExitProbe};
use super::routes_resolve_river_mouth_exit_args::RoutesResolveRiverMouthExitArgs;
use super::segment_stays_ocean::pick_safe_harbor_point;
use crate::core::{River, WorldState};
use crate::gen::spline::Point2D;
use crate::gen::voronoi_geom::get_shared_voronoi_edge;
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
        let coords = &rv.coordinates[..];
        let c = |k: usize| coords[k] as f64;
        let vc = coords.len() / 2;
        if vc < 3 {
            return None;
        }
        let mouth_lon = c((vc - 1) * 2);
        let mouth_lat = c((vc - 1) * 2 + 1);

        let mouth_cell = mouth_land_cell(state, coords, hint_cell);
        let adj_oceans = get_adjacent_ocean_cells(state, mouth_cell);
        if adj_oceans.is_empty() {
            return None;
        }
        let ocean_cell = closest_ocean_across_edge(&state.mesh, mouth_cell, &adj_oceans, [mouth_lon, mouth_lat], adj_oceans[0]);

        let mut site = MouthSite { mouth_cell, ocean_cell, river_end_idx: vc - 1 };
        if !self.land_idx.empty {
            clamp_to_first_shoreline_crossing(state, coords, &mut site);
        }
        let probe = OceanExitProbe::at_river_end(state, coords, site)?;
        self.find_ocean_exit(&probe, coords)
    }

    /// Tries ocean exit points in order of preference: the next river vertex, steps seaward along
    /// the exit tangent, then points off the nearest drawn coast.
    fn find_ocean_exit(&self, probe: &OceanExitProbe, coords: &[f32]) -> Option<RiverMouthExit> {
        let state = probe.state;
        let c = |k: usize| coords[k] as f64;
        let vc = coords.len() / 2;
        let MouthSite { mouth_cell, ocean_cell: best_mouth_oc, river_end_idx } = probe.site;
        let meters_to_deg_lat = probe.meters_to_deg_lat;
        if river_end_idx + 1 < vc {
            if let Some(direct) = probe.try_ocean_exit_candidate([((c((river_end_idx + 1) * 2)) as f32 as f64), ((c((river_end_idx + 1) * 2 + 1)) as f32 as f64)]) {
                return Some(direct);
            }
        }

        let step_m = f64::max(40.0, self.avg_cell_span_meters * 0.004);
        let max_steps = 48;
        for step in 1..=max_steps {
            let dist_deg = step as f64 * step_m * meters_to_deg_lat;
            let cand: Point2D =
                [((probe.end_lon + probe.u_lon * dist_deg) as f32 as f64), ((probe.end_lat + probe.u_lat * dist_deg) as f32 as f64)];
            if let Some(found) = probe.try_ocean_exit_candidate(cand) {
                return Some(found);
            }
        }

        if !self.land_idx.empty {
            let max_deg = f64::max(1400.0, self.avg_cell_span_meters * 0.18) * meters_to_deg_lat;
            if let Some(coast) = find_nearest_drawn_coast_point(&self.land_idx, probe.end_lon, probe.end_lat, max_deg, &state.meta.bounds) {
                let [nx, ny] = coast.outward_normal;
                for dist_m in [65.0, 120.0, 220.0, 400.0, 700.0] {
                    let cand: Point2D =
                        [((coast.pt[0] + (nx * dist_m * meters_to_deg_lat) / probe.cos_lat) as f32 as f64), ((coast.pt[1] + ny * dist_m * meters_to_deg_lat) as f32 as f64)];
                    if let Some(found) = probe.try_ocean_exit_candidate(cand) {
                        return Some(found);
                    }
                }
            }
        } else {
            let edge = get_shared_voronoi_edge(&state.mesh, mouth_cell, best_mouth_oc);
            let h_pt = pick_safe_harbor_point(state, best_mouth_oc, edge.as_ref());
            return Some(RiverMouthExit { mouth_cell, mouth_ocean_cell: best_mouth_oc, mouth_sea_pt: h_pt, river_end_idx, exit_dir: probe.exit_dir });
        }
        None
    }
}
