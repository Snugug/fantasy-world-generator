//! Push rural route (`SpurRouter`, `rural_economy_push_rural_route`) for rural economy.

use super::generate_rural_economy_args::GenerateRuralEconomyArgs;
use super::is_too_close::RuralEconomyIsTooClose;
use super::route_clearance::compound_clear_m;
use super::routes::RuralEconomyRoutes;
use super::spur_detour::{deflect_spur_around_rural_sites, nearest_point_on, step_back_along_polyline};
use super::spur_priority::RuralEconomySpurPriority;
use crate::core::{
    LandRouteSurface, Route, RouteKey, RouteMedium, RouteTraffic, RuralSite, RuralSiteKind, WorldState,
    RURAL_ROUTE_KEY_ORDER,
};
use crate::core::geo::haversine_meters;
use crate::gen::min_heap::MinHeap;
use crate::gen::road_graph::lake_dry_index::{get_lake_polygon_index, LakePolygonIndex};
use crate::gen::road_graph::river_crossing_index::{get_river_crossing_index, RiverCrossingIndex};
use crate::gen::road_graph::route_river_bridges::sanitize_and_bridge_land_route;
use crate::gen::road_graph::smooth_single_road_chain_coords::{smooth_single_road_chain_coords, SettlementByCell};
use fmg_js::jsb::Uint32Array;
use rustc_hash::FxHashMap;
use std::sync::Arc;

/// Lays one spur per rural site onto the growing road network: the network a spur may join, the
/// reusable search arrays, and the routes laid so far.
pub(super) struct SpurRouter<'a> {
    pub(super) state: &'a WorldState,
    n: usize,
    r: f64,
    pub(super) max_spur_hops: u8,
    rural_sites: &'a [RuralSite],
    pub(super) river_idx: Arc<RiverCrossingIndex>,
    pub(super) lake_idx: Arc<LakePolygonIndex>,
    pub(super) heap: MinHeap,
    /// `settlementByCell` as road-graph takes it (cell -> settlement; the last settlement on a cell wins).
    smooth_sbc: SettlementByCell<'a>,
    settlement_by_cell: FxHashMap<u32, usize>,
    pub(super) network_coord_by_cell: FxHashMap<u32, [f64; 2]>,
    network_sett_by_cell: FxHashMap<u32, i32>,
    pub(super) dist_arr: Vec<f64>,
    pub(super) hops_arr: Vec<u8>,
    pub(super) parent_arr: Vec<i32>,
    pub(super) search_gen: u32,
    pub(super) seen_arr: Vec<u32>,
    rural_routes: Vec<Route>,
}

/// One spur to lay: the network-to-site cell chain, where on the network it starts, the settlement
/// it leads to and its surface.
struct SpurPlan<'c> {
    cell_chain_from_network: &'c [u32],
    start_coord: [f64; 2],
    from_settlement_id: i32,
    surface: LandRouteSurface,
}

/// Part of `generateRuralEconomy`: `pushRuralRoute`.
pub fn rural_economy_push_rural_route(
    args: &mut GenerateRuralEconomyArgs,
    routes_part: RuralEconomyRoutes,
    is_too_close_part: RuralEconomyIsTooClose,
    mut spur_priority_part: RuralEconomySpurPriority,
) {
    let state = &*args.state;
    let RuralEconomyRoutes { n, rural_routes, .. } = routes_part;
    let RuralEconomyIsTooClose { mut rural_sites, .. } = is_too_close_part;
    let sites_for_spurs = std::mem::take(&mut spur_priority_part.sites_for_spurs);
    let mut router = SpurRouter::new(state, n, &rural_sites, spur_priority_part, rural_routes);
    for &si in &sites_for_spurs {
        router.connect_site(&rural_sites[si]);
    }
    let mut rural_routes = router.rural_routes;
    // Deterministic ordering by id
    rural_sites.sort_by_key(|a| a.id);
    rural_routes.sort_by_key(|a| a.id);
    let state = &mut *args.state;
    state.rural_sites = Some(rural_sites);
    state.set_rural_routes(rural_routes);
}

impl<'a> SpurRouter<'a> {
    /// Takes over the network and search arrays `ruralEconomySpurPriority` prepared.
    fn new(
        state: &'a WorldState,
        n: usize,
        rural_sites: &'a [RuralSite],
        spur_priority_part: RuralEconomySpurPriority,
        rural_routes: Vec<Route>,
    ) -> Self {
        let RuralEconomySpurPriority {
            max_spur_hops,
            r,
            dist_arr,
            hops_arr,
            network_coord_by_cell,
            network_sett_by_cell,
            parent_arr,
            search_gen,
            seen_arr,
            settlement_by_cell,
            ..
        } = spur_priority_part;
        let river_idx = get_river_crossing_index(state);
        let lake_idx = get_lake_polygon_index(state);
        let heap = MinHeap::new();
        let mut smooth_sbc: SettlementByCell = SettlementByCell::default();
        for &si in settlement_by_cell.values() {
            let s = &state.settlements[si];
            smooth_sbc.insert(s.cell_id as usize, s);
        }
        Self {
            state,
            n,
            r,
            max_spur_hops,
            rural_sites,
            river_idx,
            lake_idx,
            heap,
            smooth_sbc,
            settlement_by_cell,
            network_coord_by_cell,
            network_sett_by_cell,
            dist_arr,
            hops_arr,
            parent_arr,
            search_gen,
            seen_arr,
            rural_routes,
        }
    }

