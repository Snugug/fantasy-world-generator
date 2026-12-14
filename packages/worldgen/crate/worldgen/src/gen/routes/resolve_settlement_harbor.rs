//! Port of packages/generator/src/routes/resolve-settlement-harbor.ts.

use super::build_safe_sea_coordinates::get_adjacent_ocean_cells;
use super::find_nearest_drawn_coast_point::find_nearest_drawn_coast_point;
use super::land_clearance_at::DEG_TO_RAD;
use super::landmass_index_of::landmass_index_of;
use super::segment_stays_ocean::{is_point_in_drawn_ocean, pick_safe_harbor_point, segment_stays_ocean, ResolvedHarbor};
use crate::core::{Settlement, WorldState};
use crate::gen::det_geo::haversine_meters;
use crate::gen::det_math::det_cos;
use crate::gen::road_graph::is_ocean_cell;
use crate::gen::spline::Point2D;
use crate::gen::voronoi_geom::{find_nearest_cell, get_shared_voronoi_edge, SharedVoronoiEdge};
use fmg_js::fround;
use rustc_hash::FxHashMap;
use std::rc::Rc;

/// `Map<number, ResolvedHarbor | null>` by settlement id (lookups only).
pub type HarborCache = FxHashMap<u32, Option<Rc<ResolvedHarbor>>>;

pub fn resolve_settlement_harbor(state: &WorldState, settlement: &Settlement, cache: Option<&mut HarborCache>) -> Option<Rc<ResolvedHarbor>> {
    if let Some(c) = &cache {
        if let Some(hit) = c.get(&settlement.id) {
            return hit.clone();
        }
    }
    let res = compute(state, settlement);
    if let Some(c) = cache {
        c.insert(settlement.id, res.clone());
    }
    res
}

struct Ranked {
    oc: usize,
    edge: Option<SharedVoronoiEdge>,
    d: f64,
}

fn compute(state: &WorldState, settlement: &Settlement) -> Option<Rc<ResolvedHarbor>> {
    let meta = &state.meta;
    let mesh = &state.mesh;
    let cell = settlement.cell_id as usize;
    let adj_oceans = get_adjacent_ocean_cells(state, cell);
    if adj_oceans.is_empty() {
        return None;
    }

    let mut ranked_adj: Vec<Ranked> = adj_oceans
        .iter()
        .map(|&oc| {
            let edge = get_shared_voronoi_edge(mesh, cell, oc);
            let tx = edge.map_or(mesh.cell_lon[oc] as f64, |e| e.midpoint[0]);
            let ty = edge.map_or(mesh.cell_lat[oc] as f64, |e| e.midpoint[1]);
            let d = haversine_meters(settlement.lon, settlement.lat, tx, ty, meta.planet_radius_meters);
            Ranked { oc, edge, d }
        })
        .collect();
    fmg_js::sort::sort_by(&mut ranked_adj, |a, b| a.d - b.d);

    let land_idx = landmass_index_of(state);
    let cos_lat = fmg_js::max(0.15, det_cos(settlement.lat * DEG_TO_RAD));
    let meters_to_deg_lat = 180.0 / (std::f64::consts::PI * meta.planet_radius_meters);
    let meters_to_deg_lon = meters_to_deg_lat / cos_lat;

    let can_reach_ocean_cell = |sea_pt: Point2D, oc: usize, edge: Option<&SharedVoronoiEdge>, out_n: Option<[f64; 2]>| -> bool {
        let center: Point2D = [mesh.cell_lon[oc] as f64, mesh.cell_lat[oc] as f64];
        if segment_stays_ocean(state, sea_pt, center, oc) {
            return true;
        }
        if let Some([nx, ny]) = out_n {
            for step_m in [220.0, 480.0] {
                let mid: Point2D = [
                    fround(sea_pt[0] + nx * step_m * meters_to_deg_lon),
                    fround(sea_pt[1] + ny * step_m * meters_to_deg_lat),
                ];
                if segment_stays_ocean(state, sea_pt, mid, oc) && segment_stays_ocean(state, mid, center, oc) {
                    return true;
                }
            }
        }
        if let Some(edge) = edge {
            let harbor_pt = pick_safe_harbor_point(state, oc, Some(edge));
            if segment_stays_ocean(state, sea_pt, harbor_pt, oc) && segment_stays_ocean(state, harbor_pt, center, oc) {
                return true;
            }
        }
        false
    };

    if !land_idx.empty {
        let mut max_search_deg = 0.05;
        for r in &ranked_adj {
            let d_deg = fmg_js::math::hypot2(mesh.cell_lon[r.oc] as f64 - settlement.lon, mesh.cell_lat[r.oc] as f64 - settlement.lat);
            if d_deg > max_search_deg {
                max_search_deg = d_deg;
            }
        }
        if let Some(coast) = find_nearest_drawn_coast_point(&land_idx, settlement.lon, settlement.lat, max_search_deg, &meta.bounds) {
            let [nx, ny] = coast.outward_normal;
            let angles = [0.0, 0.35, -0.35, 0.7, -0.7];
            let dists_m = [65.0, 110.0, 180.0, 320.0, 600.0, 1200.0];
            let mut chosen: Option<(Point2D, Vec<usize>, [f64; 2])> = None;
            'outer: for dist_m in dists_m {
                for ang in angles {
                    let ca = fmg_js::math::cos(ang);
                    let sa = fmg_js::math::sin(ang);
                    let dx = nx * ca - ny * sa;
                    let dy = nx * sa + ny * ca;
                    let cand: Point2D = [fround(coast.pt[0] + dx * dist_m * meters_to_deg_lon), fround(coast.pt[1] + dy * dist_m * meters_to_deg_lat)];
                    if !is_point_in_drawn_ocean(state, cand, ranked_adj[0].oc) {
                        continue;
                    }
                    let oc_at_cand = find_nearest_cell(mesh, cand[0], cand[1], ranked_adj[0].oc as f64);
                    let mut valid: Vec<usize> = Vec::new();
                    for r in &ranked_adj {
                        if can_reach_ocean_cell(cand, r.oc, r.edge.as_ref(), Some([dx, dy])) {
                            valid.push(r.oc);
                        }
                    }
                    if valid.is_empty() && is_ocean_cell(state, oc_at_cand) && can_reach_ocean_cell(cand, oc_at_cand, None, Some([dx, dy])) {
                        valid.push(oc_at_cand);
                    }
                    if !valid.is_empty() {
                        chosen = Some((cand, valid, [dx, dy]));
                        break 'outer;
                    }
                }
            }
            if let Some((sea_pt, ocean_cells, outward_normal)) = chosen {
                return Some(Rc::new(ResolvedHarbor { sea_pt, ocean_cells, outward_normal }));
            }
        }
    }

    let primary = &ranked_adj[0];
    let fallback_pt = pick_safe_harbor_point(state, primary.oc, primary.edge.as_ref());
    let mut valid_fallback: Vec<usize> = Vec::new();
    for r in &ranked_adj {
        if can_reach_ocean_cell(fallback_pt, r.oc, r.edge.as_ref(), None) {
            valid_fallback.push(r.oc);
        }
    }
    let fdx = (fallback_pt[0] - settlement.lon) * cos_lat;
    let fdy = fallback_pt[1] - settlement.lat;
    let fl = fdx.hypot(fdy).max(1e-9);
    Some(Rc::new(ResolvedHarbor {
        sea_pt: fallback_pt,
        ocean_cells: if !valid_fallback.is_empty() { valid_fallback } else { vec![primary.oc] },
        outward_normal: [fdx / fl, fdy / fl],
    }))
}
