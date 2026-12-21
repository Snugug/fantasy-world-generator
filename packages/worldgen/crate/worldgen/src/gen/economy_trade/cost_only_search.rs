//! Lightweight cost-only shortest-path solver for `settlement_cost_matrices_only` and
//! land-only market cost rows, reusing per-thread scratch without allocating `prev_state` / `prev_edge`.

use super::compute_production_and_demand::{
    build_adjacency, class_change_cost_table, Adjacency, TransportGraph, CLASSES, PORT_TRANSFER_COST, WATER_CLASS,
};
use super::settlement_cost_matrices::CostMatrices;
use crate::gen::min_heap::MinHeap;
use crate::indexed_heap::IndexedHeap;
use rayon::prelude::*;

pub(super) struct CostOnlyScratch {
    heap: IndexedHeap,
    lazy: MinHeap,
    dist: Vec<f64>,
    used_water: Vec<u8>,
}

impl CostOnlyScratch {
    pub(super) fn new(n: usize) -> Self {
        Self {
            heap: IndexedHeap::new(),
            lazy: MinHeap::new(),
            dist: vec![f64::INFINITY; n],
            used_water: vec![0u8; n],
        }
    }

    pub(super) fn run(
        &mut self,
        adj: &Adjacency,
        source: usize,
        land_only: bool,
        non_negative: bool,
        change: &[f64; CLASSES * CLASSES],
    ) {
        self.dist.fill(f64::INFINITY);
        self.used_water.fill(0);
        if non_negative {
            self.run_indexed(adj, source, land_only, change);
        } else {
            self.run_lazy(adj, source, land_only, change);
        }
    }

    fn run_indexed(&mut self, adj: &Adjacency, source: usize, land_only: bool, change: &[f64; CLASSES * CLASSES]) {
        self.heap.reset(self.dist.len());
        for c in 0..WATER_CLASS {
            self.dist[source * CLASSES + c] = 0.0;
            self.heap.push_or_decrease((source * CLASSES + c) as u32, 0.0);
        }
        while let Some((state, key)) = self.heap.pop() {
            let state = state as usize;
            let node = state / CLASSES;
            let cls = state - node * CLASSES;
            for i in adj.start[node]..adj.start[node + 1] {
                let edge_cls = adj.cls[i] as usize;
                if land_only && edge_cls == WATER_CLASS {
                    continue;
                }
                let next = adj.other[i] * CLASSES + edge_cls;
                let nd = key + adj.cost[i] + change[cls * CLASSES + edge_cls];
                if nd < self.dist[next] {
                    self.dist[next] = nd;
                    self.used_water[next] = if edge_cls == WATER_CLASS { 1 } else { self.used_water[state] };
                    self.heap.push_or_decrease(next as u32, nd);
                }
            }
        }
    }

    fn run_lazy(&mut self, adj: &Adjacency, source: usize, land_only: bool, change: &[f64; CLASSES * CLASSES]) {
        self.lazy.clear();
        for c in 0..WATER_CLASS {
            self.dist[source * CLASSES + c] = 0.0;
            self.lazy.push((source * CLASSES + c) as u32, 0.0);
        }
        while let Some((state, key)) = self.lazy.pop() {
            let state = state as usize;
            if key > self.dist[state] {
                continue;
            }
            let node = state / CLASSES;
            let cls = state - node * CLASSES;
            for i in adj.start[node]..adj.start[node + 1] {
                let edge_cls = adj.cls[i] as usize;
                if land_only && edge_cls == WATER_CLASS {
                    continue;
                }
                let next = adj.other[i] * CLASSES + edge_cls;
                let nd = key + adj.cost[i] + change[cls * CLASSES + edge_cls];
                if nd < self.dist[next] {
                    self.dist[next] = nd;
                    self.used_water[next] = if edge_cls == WATER_CLASS { 1 } else { self.used_water[state] };
                    self.lazy.push(next as u32, nd);
                }
            }
        }
    }

