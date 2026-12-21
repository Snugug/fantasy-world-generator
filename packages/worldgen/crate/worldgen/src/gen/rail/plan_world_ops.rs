//! What the plan asks of its world: distances, directions, union-find, chains and half-edges.

use std::cell::Cell;

use super::plan_world::{pair_key_of, Chain, PlanWorld};
use crate::core::geo::haversine_meters;
use crate::core::Settlement;
use crate::gen::rail::dry_land::unit_vec;
use crate::gen::rail::graph::PlanarRailGraphState;
use crate::gen::rail::plan_legs::COS_OWN_CELL;
use crate::gen::rail::search_types::REFUSED;
use crate::math::dot;

impl<'a> PlanWorld<'a> {
    /// Straight metres between two settlements (kept by id while the ids are dense enough).
    pub fn dist(&self, a: &Settlement, b: &Settlement) -> f64 {
        let (i, j) = (a.id as usize, b.id as usize);
        let same = |k: usize, s: &Settlement| matches!(self.dist_of.get(k), Some(Some(x)) if std::ptr::eq(*x, s));
        if !same(i, a) || !same(j, b) {
            return haversine_meters(a.lon, a.lat, b.lon, b.lat, self.r);
        }
        let mut rows = self.dist_rows.borrow_mut();
        if rows.len() <= i {
            rows.resize(i + 1, None);
        }
        let row = rows[i].get_or_insert_with(|| vec![f64::NAN; self.id_span as usize]);
        if row[j].is_nan() {
            row[j] = haversine_meters(a.lon, a.lat, b.lon, b.lat, self.r);
        }
        row[j]
    }

    /// Metres between two cell centres (kept by half-edge between neighbours).
    pub fn cell_meters(&self, u: u32, v: u32) -> f64 {
        let mesh = &self.state.mesh;
        let (ui, vi) = (u as usize, v as usize);
        let meters = || haversine_meters(mesh.cell_lon[ui] as f64, mesh.cell_lat[ui] as f64, mesh.cell_lon[vi] as f64, mesh.cell_lat[vi] as f64, self.r);
        let Some(he) = self.half_edge_of(u, v) else { return meters() };
        let mut sm = self.step_meters.borrow_mut();
        let kept = &mut sm[he as usize];
        if kept.is_nan() {
            *kept = meters();
        }
        *kept
    }

    /// Metres along a path of cells.
    pub fn path_meters(&self, path: &[u32]) -> f64 {
        path.windows(2).fold(0.0, |m, w| m + self.cell_meters(w[0], w[1]))
    }

    /// The unit heading (Mercator) from cell `a` to cell `b`.
    #[inline]
    pub fn dir_of(&self, a: u32, b: u32) -> [f64; 2] {
        let (nx, ny) = (&self.nodes.nx, &self.nodes.ny);
        unit_vec(nx[b as usize] - nx[a as usize], ny[b as usize] - ny[a as usize])
    }

    /// How well new track from `station` to `nb` runs on through the station on `g` (the best
    /// through-running cosine with a track on the other side), 1 at a station with no track, or REFUSED.
    pub fn admit(&self, g: &PlanarRailGraphState<'_>, station: u32, nb: u32) -> f64 {
        let Some(existing) = g.node_neighbors.get(&station).filter(|e| !e.is_empty()) else { return 1.0 };
        if existing.contains(&nb) {
            return REFUSED;
        }
        let d = self.dir_of(station, nb);
        if g.head_on.contains(&station) {
            let own_cell = existing.len() < 2 && !existing.iter().any(|&t| dot(d, self.dir_of(station, t)) > *COS_OWN_CELL);
            return if own_cell { 1.0 } else { REFUSED };
        }
        let side = g.side_of(station, nb);
        let mut best = REFUSED;
        for &t in existing {
            let cos = dot(d, self.dir_of(station, t));
            if cos > *COS_OWN_CELL {
                return REFUSED;
            }
            if side != 0 && g.side_of(station, t) == side {
                continue;
            }
            if -cos >= self.rail_graph.start_cos && -cos > best {
                best = -cos;
            }
        }
        best
    }

    /// The root of `x` in the union-find (with path compression).
    pub fn find(&mut self, x: u32) -> u32 {
        let mut root = x;
        while let Some(&p) = self.parent.get(&root).filter(|&&p| p != root) {
            root = p;
        }
        let mut cur = x;
        while cur != root {
            let next = self.parent.get(&cur).copied().unwrap_or(cur);
            self.parent.insert(cur, root);
            cur = next;
        }
        root
    }

    /// Joins the sets of `a` and `b` (the lower root is kept).
    pub fn union(&mut self, a: u32, b: u32) {
        let (ra, rb) = (self.find(a), self.find(b));
        if ra == rb {
            return;
        }
        let (keep, drop) = if ra < rb { (ra, rb) } else { (rb, ra) };
        self.parent.insert(drop, keep);
        if self.seed_root.remove(&drop) {
            self.seed_root.insert(keep);
        }
    }

