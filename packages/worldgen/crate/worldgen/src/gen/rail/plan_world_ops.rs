//! Query, union-find, chain, and half-edge methods on `PlanWorld`.

use std::cell::Cell;

use super::plan_world::{pair_key_of, Chain, PlanWorld};
use crate::core::Settlement;
use crate::gen::det_geo::haversine_meters;

impl<'a> PlanWorld<'a> {
    /// `dist(a, b)`: straight metres between two settlements (kept by id, see the TS).
    pub fn dist(&self, a: &Settlement, b: &Settlement) -> f64 {
        let i = a.id as usize;
        let j = b.id as usize;
        let same = |k: usize, s: &Settlement| matches!(self.dist_of.get(k), Some(Some(x)) if std::ptr::eq(*x, s));
        if !same(i, a) || !same(j, b) {
            return haversine_meters(a.lon, a.lat, b.lon, b.lat, self.r);
        }
        let mut rows = self.dist_rows.borrow_mut();
        if rows.len() <= i {
            rows.resize(i + 1, None);
        }
        let row = rows[i].get_or_insert_with(|| vec![f64::NAN; self.id_span as usize]);
        let mut m = row[j];
        if m.is_nan() {
            m = haversine_meters(a.lon, a.lat, b.lon, b.lat, self.r);
            row[j] = m;
        }
        m
    }

    /// `find(x)` (union-find with path compression).
    pub fn find(&mut self, x: u32) -> u32 {
        let mut root = x;
        while self.parent.get(&root).copied().unwrap_or(root) != root {
            root = self.parent[&root];
        }
        let mut cur = x;
        while cur != root {
            let next = self.parent.get(&cur).copied().unwrap_or(cur);
            self.parent.insert(cur, root);
            cur = next;
        }
        root
    }

    /// `union(a, b)`.
    pub fn union(&mut self, a: u32, b: u32) {
        let ra = self.find(a);
        let rb = self.find(b);
        if ra == rb {
            return;
        }
        let (keep, drop) = if ra < rb { (ra, rb) } else { (rb, ra) };
        self.parent.insert(drop, keep);
        if self.seed_root.contains(&drop) {
            self.seed_root.remove(&drop);
            self.seed_root.insert(keep);
        }
    }

    /// `splitAtStations(path)`: the pieces of `path` between consecutive settlement cells (inclusive).
    pub fn split_at_stations(&self, path: &[u32]) -> Vec<Vec<u32>> {
        let mut out = Vec::new();
        let mut start: i64 = -1;
        for i in 0..path.len() {
            if !self.settlement_cells.contains(&path[i]) {
                continue;
            }
            if start >= 0 && i as i64 > start {
                out.push(path[start as usize..=i].to_vec());
            }
            start = i as i64;
        }
        out
    }

    /// Same pieces as `split_at_stations`, as index ranges `(start, end)` inclusive (no copies).
    pub fn split_ranges_at_stations(&self, path: &[u32]) -> Vec<(usize, usize)> {
        let mut out = Vec::new();
        let mut start: i64 = -1;
        for i in 0..path.len() {
            if !self.settlement_cells.contains(&path[i]) {
                continue;
            }
            if start >= 0 && i as i64 > start {
                out.push((start as usize, i));
            }
            start = i as i64;
        }
        out
    }

    /// `registerPath(path)`.
    pub fn register_path(&mut self, path: &[u32]) {
        for &c in path {
            if let Some(s) = self.settlement_by_cell.get(&c).copied() {
                self.stations.insert(s.id);
                self.rail_graph.mark_station(c);
            }
        }
        for (lo, hi) in self.split_ranges_at_stations(path) {
            let seg = &path[lo..=hi];
            let a = self.settlement_by_cell[&seg[0]];
            let b = self.settlement_by_cell[&seg[seg.len() - 1]];
            if a.id == b.id {
                continue;
            }
            let key = pair_key_of(a.id, b.id);
            if !self.chain_by_pair.contains_key(&key) {
                let chain: Vec<u32> = if a.id < b.id { seg.to_vec() } else { seg.iter().rev().copied().collect() };
                self.chain_by_pair.insert(key, self.chain_list.len());
                self.chain_list.push(Chain {
                    lo: a.id.min(b.id),
                    hi: a.id.max(b.id),
                    chain,
                    meters: Cell::new(f64::NAN),
                    bbox: Cell::new(None),
                });
                self.joined_of.entry(a.id).or_default().push(b.id);
                self.joined_of.entry(b.id).or_default().push(a.id);
            }
            self.union(a.id, b.id);
        }
    }

    /// `chainByPair.get(pairKeyOf(a, b))`.
    #[inline]
    pub fn chain_of(&self, a: u32, b: u32) -> Option<&Vec<u32>> {
        self.chain_by_pair.get(&pair_key_of(a, b)).map(|&i| &self.chain_list[i].chain)
    }

    /// `chainByPair.clear(); chainList.length = 0; joinedOf.clear()` (planBuilt).
    pub fn clear_chains(&mut self) {
        self.chain_by_pair.clear();
        self.chain_list.clear();
        self.joined_of.clear();
    }

    /// `halfEdgeOf(u, v)`: the half-edge from `u` to its neighbour `v`, or -1.
    #[inline]
    pub fn half_edge_of(&self, u: u32, v: u32) -> i32 {
        let mesh = &self.state.mesh;
        let e = mesh.cell_neighbor_offsets[u as usize + 1];
        let mut he = mesh.cell_neighbor_offsets[u as usize];
        while he < e {
            if mesh.cell_neighbor_ids[he as usize] == v {
                return he as i32;
            }
            he += 1;
        }
        -1
    }

    /// `isNeighbour(u, v)`.
    #[inline]
    pub fn is_neighbour(&self, u: u32, v: u32) -> bool {
        self.half_edge_of(u, v) >= 0
    }

    /// `tunnelMetersOfHalfEdge(u, v)`.
    pub fn tunnel_meters_of_half_edge(&mut self, u: u32, v: u32) -> f64 {
        let he = self.half_edge_of(u, v);
        if he >= 0 && self.he_metrics.tunnel().is_some() && self.he_metrics.ensure(he as u32) > 0 && self.he_metrics.steep[he as usize] == 1 {
            self.he_metrics.tunnel().unwrap().meters[he as usize] as f64
        } else {
            0.0
        }
    }

    /// `tunnelCostOfStep(u, v)`.
    pub fn tunnel_cost_of_step(&mut self, u: u32, v: u32) -> f64 {
        let he = self.half_edge_of(u, v);
        if he >= 0 && self.he_metrics.tunnel().is_some() && self.he_metrics.ensure(he as u32) > 0 {
            self.he_metrics.tunnel().unwrap().cost_per_meter[he as usize] as f64
        } else {
            0.0
        }
    }

    /// `tunnelRules.now !== undefined`.
    #[inline]
    pub fn tunnels_on(&self) -> bool {
        self.he_metrics.tunnel().is_some()
    }

    /// `nodeNx[c]` etc.
    #[inline]
    pub fn node_nx(&self, c: u32) -> f64 {
        self.nodes.nx[c as usize]
    }
    #[inline]
    pub fn node_ny(&self, c: u32) -> f64 {
        self.nodes.ny[c as usize]
    }
}
