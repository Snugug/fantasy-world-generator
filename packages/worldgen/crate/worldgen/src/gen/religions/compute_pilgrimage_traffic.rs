//! Port of packages/generator/src/religions/compute-pilgrimage-traffic.ts.

use super::seed_founding_religions::round_fixed;
use crate::core::{Religion, ReligionForm, WorldState};
use crate::gen::min_heap::MinHeap;
use crate::gen::settlement_graph::{build_settlement_graph, is_surface_route, SettlementGraph};

/// The cheapest routes from every settlement to a religion's holy places, as a parent tree.
struct PilgrimRoutes {
    dist: Vec<f64>,
    parent_node: Vec<i32>,
    parent_route: Vec<i32>,
}

impl PilgrimRoutes {
    /// Reverse Dijkstra from the hearth and, a fixed offset further, each holy site.
    fn grow_from_holy_places(&mut self, graph: &SettlementGraph, r: &Religion, hearth_idx: usize) {
        let (dist, parent_node, parent_route) = (&mut self.dist, &mut self.parent_node, &mut self.parent_route);
        dist.fill(f64::INFINITY);
        parent_node.fill(-1);
        parent_route.fill(-1);
        let mut heap = MinHeap::new();
        dist[hearth_idx] = 0.0;
        heap.push(hearth_idx as u32, 0.0);

        for hs_id in &r.holy_site_settlement_ids {
            let Some(&hs_idx) = graph.idx_by_id.get(hs_id) else {
                continue;
            };
            if hs_idx == hearth_idx {
                continue;
            }
            let offset = 120.0;
            if offset < dist[hs_idx] {
                dist[hs_idx] = offset;
                heap.push(hs_idx as u32, offset);
            }
        }

        while heap.size() > 0 {
            let d = heap.peek_key();
            let u = heap.pop_id() as usize;
            if d > dist[u] {
                continue;
            }
            for edge in &graph.adj[u] {
                let v = edge.to_idx;
                let nd = d + f64::max(1.0, edge.base_cost);
                if nd < dist[v] {
                    dist[v] = nd;
                    parent_node[v] = u as i32;
                    parent_route[v] = edge.route_idx;
                    heap.push(v as u32, nd);
                }
            }
        }
    }

    /// Adds the pilgrimage demand of each settlement following `r` to every route on its way.
    fn add_flows(&self, state: &WorldState, r: &Religion, route_flows: &mut [f64]) {
        let (dist, parent_node, parent_route) = (&self.dist, &self.parent_node, &self.parent_route);
        let settlements = &state.settlements;
        let s_count = settlements.len();
        let patron_boost = if r.form == ReligionForm::Patron { 1.6 } else { 1.0 };
        for i in 0..s_count {
            if parent_node[i] == -1 {
                continue;
            }
            let s = &settlements[i];
            let share = s.religion_shares.get_num(r.id as f64).copied().unwrap_or(0.0);
            if share < 0.15 {
                continue;
            }
            let d = dist[i];
            if !d.is_finite() {
                continue;
            }
            let demand = f64::max(100.0, s.population).sqrt() * share * patron_boost * f64::exp(-d / 950.0);
            if demand <= 1e-4 {
                continue;
            }

            let mut cur = i;
            let mut steps = 0;
            while parent_node[cur] != -1 && steps < s_count {
                let r_idx = parent_route[cur];
                if r_idx >= 0 {
                    route_flows[r_idx as usize] += demand;
                }
                cur = parent_node[cur] as usize;
                steps += 1;
            }
        }
    }
}

/// One reverse-Dijkstra pass from each religion's holy destinations, accumulating pilgrimage flow onto
/// graph edges (`route_flows[routeIdx]`).
fn accumulate_pilgrimage_pass(state: &WorldState, graph: &SettlementGraph, route_flows: &mut [f64]) {
    let settlements = &state.settlements;
    let religions = &state.religions;
    let s_count = settlements.len();
    if s_count == 0 || religions.is_empty() {
        return;
    }

    let mut routes =
        PilgrimRoutes { dist: vec![0f64; s_count], parent_node: vec![-1i32; s_count], parent_route: vec![-1i32; s_count] };

    for r in religions {
        if r.form == ReligionForm::Mystery {
            continue;
        }
        let Some(&hearth_idx) = graph.idx_by_id.get(&r.center_settlement_id) else {
            continue;
        };
        routes.grow_from_holy_places(graph, r, hearth_idx);
        routes.add_flows(state, r, route_flows);
    }
}

/// Two-pass pilgrimage routing: surface routes over the Phase 1 graph, then transit routes (only when
/// rail/airship/teleportation routes exist) over all routes. Pinned routes are left as they are.
pub fn compute_pilgrimage_traffic(state: &mut WorldState) {
    if state.routes.is_empty() || state.religions.is_empty() {
        return;
    }
    let n = state.routes.len();

    let surface_graph = build_settlement_graph(state, false);
    let mut surface_flows = vec![0f64; n];
    accumulate_pilgrimage_pass(state, &surface_graph, &mut surface_flows);

    let mut max_surface = 0.0;
    for i in 0..n {
        if is_surface_route(&state.routes[i]) && surface_flows[i] > max_surface {
            max_surface = surface_flows[i];
        }
    }
    let surface_denom = if max_surface > 0.0 { f64::ln_1p(max_surface) } else { 1.0 };
    for i in 0..n {
        let r = &mut state.routes[i];
        if r.pinned || !is_surface_route(r) {
            continue;
        }
        r.traffic.pilgrimage =
            if max_surface > 0.0 { round_fixed(f64::ln_1p(surface_flows[i]) / surface_denom, 4) } else { 0.0 };
    }

    let has_transit = state.routes.iter().any(|r| !is_surface_route(r));
    if !has_transit {
        return;
    }

    let all_graph = build_settlement_graph(state, true);
    let mut all_flows = vec![0f64; n];
    accumulate_pilgrimage_pass(state, &all_graph, &mut all_flows);

    let mut max_all = 0.0;
    for &f in &all_flows {
        if f > max_all {
            max_all = f;
        }
    }
    let all_denom = if max_all > 0.0 { f64::ln_1p(max_all) } else { 1.0 };
    for i in 0..n {
        let r = &mut state.routes[i];
        if r.pinned || is_surface_route(r) {
            continue;
        }
        r.traffic.pilgrimage = if max_all > 0.0 { round_fixed(f64::ln_1p(all_flows[i]) / all_denom, 4) } else { 0.0 };
    }
}