    /// The pieces of `path` between consecutive settlement cells, as inclusive index ranges.
    pub fn split_ranges_at_stations(&self, path: &[u32]) -> Vec<(usize, usize)> {
        let mut ranges = Vec::new();
        let mut prev: Option<usize> = None;
        for (i, &c) in path.iter().enumerate() {
            if self.settlement_cells.contains(&c) {
                if let Some(lo) = prev {
                    ranges.push((lo, i));
                }
                prev = Some(i);
            }
        }
        ranges
    }

    /// The pieces of `path` between consecutive settlement cells (inclusive).
    pub fn split_at_stations(&self, path: &[u32]) -> Vec<Vec<u32>> {
        self.split_ranges_at_stations(path).into_iter().map(|(lo, hi)| path[lo..=hi].to_vec()).collect()
    }

    /// Notes the stations of `path` and the chains between them, and joins them.
    pub fn register_path(&mut self, path: &[u32]) {
        for &c in path {
            if let Some(s) = self.settlement_by_cell.get(&c).copied() {
                self.stations.insert(s.id);
                self.rail_graph.mark_station(c);
            }
        }
        for (lo, hi) in self.split_ranges_at_stations(path) {
            let (a, b) = (self.settlement_by_cell[&path[lo]].id, self.settlement_by_cell[&path[hi]].id);
            if a == b {
                continue;
            }
            let key = pair_key_of(a, b);
            if !self.chain_by_pair.contains_key(&key) {
                let seg = &path[lo..=hi];
                let chain: Vec<u32> = if a < b { seg.to_vec() } else { seg.iter().rev().copied().collect() };
                self.chain_by_pair.insert(key, self.chain_list.len());
                self.chain_list.push(Chain { lo: key.0, hi: key.1, chain, meters: Cell::new(None), bbox: Cell::new(None) });
                self.joined_of.entry(a).or_default().push(b);
                self.joined_of.entry(b).or_default().push(a);
            }
            self.union(a, b);
        }
    }

    /// Lays `path` on the graph and registers it.
    pub fn commit(&mut self, path: &[u32]) {
        self.rail_graph.add_path(path);
        self.register_path(path);
        for &c in path {
            if self.settlement_cells.contains(&c) {
                self.rail_graph.settle_axis(c);
            }
        }
    }

    /// The chain of track between stations `a` and `b`.
    #[inline]
    pub fn chain_of(&self, a: u32, b: u32) -> Option<&Vec<u32>> {
        self.chain_by_pair.get(&pair_key_of(a, b)).map(|&i| &self.chain_list[i].chain)
    }

    /// Stations joined to `id` by one stretch of track.
    pub fn joined_stations(&self, id: u32) -> Vec<u32> {
        self.joined_of.get(&id).cloned().unwrap_or_default()
    }

    /// Forgets every chain (planBuilt lays them again).
    pub fn clear_chains(&mut self) {
        self.chain_by_pair.clear();
        self.chain_list.clear();
        self.chain_clears += 1;
        self.joined_of.clear();
    }

    /// The half-edge from `u` to its neighbour `v`.
    #[inline]
    pub fn half_edge_of(&self, u: u32, v: u32) -> Option<u32> {
        let mesh = &self.state.mesh;
        (mesh.cell_neighbor_offsets[u as usize]..mesh.cell_neighbor_offsets[u as usize + 1]).find(|&he| mesh.cell_neighbor_ids[he as usize] == v)
    }

    /// Whether `u` and `v` are neighbouring cells.
    #[inline]
    pub fn is_neighbour(&self, u: u32, v: u32) -> bool {
        self.half_edge_of(u, v).is_some()
    }

    /// Marks 1 every cell within `width` cells of `path`.
    pub fn corridor_around(&self, path: &[u32], width: f64) -> Vec<u8> {
        let mesh = &self.state.mesh;
        let mut mask = vec![0u8; mesh.cell_count as usize];
        let mut frontier: Vec<u32> = Vec::new();
        for &c in path {
            if mask[c as usize] == 0 {
                mask[c as usize] = 1;
                frontier.push(c);
            }
        }
        let mut ring = 0.0;
        while ring < width {
            let mut next: Vec<u32> = Vec::new();
            for &c in &frontier {
                for k in mesh.cell_neighbor_offsets[c as usize]..mesh.cell_neighbor_offsets[c as usize + 1] {
                    let nb = mesh.cell_neighbor_ids[k as usize];
                    if mask[nb as usize] == 0 {
                        mask[nb as usize] = 1;
                        next.push(nb);
                    }
                }
            }
            frontier = next;
            ring += 1.0;
        }
        mask
    }
}
