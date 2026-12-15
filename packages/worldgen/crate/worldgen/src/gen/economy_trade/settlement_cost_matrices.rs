//! Port of packages/generator/src/economy-trade/settlement-cost-matrices.ts.

use super::compute_production_and_demand::{
    build_adjacency, class_change_cost_table, Adjacency, ShortestPaths, TrafficClass, TransportGraph, CLASSES,
    MARKET_DECAY_EXPONENT, MARKET_REFERENCE_COST, PORT_TRANSFER_COST, WATER_CLASS,
};
use crate::gen::min_heap::MinHeap;
use crate::indexed_heap::IndexedHeap;
use rustc_hash::FxHashMap;
#[cfg(feature = "parallel")]
use rustc_hash::FxHashSet;
use std::rc::Rc;

#[cfg(feature = "parallel")]
use rayon::prelude::*;

/// Dijkstra over (node, class of the arriving edge) states.
fn shortest_paths(graph: &TransportGraph, adj: &Adjacency, source: usize, land_only: bool, fast: Option<&mut IndexedHeap>) -> ShortestPaths {
    let n = graph.node_count * CLASSES;
    let mut dist = vec![f64::INFINITY; n];
    let mut prev_state = vec![-1i32; n];
    let mut prev_edge = vec![-1i32; n];
    let mut used_water = vec![0u8; n];
    let change = class_change_cost_table();
    if let Some(heap) = fast {
        // Step costs are non-negative (checked by the caller): same visits as the lazy heap below.
        heap.reset(n);
        for c in 0..WATER_CLASS {
            dist[source * CLASSES + c] = 0.0;
            heap.push_or_decrease((source * CLASSES + c) as u32, 0.0);
        }
        while let Some((state, key)) = heap.pop() {
            let state = state as usize;
            let node = state / CLASSES;
            let cls = state - node * CLASSES;
            let end = adj.start[node + 1];
            for i in adj.start[node]..end {
                let edge_cls = adj.cls[i] as usize;
                if land_only && edge_cls == WATER_CLASS {
                    continue;
                }
                let next = adj.other[i] * CLASSES + edge_cls;
                let nd = key + adj.cost[i] + change[cls * CLASSES + edge_cls];
                if nd < dist[next] {
                    dist[next] = nd;
                    prev_state[next] = state as i32;
                    prev_edge[next] = adj.edge[i] as i32;
                    used_water[next] = if edge_cls == WATER_CLASS { 1 } else { used_water[state] };
                    heap.push_or_decrease(next as u32, nd);
                }
            }
        }
        return ShortestPaths { dist, prev_state, prev_edge, used_water };
    }
    let mut heap = MinHeap::new();
    for c in 0..WATER_CLASS {
        dist[source * CLASSES + c] = 0.0;
        heap.push((source * CLASSES + c) as u32, 0.0);
    }
    loop {
        let key = heap.peek_key();
        let state = heap.pop_id();
        if state < 0 {
            break;
        }
        let state = state as usize;
        if key > dist[state] {
            continue;
        }
        let node = state / CLASSES;
        let cls = state - node * CLASSES;
        let end = adj.start[node + 1];
        for i in adj.start[node]..end {
            let edge_cls = adj.cls[i] as usize;
            if land_only && edge_cls == WATER_CLASS {
                continue;
            }
            let next = adj.other[i] * CLASSES + edge_cls;
            let nd = key + adj.cost[i] + change[cls * CLASSES + edge_cls];
            if nd < dist[next] {
                dist[next] = nd;
                prev_state[next] = state as i32;
                prev_edge[next] = adj.edge[i] as i32;
                used_water[next] = if edge_cls == WATER_CLASS { 1 } else { used_water[state] };
                heap.push(next as u32, nd);
            }
        }
    }
    ShortestPaths { dist, prev_state, prev_edge, used_water }
}

/// `{ state, cost }` of `bestEnd`.
#[derive(Clone, Copy, Debug)]
pub struct BestEnd {
    pub state: usize,
    pub cost: f64,
}

