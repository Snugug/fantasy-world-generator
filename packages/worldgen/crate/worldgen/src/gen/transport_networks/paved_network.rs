//! Paved-road connectivity, component tracking, and corridor detour queries for `pave_for_rail`.

use crate::core::{LandRouteSurface, Route, RouteMedium, WorldState};
use crate::gen::min_heap::MinHeap;
use rustc_hash::{FxHashMap, FxHashSet};

/// The settlement pair a route joins, lower id first.
pub(super) fn pair_of(r: &Route) -> (i32, i32) {
    (r.from_settlement_id.min(r.to_settlement_id), r.from_settlement_id.max(r.to_settlement_id))
}

/// Tracks paved settlement connectivity, connected components, settlement-level paved graph,
/// and per-pair paved cell paths with zero-allocation scratch buffers.
pub(super) struct PavedNetwork {
    index_of: FxHashMap<i32, usize>,
    settlement_cell: Vec<u32>,
    paved_flag: Vec<bool>,
    parent: Vec<usize>,
    settle_adj: Vec<Vec<(usize, f64)>>,
    direct_pairs: FxHashSet<(i32, i32)>,
    /// Cell-level adjacency ONLY for settlement pairs that have a partial (non-full-span) paved route.
    partial_adj_by_pair: FxHashMap<(i32, i32), FxHashMap<u32, Vec<u32>>>,
    // Reusable scratch for zero-allocation queries:
    dijk_dist: Vec<f64>,
    dijk_stamp: Vec<u32>,
    dijk_tick: u32,
    dijk_heap: MinHeap,
    bfs_seen: FxHashSet<u32>,
    bfs_queue: Vec<u32>,
}

impl PavedNetwork {
    pub(super) fn new(state: &WorldState, routes: &[Route], route_km: impl Fn(&Route) -> f64) -> Self {
        let n = state.settlements.len();
        let mut index_of = FxHashMap::with_capacity_and_hasher(n, Default::default());
        let mut settlement_cell = Vec::with_capacity(n);
        for (i, s) in state.settlements.iter().enumerate() {
            index_of.insert(s.id as i32, i);
            settlement_cell.push(s.cell_id);
        }
        let mut net = Self {
            index_of,
            settlement_cell,
            paved_flag: vec![false; n],
            parent: (0..n).collect(),
            settle_adj: vec![Vec::new(); n],
            direct_pairs: FxHashSet::default(),
            partial_adj_by_pair: FxHashMap::default(),
            dijk_dist: vec![0.0; n],
            dijk_stamp: vec![0; n],
            dijk_tick: 0,
            dijk_heap: MinHeap::new(),
            bfs_seen: FxHashSet::default(),
            bfs_queue: Vec::new(),
        };
        for r in routes {
            if r.medium == RouteMedium::Land
                && r.to_rural_site_id.is_none()
                && r.surface == Some(LandRouteSurface::PavedRoad)
                && r.cell_path.len() >= 2
            {
                let km = route_km(r);
                net.record_paved(r, km);
            }
        }
        net
    }

    #[inline]
    pub(super) fn is_paved_settlement(&self, sid: i32) -> bool {
        self.index_of.get(&sid).is_some_and(|&i| self.paved_flag[i])
    }

    fn find(&mut self, mut x: usize) -> usize {
        let mut root = x;
        while self.parent[root] != root {
            root = self.parent[root];
        }
        while self.parent[x] != root {
            let next = self.parent[x];
            self.parent[x] = root;
            x = next;
        }
        root
    }

    pub(super) fn same_component(&mut self, a: i32, b: i32) -> bool {
        let (Some(&ia), Some(&ib)) = (self.index_of.get(&a), self.index_of.get(&b)) else { return false };
        self.paved_flag[ia] && self.paved_flag[ib] && self.find(ia) == self.find(ib)
    }

    fn cells_connected(&mut self, pair: (i32, i32), a: u32, b: u32) -> bool {
        if a == b {
            return true;
        }
        let Some(adj) = self.partial_adj_by_pair.get(&pair) else { return false };
        if !adj.contains_key(&a) || !adj.contains_key(&b) {
            return false;
        }
        self.bfs_seen.clear();
        self.bfs_queue.clear();
        self.bfs_seen.insert(a);
        self.bfs_queue.push(a);
        let mut q = 0;
        while q < self.bfs_queue.len() {
            let c = self.bfs_queue[q];
            q += 1;
            if let Some(nbs) = adj.get(&c) {
                for &nb in nbs {
                    if nb == b {
                        return true;
                    }
                    if self.bfs_seen.insert(nb) {
                        self.bfs_queue.push(nb);
                    }
                }
            }
        }
        false
    }

