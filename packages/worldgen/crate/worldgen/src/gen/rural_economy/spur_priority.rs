//! Spur priority (`RuralEconomySpurPriority`, `rural_economy_spur_priority`) for rural economy.

use super::rural_cell_state::RuralCellState;
use super::default_radius_meters_for::spur_priority;
use super::generate_rural_economy_args::GenerateRuralEconomyArgs;
use super::is_too_close::RuralEconomyIsTooClose;
use super::place_rural_sites::place_rural_sites;
use super::routes::RuralEconomyRoutes;
use crate::core::{Route, RouteMedium, WorldState};
use rustc_hash::FxHashMap;

/// Part of `generateRuralEconomy`: the values `ruralEconomySpurPriority` creates.
/// `settlementByCell` maps a cell to an index into `state.settlements` (last settlement on the
/// cell wins, as `new Map(entries)` does); `sitesForSpurs` holds indexes into `ruralSites`.
pub struct RuralEconomySpurPriority {
    pub max_spur_hops: u8,
    pub r: f64,
    pub dist_arr: Vec<f64>,
    pub hops_arr: Vec<u8>,
    pub network_coord_by_cell: FxHashMap<u32, [f64; 2]>,
    pub network_sett_by_cell: FxHashMap<u32, i32>,
    pub parent_arr: Vec<i32>,
    pub search_gen: u32,
    pub seen_arr: Vec<u32>,
    pub settlement_by_cell: FxHashMap<u32, usize>,
    pub sites_for_spurs: Vec<usize>,
}

/// Part of `generateRuralEconomy`: `nextSiteId`, `usedNames`, `usedSiteCells`, `placedOreMineCells`,
/// `seenGemSpecialties`, `settlementByCell` and what goes with them.
pub fn rural_economy_spur_priority(
    args: &mut GenerateRuralEconomyArgs,
    routes_part: &RuralEconomyRoutes,
    b_part: &mut RuralCellState,
    is_too_close_part: &mut RuralEconomyIsTooClose,
) -> RuralEconomySpurPriority {
    let state = &*args.state;
    let n = routes_part.n;
    place_rural_sites(state, routes_part, b_part, is_too_close_part);
    let rural_sites = &is_too_close_part.rural_sites;
    // 7. Build first-class terrain-routed `Route` spurs
    let mut network = SpurNetwork::of_settlements(state, b_part);
    for r in &state.routes {
        network.add_land_route(state, b_part, r, n);
    }
    let mut sites_for_spurs: Vec<usize> = (0..rural_sites.len()).collect();
    sites_for_spurs.sort_by(|&a, &b2| {
        let (a, b2) = (&rural_sites[a], &rural_sites[b2]);
        spur_priority(a.kind).total_cmp(&spur_priority(b2.kind)).then(a.id.cmp(&b2.id))
    });
    RuralEconomySpurPriority {
        max_spur_hops: 24,
        r: state.meta.planet_radius_meters,
        dist_arr: vec![0.0; n],
        hops_arr: vec![0; n],
        network_coord_by_cell: network.coord_by_cell,
        network_sett_by_cell: network.sett_by_cell,
        parent_arr: vec![0; n],
        search_gen: 0,
        seen_arr: vec![0; n],
        settlement_by_cell: network.settlement_by_cell,
        sites_for_spurs,
    }
}

/// The cells a spur may join: every settlement and every cell of an existing land route, each with
/// the point on the network to join at and the settlement it leads to.
struct SpurNetwork {
    settlement_by_cell: FxHashMap<u32, usize>,
    coord_by_cell: FxHashMap<u32, [f64; 2]>,
    sett_by_cell: FxHashMap<u32, i32>,
}

impl SpurNetwork {
    /// The network of the settlements alone, in id order.
    fn of_settlements(state: &WorldState, b_part: &RuralCellState) -> Self {
        let mut settlement_by_cell: FxHashMap<u32, usize> = FxHashMap::default();
        let mut network_coord_by_cell: FxHashMap<u32, [f64; 2]> = FxHashMap::default();
        let mut network_sett_by_cell: FxHashMap<u32, i32> = FxHashMap::default();
        for &si in &b_part.sorted_settlements {
            let s = &state.settlements[si];
            settlement_by_cell.insert(s.cell_id, si);
        }
        for &si in &b_part.sorted_settlements {
            let s = &state.settlements[si];
            network_coord_by_cell.insert(s.cell_id, [s.lon, s.lat]);
            network_sett_by_cell.insert(s.cell_id, s.id as i32);
        }
        Self { settlement_by_cell, coord_by_cell: network_coord_by_cell, sett_by_cell: network_sett_by_cell }
    }

    /// Adds the cells of a land route (not a rural spur), each joined at the route vertex nearest
    /// its centre.
    fn add_land_route(&mut self, state: &WorldState, b_part: &RuralCellState, r: &Route, n: usize) {
        let mesh = &state.mesh;
        if r.medium != RouteMedium::Land || r.to_rural_site_id.is_some() {
            return;
        }
        let path = &r.cell_path;
        let coords = &r.coordinates;
        let pt_count = coords.len() >> 1;
        if path.is_empty() || pt_count == 0 {
            return;
        }
        for i in 0..path.len() {
            let c = path[i];
            if c as usize >= n || self.coord_by_cell.contains_key(&c) {
                continue;
            }
            let cx = mesh.cell_lon[c as usize] as f64;
            let cy = mesh.cell_lat[c as usize] as f64;
            let ptc = pt_count as f64;
            let approx_idx =
                f64::min(ptc - 1.0, ((i as f64 / f64::max(1.0, path.len() as f64 - 1.0)) * (ptc - 1.0)).round());
            let lo = f64::max(0.0, approx_idx - 4.0) as usize;
            let hi = f64::min(ptc - 1.0, approx_idx + 4.0) as usize;
            let mut best_x = cx;
            let mut best_y = cy;
            let mut best_d2 = f64::INFINITY;
            for k in lo..=hi {
                let px = coords[k * 2] as f64;
                let py = coords[k * 2 + 1] as f64;
                let d2 = (px - cx) * (px - cx) + (py - cy) * (py - cy);
                if d2 < best_d2 {
                    best_d2 = d2;
                    best_x = px;
                    best_y = py;
                }
            }
            self.coord_by_cell.insert(c, [best_x, best_y]);
            let ns = b_part.nearest_sett_id[c as usize];
            self.sett_by_cell.insert(c, if ns >= 0 { ns } else { r.from_settlement_id });
        }
    }
}