    #[inline]
    pub(super) fn best_end(&self, node: usize) -> (f64, bool) {
        let base = node * CLASSES;
        let mut state = base;
        let mut cost = self.dist[base];
        for c in 1..CLASSES {
            let v = self.dist[base + c] + if c == WATER_CLASS { PORT_TRANSFER_COST } else { 0.0 };
            if v < cost {
                cost = v;
                state = base + c;
            }
        }
        (cost, self.used_water[state] != 0)
    }
}

/// Computes `CostMatrices` (`goods` and `market`) directly with per-thread reusable scratch,
/// avoiding `ShortestPaths` path-tree allocations for callers that do not run `assign_traffic`.
pub fn settlement_cost_matrices_only(graph: &TransportGraph, settlement_ids: &[u32]) -> CostMatrices {
    let adj = build_adjacency(graph);
    let change = class_change_cost_table();
    let non_negative = adj.cost.iter().all(|&c| c >= 0.0) && change.iter().all(|&c| c >= 0.0);
    let nodes: Vec<Option<usize>> = settlement_ids.iter().map(|id| graph.node_of_settlement.get(id).copied()).collect();
    let n_states = graph.node_count * CLASSES;
    let m_len = settlement_ids.len();

    let rows: Vec<(Vec<f64>, Vec<f64>)> = (0..m_len)
        .into_par_iter()
        .map_init(
            || CostOnlyScratch::new(n_states),
            |sc, i| {
                let mut g = vec![f64::INFINITY; m_len];
                let mut m = vec![f64::INFINITY; m_len];
                let Some(from) = nodes[i] else { return (g, m) };
                sc.run(&adj, from, false, non_negative, &change);
                let mut needs_land = false;
                for (j, to) in nodes.iter().enumerate() {
                    let Some(to) = *to else { continue };
                    if i == j {
                        g[j] = 0.0;
                        m[j] = 0.0;
                        continue;
                    }
                    let (cost, used_water) = sc.best_end(to);
                    g[j] = cost;
                    if !cost.is_finite() || !used_water {
                        m[j] = cost;
                    } else {
                        needs_land = true;
                    }
                }
                if needs_land {
                    sc.run(&adj, from, true, non_negative, &change);
                    for (j, to) in nodes.iter().enumerate() {
                        if i == j || m[j].is_finite() || !g[j].is_finite() {
                            continue;
                        }
                        let Some(to) = *to else { continue };
                        let (by_land, _) = sc.best_end(to);
                        m[j] = if by_land.is_finite() { by_land } else { g[j] };
                    }
                }
                (g, m)
            },
        )
        .collect();

    let mut goods = Vec::with_capacity(m_len);
    let mut market = Vec::with_capacity(m_len);
    for (g, m) in rows {
        goods.push(g);
        market.push(m);
    }
    CostMatrices { goods, market }
}

/// Computes land-only market cost rows for origins `land_origins` (`(row_idx, node_idx)`) using
/// per-thread reusable scratch, avoiding caching unused land-only `ShortestPaths` trees.
pub(super) fn compute_land_only_market_rows(
    adj: &Adjacency,
    non_negative: bool,
    n_states: usize,
    nodes: &[Option<usize>],
    land_origins: &[(usize, usize)],
) -> Vec<(usize, Vec<f64>)> {
    if land_origins.is_empty() {
        return Vec::new();
    }
    let change = class_change_cost_table();
    let m_len = nodes.len();
    land_origins
        .par_iter()
        .map_init(
            || CostOnlyScratch::new(n_states),
            |sc, &(row_i, from)| {
                sc.run(adj, from, true, non_negative, &change);
                let mut row = vec![f64::INFINITY; m_len];
                for (j, to) in nodes.iter().enumerate() {
                    if row_i == j {
                        row[j] = 0.0;
                    } else if let Some(to) = *to {
                        row[j] = sc.best_end(to).0;
                    }
                }
                (row_i, row)
            },
        )
        .collect()
}