/// Cheapest way to finish at `node` with the goods back on land.
fn best_end(sp: &ShortestPaths, node: usize) -> BestEnd {
    let mut state = node * CLASSES;
    let mut cost = sp.dist[state];
    for c in 1..CLASSES {
        let v = sp.dist[node * CLASSES + c] + if c == WATER_CLASS { PORT_TRANSFER_COST } else { 0.0 };
        if v < cost {
            cost = v;
            state = node * CLASSES + c;
        }
    }
    BestEnd { state, cost }
}

/// Shortest-path searches over one transport graph, run once per (source node, land-only or not).
pub struct TransportPaths<'g> {
    pub graph: &'g TransportGraph,
    adj: Adjacency,
    cache: FxHashMap<usize, Rc<ShortestPaths>>,
    /// Some when every step cost is >= 0 (no NaN): searches then use an indexed heap.
    heap: Option<IndexedHeap>,
}

impl<'g> TransportPaths<'g> {
    pub fn new(graph: &'g TransportGraph) -> Self {
        let adj = build_adjacency(graph);
        let non_negative =
            adj.cost.iter().all(|&c| c >= 0.0) && class_change_cost_table().iter().all(|&c| c >= 0.0);
        // A graph with the same adjacency as an earlier one in this scope has the same searches.
        let cache = crate::memo::take_transport_paths(&adj).unwrap_or_default();
        TransportPaths { graph, adj, cache, heap: if non_negative { Some(IndexedHeap::new()) } else { None } }
    }

    /// Searches from `node`, over land and water or (`land_only`) over land alone.
    pub fn from(&mut self, node: usize, land_only: bool) -> Rc<ShortestPaths> {
        let key = node * 2 + usize::from(land_only);
        if let Some(sp) = self.cache.get(&key) {
            return sp.clone();
        }
        let sp = Rc::new(shortest_paths(self.graph, &self.adj, node, land_only, self.heap.as_mut()));
        self.cache.insert(key, sp.clone());
        sp
    }

    /// Precomputes uncached shortest-path trees for `nodes` in parallel (bit-exact with `from`).
    pub fn precompute_batch(&mut self, nodes: &[usize], land_only: bool) {
        #[cfg(feature = "parallel")]
        {
            let mut missing: Vec<usize> = Vec::new();
            let mut seen: FxHashSet<usize> = FxHashSet::default();
            for &node in nodes {
                let key = node * 2 + usize::from(land_only);
                if !self.cache.contains_key(&key) && seen.insert(node) {
                    missing.push(node);
                }
            }
            if missing.len() < 2 {
                return;
            }
            let graph = self.graph;
            let adj = &self.adj;
            let use_fast = self.heap.is_some();
            let computed: Vec<(usize, ShortestPaths)> = missing
                .par_iter()
                .map_init(
                    || if use_fast { Some(IndexedHeap::new()) } else { None },
                    |heap, &node| (node, shortest_paths(graph, adj, node, land_only, heap.as_mut())),
                )
                .collect();
            for (node, sp) in computed {
                let key = node * 2 + usize::from(land_only);
                self.cache.insert(key, Rc::new(sp));
            }
        }
        #[cfg(not(feature = "parallel"))]
        {
            let _ = (nodes, land_only);
        }
    }

    /// Precomputes all-mode and needed land-only shortest-path trees for `pairs` in parallel.
    pub fn precompute_for_pairs(&mut self, graph: &TransportGraph, pairs: &[super::DemandPair]) {
        #[cfg(feature = "parallel")]
        {
            let mut sources: Vec<usize> = Vec::new();
            let mut seen: FxHashSet<usize> = FxHashSet::default();
            for p in pairs {
                if p.from_id == p.to_id || !(p.tonnes > 0.0) {
                    continue;
                }
                if let (Some(&from), Some(_)) =
                    (graph.node_of_settlement.get(&p.from_id), graph.node_of_settlement.get(&p.to_id))
                {
                    if seen.insert(from) {
                        sources.push(from);
                    }
                }
            }
            self.precompute_batch(&sources, false);
            let mut land_needed: Vec<usize> = Vec::new();
            let mut land_seen: FxHashSet<usize> = FxHashSet::default();
            for p in pairs {
                if p.cls != TrafficClass::Market || p.from_id == p.to_id || !(p.tonnes > 0.0) {
                    continue;
                }
                if let (Some(&from), Some(&to)) =
                    (graph.node_of_settlement.get(&p.from_id), graph.node_of_settlement.get(&p.to_id))
                {
                    if land_seen.contains(&from) {
                        continue;
                    }
                    let all = self.from(from, false);
                    let end = best_end(&all, to);
                    if end.cost.is_finite() && all.used_water[end.state] != 0 {
                        land_seen.insert(from);
                        land_needed.push(from);
                    }
                }
            }
            self.precompute_batch(&land_needed, true);
        }
        #[cfg(not(feature = "parallel"))]
        {
            let _ = (graph, pairs);
        }
    }
}

