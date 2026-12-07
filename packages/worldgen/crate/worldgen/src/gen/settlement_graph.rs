//! Port of packages/generator/src/settlement-graph.ts.

use super::det_geo::haversine_meters;
use crate::core::{LandRouteSurface, Route, RouteMedium, WorldState};
use fmg_js::{sort, JsMap};

/// `GraphEdge.medium`: `Route['medium'] | 'overland' | 'open-sea'`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GraphMedium {
    Route(RouteMedium),
    Overland,
    OpenSea,
}

impl GraphMedium {
    /// `edge.medium === m` for a route medium `m`.
    pub fn is(self, m: RouteMedium) -> bool {
        self == GraphMedium::Route(m)
    }
}

#[derive(Clone, Debug)]
pub struct GraphEdge {
    pub to_idx: usize,
    /// -1 for synthetic overland/open-sea fallback.
    pub route_idx: i32,
    pub medium: GraphMedium,
    pub length_km: f64,
    pub base_cost: f64,
    pub trade: f64,
}

#[derive(Clone, Debug)]
pub struct SettlementGraph {
    pub adj: Vec<Vec<GraphEdge>>,
    pub idx_by_id: JsMap<u32, usize>,
}

/// `isSurfaceRoute`.
pub fn is_surface_route(r: &Route) -> bool {
    r.to_rural_site_id.is_none()
        && (r.medium == RouteMedium::Land || r.medium == RouteMedium::River || r.medium == RouteMedium::Sea)
}

/// `surfaceCostPerKm`: `(perKm, fixed)`.
pub fn surface_cost_per_km(r: &Route) -> (f64, f64) {
    if r.medium == RouteMedium::Sea {
        return (1.8, 120.0);
    }
    if r.medium == RouteMedium::River {
        return (1.1, 0.0);
    }
    let surface = r.surface_before_rail.or(r.surface);
    if surface == Some(LandRouteSurface::PavedRoad) {
        return (1.0, 0.0);
    }
    if surface == Some(LandRouteSurface::UnpavedRoad) {
        return (1.5, 0.0);
    }
    (2.5, 0.0)
}

/// `transitCostPerKm`: `(perKm, fixed)`.
pub fn transit_cost_per_km(r: &Route) -> (f64, f64) {
    if r.medium == RouteMedium::Rail {
        return (0.55, 15.0);
    }
    if r.medium == RouteMedium::Airship {
        return (0.35, 45.0);
    }
    if r.medium == RouteMedium::Teleportation {
        return (0.02, 35.0);
    }
    surface_cost_per_km(r)
}

/// `computeDryLandComponents` (the private one of this file).
fn compute_dry_land_components(state: &WorldState) -> Vec<i32> {
    let mesh = &state.mesh;
    let cells = &state.cells;
    let n = mesh.cell_count as usize;
    let mut comp = vec![-1i32; n];
    let mut queue = vec![0usize; n];
    let mut next_comp = 0i32;

    for start in 0..n {
        if comp[start] != -1 {
            continue;
        }
        if (cells.elevation_meters[start] as f64) < 0.0 || cells.waterbody_id[start] != -1 {
            continue;
        }
        let cid = next_comp;
        next_comp += 1;
        comp[start] = cid;
        let mut head = 0;
        let mut tail = 0;
        queue[tail] = start;
        tail += 1;
        while head < tail {
            let c = queue[head];
            head += 1;
            let s = mesh.cell_neighbor_offsets[c] as usize;
            let e = mesh.cell_neighbor_offsets[c + 1] as usize;
            for i in s..e {
                let nb = mesh.cell_neighbor_ids[i] as usize;
                if comp[nb] != -1 {
                    continue;
                }
                if (cells.elevation_meters[nb] as f64) < 0.0 || cells.waterbody_id[nb] != -1 {
                    continue;
                }
                comp[nb] = cid;
                queue[tail] = nb;
                tail += 1;
            }
        }
    }
    comp
}