    /// Joins `site` to the network: straight from its own cell when that is on the network and no
    /// river or lake lies between, else along the cheapest dry path to the nearest network cell.
    fn connect_site(&mut self, site: &RuralSite) {
        let start_cell = site.cell_id;
        if start_cell as usize >= self.n {
            return;
        }

        let is_cart_spur = matches!(
            site.kind,
            RuralSiteKind::Mine
                | RuralSiteKind::Quarry
                | RuralSiteKind::Smelter
                | RuralSiteKind::Saltworks
                | RuralSiteKind::KilnWorks
                | RuralSiteKind::BreweryWinery
        );
        let spur_surface = if is_cart_spur { LandRouteSurface::UnpavedRoad } else { LandRouteSurface::Trail };

        let direct_candidate = self.network_coord_by_cell.get(&start_cell).copied();
        if let Some(direct_target) = direct_candidate {
            let crosses_river = self.river_idx.segment_crosses_river(direct_target, [site.lon, site.lat], 14.0);
            let crosses_lake = self.lake_idx.segment_crosses_any_lake(direct_target, [site.lon, site.lat]);
            if !crosses_river && !crosses_lake {
                let d = crate::math::len2(direct_target[0] - site.lon, direct_target[1] - site.lat);
                if d > 0.0004 {
                    self.push_direct_spur(site, direct_target, spur_surface);
                }
                return;
            }
        }

        if let Some(goal) = self.search_network(start_cell) {
            self.push_searched_spur(site, goal, spur_surface);
        } else if let Some(direct_target) = direct_candidate
            .filter(|&dt| !self.lake_idx.segment_crosses_any_lake(dt, [site.lon, site.lat]))
        {
            // Unavoidable river crossing when no same-bank network road exists within max_spur_hops;
            // `push_rural_route` snaps it perpendicularly and emits a proper bridge/ferry span.
            self.push_direct_spur(site, direct_target, spur_surface);
        }
    }

    /// Lays a spur straight from the network point on the site's own cell.
    fn push_direct_spur(&mut self, site: &RuralSite, direct_target: [f64; 2], surface: LandRouteSurface) {
        let start_cell = site.cell_id;
        let from_id =
            self.network_sett_by_cell.get(&start_cell).copied().unwrap_or(site.nearest_settlement_id as i32);
        self.push_rural_route(
            site,
            &SpurPlan {
                cell_chain_from_network: &[start_cell],
                start_coord: direct_target,
                from_settlement_id: from_id,
                surface,
            },
        );
    }

    /// Lays a spur along the searched path from the network cell `goal` and adds its cells to the
    /// network.
    fn push_searched_spur(&mut self, site: &RuralSite, goal: u32, surface: LandRouteSurface) {
        let (state, mesh) = (self.state, &self.state.mesh);
        let cell_chain_from_network = self.trace_chain_from_network(goal, site.cell_id);
        let start_coord = self
            .network_coord_by_cell
            .get(&goal)
            .copied()
            .unwrap_or([mesh.cell_lon[goal as usize] as f64, mesh.cell_lat[goal as usize] as f64]);
        let from_id = self
            .settlement_by_cell
            .get(&goal)
            .map(|&i| state.settlements[i].id as i32)
            .or_else(|| self.network_sett_by_cell.get(&goal).copied())
            .unwrap_or(site.nearest_settlement_id as i32);
        let spur_pts = self.push_rural_route(
            site,
            &SpurPlan {
                cell_chain_from_network: &cell_chain_from_network,
                start_coord,
                from_settlement_id: from_id,
                surface,
            },
        );
        self.register_spur_cells(site, &cell_chain_from_network, &spur_pts, from_id);
    }