impl Drop for TransportPaths<'_> {
    fn drop(&mut self) {
        let adj = std::mem::take(&mut self.adj);
        crate::memo::keep_transport_paths(adj, std::mem::take(&mut self.cache));
    }
}

/// The search a pair of class `cls` is routed by, and its arrival at `to`.
pub fn route_for(paths: &mut TransportPaths<'_>, cls: TrafficClass, from: usize, to: usize) -> (Rc<ShortestPaths>, BestEnd) {
    let sp = paths.from(from, false);
    let end = best_end(&sp, to);
    if cls != TrafficClass::Market || !end.cost.is_finite() || sp.used_water[end.state] == 0 {
        return (sp, end);
    }
    let land = paths.from(from, true);
    let by_land = best_end(&land, to);
    if by_land.cost.is_finite() {
        (land, by_land)
    } else {
        (sp, end)
    }
}

/// Per-tonne cost between settlements, indexed by position in `settlement_ids`.
pub struct CostMatrices {
    pub goods: Vec<Vec<f64>>,
    pub market: Vec<Vec<f64>>,
}

pub fn settlement_cost_matrices(
    graph: &TransportGraph,
    settlement_ids: &[u32],
    paths: &mut TransportPaths<'_>,
) -> CostMatrices {
    let nodes: Vec<Option<usize>> = settlement_ids.iter().map(|id| graph.node_of_settlement.get(id).copied()).collect();
    let active_nodes: Vec<usize> = nodes.iter().copied().flatten().collect();
    paths.precompute_batch(&active_nodes, false);

    // Pre-identify every origin needing a land-only search and run those Dijkstras in parallel too.
    #[cfg(feature = "parallel")]
    {
        let mut land_needed: Vec<usize> = Vec::new();
        for (i, from) in nodes.iter().enumerate() {
            let Some(from) = *from else { continue };
            let all = paths.from(from, false);
            for (j, to) in nodes.iter().enumerate() {
                if i == j {
                    continue;
                }
                let Some(to) = *to else { continue };
                let end = best_end(&all, to);
                if end.cost.is_finite() && all.used_water[end.state] != 0 {
                    land_needed.push(from);
                    break;
                }
            }
        }
        paths.precompute_batch(&land_needed, true);
    }

    let mut goods = Vec::with_capacity(nodes.len());
    let mut market = Vec::with_capacity(nodes.len());
    for (i, from) in nodes.iter().enumerate() {
        let mut g = vec![f64::INFINITY; settlement_ids.len()];
        let mut m = vec![f64::INFINITY; settlement_ids.len()];
        if let Some(from) = *from {
            let all = paths.from(from, false);
            let mut land: Option<Rc<ShortestPaths>> = None;
            for (j, to) in nodes.iter().enumerate() {
                let Some(to) = *to else { continue };
                if i == j {
                    g[j] = 0.0;
                    m[j] = 0.0;
                    continue;
                }
                let end = best_end(&all, to);
                g[j] = end.cost;
                if !end.cost.is_finite() || all.used_water[end.state] == 0 {
                    m[j] = end.cost;
                    continue;
                }
                let l = land.get_or_insert_with(|| paths.from(from, true));
                let by_land = best_end(l, to).cost;
                m[j] = if by_land.is_finite() { by_land } else { end.cost };
            }
        }
        goods.push(g);
        market.push(m);
    }
    CostMatrices { goods, market }
}

/// Share of market-class tonnage that travels at per-tonne delivered cost `cost`.
pub fn market_distance_factor(cost: f64) -> f64 {
    if !(cost > 0.0) {
        return 1.0;
    }
    1.0 / (1.0 + (cost / MARKET_REFERENCE_COST).powf(MARKET_DECAY_EXPONENT))
}