    pub(super) fn record_paved(&mut self, r: &Route, km: f64) {
        if let (Some(&iu), Some(&iv)) = (self.index_of.get(&r.from_settlement_id), self.index_of.get(&r.to_settlement_id)) {
            self.paved_flag[iu] = true;
            self.paved_flag[iv] = true;
            let (ru, rv) = (self.find(iu), self.find(iv));
            if ru != rv {
                self.parent[ru.max(rv)] = ru.min(rv);
            }
            if iu != iv {
                self.settle_adj[iu].push((iv, km));
                self.settle_adj[iv].push((iu, km));
            }
        }
        let pair = pair_of(r);
        if self.spans_both_settlements(r) {
            self.direct_pairs.insert(pair);
            self.partial_adj_by_pair.remove(&pair);
            return;
        }
        let adj = self.partial_adj_by_pair.entry(pair).or_default();
        let p = &r.cell_path;
        for k in 0..p.len().saturating_sub(1) {
            adj.entry(p[k]).or_default().push(p[k + 1]);
            adj.entry(p[k + 1]).or_default().push(p[k]);
        }
        if let (Some(&ia), Some(&ib)) = (self.index_of.get(&pair.0), self.index_of.get(&pair.1)) {
            let (ca, cb) = (self.settlement_cell[ia], self.settlement_cell[ib]);
            if self.cells_connected(pair, ca, cb) {
                self.direct_pairs.insert(pair);
                self.partial_adj_by_pair.remove(&pair);
            }
        }
    }

    /// True when `a` and `b` are already connected by paved road of total length `<= max_km`.
    pub(super) fn has_short_paved_path(&mut self, a: i32, b: i32, max_km: f64) -> bool {
        if a == b {
            return true;
        }
        let (Some(&ia), Some(&ib)) = (self.index_of.get(&a), self.index_of.get(&b)) else { return false };
        if !self.paved_flag[ia] || !self.paved_flag[ib] || self.find(ia) != self.find(ib) {
            return false;
        }
        self.dijk_tick = self.dijk_tick.wrapping_add(1);
        if self.dijk_tick == 0 {
            self.dijk_stamp.fill(0);
            self.dijk_tick = 1;
        }
        let tick = self.dijk_tick;
        self.dijk_stamp[ia] = tick;
        self.dijk_dist[ia] = 0.0;
        self.dijk_heap.clear();
        self.dijk_heap.push(ia as u32, 0.0);
        while let Some((node, d)) = self.dijk_heap.pop() {
            let cur = node as usize;
            if d > self.dijk_dist[cur] || d > max_km {
                continue;
            }
            if cur == ib {
                return true;
            }
            for &(nb, w) in &self.settle_adj[cur] {
                let nd = d + w;
                if nd <= max_km && (self.dijk_stamp[nb] != tick || nd < self.dijk_dist[nb]) {
                    self.dijk_stamp[nb] = tick;
                    self.dijk_dist[nb] = nd;
                    self.dijk_heap.push(nb as u32, nd);
                }
            }
        }
        false
    }

    /// True when `r` would duplicate an already-paved road between the same settlement pair.
    pub(super) fn is_parallel_duplicate(&mut self, r: &Route) -> bool {
        let pair = pair_of(r);
        if self.direct_pairs.contains(&pair) {
            return true;
        }
        if !self.partial_adj_by_pair.contains_key(&pair) {
            return false;
        }
        self.cells_connected(pair, r.cell_path[0], r.cell_path[r.cell_path.len() - 1])
    }

    /// True when `r` continues a partially-paved link for the same settlement pair.
    pub(super) fn completes_partial_pair(&self, r: &Route) -> bool {
        let Some(adj) = self.partial_adj_by_pair.get(&pair_of(r)) else { return false };
        adj.contains_key(&r.cell_path[0]) || adj.contains_key(&r.cell_path[r.cell_path.len() - 1])
    }

    /// True when `r`'s cell path spans directly between its two endpoint settlement cells.
    pub(super) fn spans_both_settlements(&self, r: &Route) -> bool {
        let (Some(&iu), Some(&iv)) = (
            self.index_of.get(&r.from_settlement_id),
            self.index_of.get(&r.to_settlement_id),
        ) else {
            return false;
        };
        let (cu, cv) = (self.settlement_cell[iu], self.settlement_cell[iv]);
        let (first, last) = (r.cell_path[0], r.cell_path[r.cell_path.len() - 1]);
        (first == cu && last == cv) || (first == cv && last == cu)
    }
}