    /// Register spur cells so neighboring mines/smelters branch cleanly off this haulage road
    /// outside the compound instead of starting in the middle of its yard/pit.
    fn register_spur_cells(&mut self, site: &RuralSite, cell_chain_from_network: &[u32], spur_pts: &[[f64; 2]], from_id: i32) {
        let mesh = &self.state.mesh;
        let start_cell = site.cell_id;
        let branch_back_m = compound_clear_m(site.kind) + 40.0;
        for &cid in &cell_chain_from_network[1..] {
            if let std::collections::hash_map::Entry::Vacant(e) = self.network_coord_by_cell.entry(cid) {
                let centre = [mesh.cell_lon[cid as usize] as f64, mesh.cell_lat[cid as usize] as f64];
                e.insert(if cid == start_cell && spur_pts.len() >= 2 {
                    step_back_along_polyline(spur_pts, branch_back_m, self.r)
                } else if cid == start_cell {
                    [site.lon, site.lat]
                } else if spur_pts.len() >= 2 {
                    // A spur that later branches here starts on this spur's road, not at the cell centre.
                    nearest_point_on(spur_pts, centre)
                } else {
                    centre
                });
                self.network_sett_by_cell.insert(cid, from_id);
            }
        }
    }

    /// The smoothed spur line from the network to the site, pinned to both ends and bent around
    /// other sites' compounds; fewer than two points when no line could be drawn.
    fn smooth_spur_points(&self, site: &RuralSite, plan: &SpurPlan) -> Vec<[f64; 2]> {
        let (cell_chain_from_network, start_coord) = (plan.cell_chain_from_network, plan.start_coord);
        let mut smooth_pts: Vec<[f64; 2]>;
        if cell_chain_from_network.len() >= 2 {
            smooth_pts = {
                let chain: Vec<usize> = cell_chain_from_network.iter().map(|&c| c as usize).collect();
                smooth_single_road_chain_coords(self.state, &chain, &self.smooth_sbc)
            };
            if smooth_pts.len() >= 2 {
                smooth_pts[0] = [(start_coord[0] as f32 as f64), (start_coord[1] as f32 as f64)];
                let last = smooth_pts.len() - 1;
                smooth_pts[last] = [(site.lon as f32 as f64), (site.lat as f32 as f64)];
            }
        } else {
            smooth_pts = vec![[(start_coord[0] as f32 as f64), (start_coord[1] as f32 as f64)], [(site.lon as f32 as f64), (site.lat as f32 as f64)]];
        }
        if smooth_pts.len() < 2 {
            return Vec::new();
        }
        deflect_spur_around_rural_sites(self.state, &mut smooth_pts, self.rural_sites, site.id);
        smooth_pts
    }

    /// The `pushRuralRoute` closure.
    fn push_rural_route(&mut self, site: &RuralSite, plan: &SpurPlan) -> Vec<[f64; 2]> {
        let surface = plan.surface;
        let smooth_pts = self.smooth_spur_points(site, plan);
        if smooth_pts.len() < 2 {
            return Vec::new();
        }
        let mut raw_flat: Vec<f32> = Vec::with_capacity(smooth_pts.len() * 2);
        for p in &smooth_pts {
            raw_flat.push(p[0] as f32);
            raw_flat.push(p[1] as f32);
        }
        let bridged = sanitize_and_bridge_land_route(self.state, &raw_flat, surface == LandRouteSurface::PavedRoad);
        let flat = bridged.coordinates;
        let out_count = flat.len() >> 1;
        let mut out_pts: Vec<[f64; 2]> = Vec::with_capacity(out_count);
        let mut length_m = 0.0;
        for i in 0..out_count {
            let pt = [flat[i * 2] as f64, flat[i * 2 + 1] as f64];
            if i > 0 {
                length_m += haversine_meters(out_pts[i - 1][0], out_pts[i - 1][1], pt[0], pt[1], self.r);
            }
            out_pts.push(pt);
        }
        let bridge_spans = (!bridged.bridge_spans.is_empty()).then_some(bridged.bridge_spans);
        let ferry_spans = (!bridged.ferry_spans.is_empty()).then_some(bridged.ferry_spans);
        let mut key_order = RURAL_ROUTE_KEY_ORDER.to_vec();
        if bridge_spans.is_some() {
            key_order.push(RouteKey::bridge_spans);
        }
        if ferry_spans.is_some() {
            key_order.push(RouteKey::ferry_spans);
        }
        let route = Route {
            id: 900_000 + site.id,
            medium: RouteMedium::Land,
            surface: Some(surface),
            cell_path: Uint32Array::from(plan.cell_chain_from_network.to_vec()),
            coordinates: flat,
            tunnel_spans: None,
            shared_spans: None,
            bridge_spans,
            ferry_spans,
            from_settlement_id: plan.from_settlement_id,
            to_settlement_id: -1,
            to_rural_site_id: Some(site.id),
            traffic: RouteTraffic {
                trade: if surface == LandRouteSurface::UnpavedRoad { 0.32 } else { 0.16 },
                administrative: 0.0,
                pilgrimage: 0.0,
                military: 0.0,
            },
            pinned: false,
            length_meters: Some(length_m),
            surface_before_rail: None,
            key_order,
        };
        self.rural_routes.push(route);
        out_pts
    }
}
