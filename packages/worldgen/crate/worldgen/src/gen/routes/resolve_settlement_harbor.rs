//! Port of packages/generator/src/routes/resolve-settlement-harbor.ts.

use super::build_safe_sea_coordinates::get_adjacent_ocean_cells;
use super::find_nearest_drawn_coast_point::{find_nearest_drawn_coast_point, DrawnCoastPoint};
use super::land_clearance_at::{LandmassPolygonIndex, DEG_TO_RAD};
use super::landmass_index_of::landmass_index_of;
use super::segment_stays_ocean::{is_point_in_drawn_ocean, pick_safe_harbor_point, segment_stays_ocean, ResolvedHarbor};
use crate::core::{Settlement, WorldState};
use crate::core::geo::haversine_meters;
use crate::gen::road_graph::is_ocean_cell;
use crate::gen::spline::Point2D;
use crate::gen::voronoi_geom::{get_shared_voronoi_edge, SharedVoronoiEdge};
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

/// The search for a settlement's harbor: its adjacent ocean cells (nearest first) and the
/// degrees one meter spans at its latitude.
struct HarborSearch<'a> {
    state: &'a WorldState,
    settlement: &'a Settlement,
    ranked_adj: Vec<Ranked>,
    cos_lat: f64,
    meters_to_deg_lat: f64,
    meters_to_deg_lon: f64,
}

impl HarborSearch<'_> {
    /// Whether `sea_pt` has an ocean-safe way to the center of ocean cell `oc`: directly, by a
    /// step along the outward normal `out_n`, or through the harbor point on the shared `edge`.
    fn can_reach_ocean_cell(&self, sea_pt: Point2D, oc: usize, edge: Option<&SharedVoronoiEdge>, out_n: Option<[f64; 2]>) -> bool {
        let state = self.state;
        let mesh = &state.mesh;
        let center: Point2D = [mesh.cell_lon[oc] as f64, mesh.cell_lat[oc] as f64];
        if segment_stays_ocean(state, sea_pt, center, oc) {
            return true;
        }
        if let Some([nx, ny]) = out_n {
            for step_m in [220.0, 480.0] {
                let mid: Point2D = [
                    ((sea_pt[0] + nx * step_m * self.meters_to_deg_lon) as f32 as f64),
                    ((sea_pt[1] + ny * step_m * self.meters_to_deg_lat) as f32 as f64),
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
    }

    /// The harbor `dist_m` meters off the drawn coast point, along its outward normal turned by
    /// `ang` radians, when that point is in drawn ocean and reaches an ocean cell.
    fn harbor_off_coast_point(&self, coast: &DrawnCoastPoint, dist_m: f64, ang: f64) -> Option<ResolvedHarbor> {
        let state = self.state;
        let ranked_adj = &self.ranked_adj;
        let [nx, ny] = coast.outward_normal;
        let ca = f64::cos(ang);
        let sa = f64::sin(ang);
        let dx = nx * ca - ny * sa;
        let dy = nx * sa + ny * ca;
        let cand: Point2D = [((coast.pt[0] + dx * dist_m * self.meters_to_deg_lon) as f32 as f64), ((coast.pt[1] + dy * dist_m * self.meters_to_deg_lat) as f32 as f64)];
        if !is_point_in_drawn_ocean(state, cand, ranked_adj[0].oc) {
            return None;
        }
        let oc_at_cand = state.mesh.nearest_cell(cand[0], cand[1], ranked_adj[0].oc);
        let mut valid: Vec<usize> = Vec::new();
        for r in ranked_adj {
            if self.can_reach_ocean_cell(cand, r.oc, r.edge.as_ref(), Some([dx, dy])) {
                valid.push(r.oc);
            }
        }
        if valid.is_empty() && is_ocean_cell(state, oc_at_cand) && self.can_reach_ocean_cell(cand, oc_at_cand, None, Some([dx, dy])) {
            valid.push(oc_at_cand);
        }
        if valid.is_empty() {
            return None;
        }
        Some(ResolvedHarbor { sea_pt: cand, ocean_cells: valid, outward_normal: [dx, dy] })
    }

    /// The nearest harbor just off the drawn coast by the settlement, trying points ever further
    /// out and fanned to either side of the coast's outward normal.
    fn harbor_off_drawn_coast(&self, land_idx: &LandmassPolygonIndex) -> Option<ResolvedHarbor> {
        let (state, settlement) = (self.state, self.settlement);
        let mesh = &state.mesh;
        let mut max_search_deg = 0.05;
        for r in &self.ranked_adj {
            let d_deg = crate::math::len2(mesh.cell_lon[r.oc] as f64 - settlement.lon, mesh.cell_lat[r.oc] as f64 - settlement.lat);
            if d_deg > max_search_deg {
                max_search_deg = d_deg;
            }
        }
        let coast = find_nearest_drawn_coast_point(land_idx, settlement.lon, settlement.lat, max_search_deg, &state.meta.bounds)?;
        let angles = [0.0, 0.35, -0.35, 0.7, -0.7];
        let dists_m = [65.0, 110.0, 180.0, 320.0, 600.0, 1200.0];
        for dist_m in dists_m {
            for ang in angles {
                if let Some(harbor) = self.harbor_off_coast_point(&coast, dist_m, ang) {
                    return Some(harbor);
                }
            }
        }
        None
    }

    /// The harbor at the safe point on the edge shared with the nearest ocean cell.
    fn harbor_on_nearest_edge(&self) -> ResolvedHarbor {
        let (state, settlement) = (self.state, self.settlement);
        let primary = &self.ranked_adj[0];
        let fallback_pt = pick_safe_harbor_point(state, primary.oc, primary.edge.as_ref());
        let mut valid_fallback: Vec<usize> = Vec::new();
        for r in &self.ranked_adj {
            if self.can_reach_ocean_cell(fallback_pt, r.oc, r.edge.as_ref(), None) {
                valid_fallback.push(r.oc);
            }
        }
        let fdx = (fallback_pt[0] - settlement.lon) * self.cos_lat;
        let fdy = fallback_pt[1] - settlement.lat;
        let fl = crate::math::len2(fdx, fdy).max(1e-9);
        ResolvedHarbor {
            sea_pt: fallback_pt,
            ocean_cells: if !valid_fallback.is_empty() { valid_fallback } else { vec![primary.oc] },
            outward_normal: [fdx / fl, fdy / fl],
        }
    }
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
    ranked_adj.sort_by(|a, b| a.d.total_cmp(&b.d));

    let land_idx = landmass_index_of(state);
    let cos_lat = f64::max(0.15, f64::cos(settlement.lat * DEG_TO_RAD));
    let meters_to_deg_lat = 180.0 / (std::f64::consts::PI * meta.planet_radius_meters);
    let meters_to_deg_lon = meters_to_deg_lat / cos_lat;
    let search = HarborSearch { state, settlement, ranked_adj, cos_lat, meters_to_deg_lat, meters_to_deg_lon };

    if !land_idx.empty {
        if let Some(harbor) = search.harbor_off_drawn_coast(&land_idx) {
            return Some(Rc::new(harbor));
        }
    }
    Some(Rc::new(search.harbor_on_nearest_edge()))
}