/// `buildSettlementGraph`: an undirected weighted settlement adjacency graph over either Phase 1
/// pre-industrial routes (`include_transit = false`) or all active routes.
pub fn build_settlement_graph(state: &WorldState, include_transit: bool) -> SettlementGraph {
    let settlements = &state.settlements;
    let routes = &state.routes;
    let meta = &state.meta;
    let count = settlements.len();
    let mut adj: Vec<Vec<GraphEdge>> = (0..count).map(|_| Vec::new()).collect();
    let mut idx_by_id: JsMap<u32, usize> = fmg_js::collections::js_map();
    for (i, s) in settlements.iter().enumerate() {
        idx_by_id.insert(s.id, i);
    }
    let lookup = |id: i32| -> Option<usize> {
        if id < 0 {
            None
        } else {
            idx_by_id.get(&(id as u32)).copied()
        }
    };

    for (ri, r) in routes.iter().enumerate() {
        if !include_transit && !is_surface_route(r) {
            continue;
        }
        let (Some(u), Some(v)) = (lookup(r.from_settlement_id), lookup(r.to_settlement_id)) else {
            continue;
        };
        if u == v {
            continue;
        }
        let su = &settlements[u];
        let sv = &settlements[v];
        let length_km = fmg_js::max(
            1.0,
            r.length_meters
                .unwrap_or_else(|| haversine_meters(su.lon, su.lat, sv.lon, sv.lat, meta.planet_radius_meters))
                / 1000.0,
        );
        let (per_km, fixed) = if include_transit { transit_cost_per_km(r) } else { surface_cost_per_km(r) };
        let t = r.traffic.trade;
        let trade = fmg_js::max(0.0, fmg_js::min(1.0, if fmg_js::truthy(t) { t } else { 0.0 }));
        let traffic_discount = 1.0 / (1.0 + 0.85 * trade);
        let base_cost = (length_km * per_km + fixed) * traffic_discount;
        let medium = GraphMedium::Route(r.medium);
        adj[u].push(GraphEdge { to_idx: v, route_idx: ri as i32, medium, length_km, base_cost, trade });
        adj[v].push(GraphEdge { to_idx: u, route_idx: ri as i32, medium, length_km, base_cost, trade });
    }

    let has_isolated = adj.iter().any(|a| a.is_empty());
    if has_isolated && count > 1 {
        let comp = compute_dry_land_components(state);
        for i in 0..count {
            if !adj[i].is_empty() {
                continue;
            }
            let si = &settlements[i];
            let ci = comp.get(si.cell_id as usize).copied().unwrap_or(-1);
            let mut same_land: Vec<(usize, f64)> = Vec::new();
            let mut best_cross_idx: i64 = -1;
            let mut best_cross_km = f64::INFINITY;
            for j in 0..count {
                if i == j {
                    continue;
                }
                let sj = &settlements[j];
                let km = fmg_js::max(
                    1.0,
                    haversine_meters(si.lon, si.lat, sj.lon, sj.lat, meta.planet_radius_meters) / 1000.0,
                );
                if ci >= 0 && comp.get(sj.cell_id as usize).copied() == Some(ci) {
                    same_land.push((j, km));
                } else if km < best_cross_km {
                    best_cross_km = km;
                    best_cross_idx = j as i64;
                }
            }
            sort::sort_by(&mut same_land, |a, b| a.1 - b.1);
            same_land.truncate(2);
            for &(idx, km) in &same_land {
                let base_cost = km * 4.5;
                adj[i].push(GraphEdge {
                    to_idx: idx,
                    route_idx: -1,
                    medium: GraphMedium::Overland,
                    length_km: km,
                    base_cost,
                    trade: 0.0,
                });
                adj[idx].push(GraphEdge {
                    to_idx: i,
                    route_idx: -1,
                    medium: GraphMedium::Overland,
                    length_km: km,
                    base_cost,
                    trade: 0.0,
                });
            }
            if same_land.is_empty() && best_cross_idx >= 0 {
                let b = best_cross_idx as usize;
                let base_cost = best_cross_km * 18.0 + 300.0;
                adj[i].push(GraphEdge {
                    to_idx: b,
                    route_idx: -1,
                    medium: GraphMedium::OpenSea,
                    length_km: best_cross_km,
                    base_cost,
                    trade: 0.0,
                });
                adj[b].push(GraphEdge {
                    to_idx: i,
                    route_idx: -1,
                    medium: GraphMedium::OpenSea,
                    length_km: best_cross_km,
                    base_cost,
                    trade: 0.0,
                });
            }
        }
    }

    SettlementGraph { adj, idx_by_id }
}
