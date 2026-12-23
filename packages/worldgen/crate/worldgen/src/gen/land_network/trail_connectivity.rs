//! Connectivity helpers (`CellUnion`, `UrquhartDistances`) split out of `build_trail_web.rs`.

use super::edge_surfaces::is_trail_forbidden_cell;
use crate::core::{MeshGraph, Settlement, WorldState};
use crate::gen::min_heap::MinHeap;
use crate::gen::road_graph::{is_dry_land_cell, SettlementEdge};
use rustc_hash::FxHashMap;

/// Connected components of dry cells that are neither ice nor summits, for skipping impossible phase-1 trail floods.
pub(super) fn compute_non_forbidden_components(state: &WorldState) -> Vec<i32> {
    let mesh = &state.mesh;
    let n = mesh.cell_count as usize;
    let mut comp = vec![-1i32; n];
    let mut next_id = 0i32;
    let mut q = Vec::new();
    for c in 0..n {
        if comp[c] != -1 || !is_dry_land_cell(state, c) || is_trail_forbidden_cell(state, c) {
            continue;
        }
        let id = next_id;
        next_id += 1;
        comp[c] = id;
        q.clear();
        q.push(c);
        let mut qi = 0;
        while qi < q.len() {
            let cur = q[qi];
            qi += 1;
            let s = mesh.cell_neighbor_offsets[cur] as usize;
            let e = mesh.cell_neighbor_offsets[cur + 1] as usize;
            for k in s..e {
                let nb = mesh.cell_neighbor_ids[k] as usize;
                if comp[nb] == -1 && is_dry_land_cell(state, nb) && !is_trail_forbidden_cell(state, nb) {
                    comp[nb] = id;
                    q.push(nb);
                }
            }
        }
    }
    comp
}

/// True when `tc` or any of its direct mesh neighbours carries flood stamp `fg`.
#[inline]
pub(super) fn cell_or_neighbor_stamped(mesh: &MeshGraph, stamp: &[u32], tc: usize, fg: u32) -> bool {
    stamp[tc] == fg
        || (mesh.cell_neighbor_offsets[tc] as usize..mesh.cell_neighbor_offsets[tc + 1] as usize)
            .any(|k| stamp[mesh.cell_neighbor_ids[k] as usize] == fg)
}

/// Necessary condition for a phase-1 trail (no forbidden intermediate cells) between `a` and `b`.
pub(super) fn can_avoid_forbidden(mesh: &MeshGraph, comp: &[i32], a: usize, b: usize) -> bool {
    let (ca, cb) = (comp[a], comp[b]);
    if ca >= 0 && cb >= 0 {
        return ca == cb;
    }
    let sa = mesh.cell_neighbor_offsets[a] as usize;
    let ea = mesh.cell_neighbor_offsets[a + 1] as usize;
    let sb = mesh.cell_neighbor_offsets[b] as usize;
    let eb = mesh.cell_neighbor_offsets[b + 1] as usize;
    if (sa..ea).any(|k| mesh.cell_neighbor_ids[k] as usize == b) {
        return true;
    }
    if ca >= 0 {
        return (sb..eb).any(|k| comp[mesh.cell_neighbor_ids[k] as usize] == ca);
    }
    if cb >= 0 {
        return (sa..ea).any(|k| comp[mesh.cell_neighbor_ids[k] as usize] == cb);
    }
    (sa..ea).any(|ka| {
        let c1 = comp[mesh.cell_neighbor_ids[ka] as usize];
        c1 >= 0 && (sb..eb).any(|kb| comp[mesh.cell_neighbor_ids[kb] as usize] == c1)
    })
}

/// Union-find over mesh cells, tracking which cells the road network has joined.
#[derive(Clone, Debug)]
pub struct CellUnion {
    parent: Vec<i32>,
}

impl CellUnion {
    pub fn new(n: usize) -> Self {
        CellUnion { parent: (0..n as i32).collect() }
    }

    pub fn find(&mut self, c: usize) -> usize {
        let mut c = c;
        let mut r = c;
        while self.parent[r] as usize != r {
            r = self.parent[r] as usize;
        }
        while self.parent[c] as usize != r {
            let next = self.parent[c] as usize;
            self.parent[c] = r as i32;
            c = next;
        }
        r
    }

    pub fn union(&mut self, a: usize, b: usize) {
        let ra = self.find(a);
        let rb = self.find(b);
        if ra == rb {
            return;
        }
        if ra < rb {
            self.parent[rb] = ra as i32;
        } else {
            self.parent[ra] = rb as i32;
        }
    }
}

/// Shortest Urquhart-graph distance (haversine-weighted) between every pair that needs it.
pub(super) struct UrquhartDistances {
    index: FxHashMap<u32, usize>,
    adj: Vec<Vec<(usize, f64)>>,
    rows: FxHashMap<usize, Vec<f64>>,
}

impl UrquhartDistances {
    pub(super) fn new(nodes: &[&Settlement], urquhart: &[SettlementEdge]) -> Self {
        let mut index = FxHashMap::default();
        for (i, s) in nodes.iter().enumerate() {
            index.insert(s.id, i);
        }
        let mut adj: Vec<Vec<(usize, f64)>> = vec![Vec::new(); nodes.len()];
        for e in urquhart {
            let a = index[&e.a.id];
            let b = index[&e.b.id];
            adj[a].push((b, e.dist));
            adj[b].push((a, e.dist));
        }
        UrquhartDistances { index, adj, rows: FxHashMap::default() }
    }

    pub(super) fn dist(&mut self, from_id: u32, to_id: u32) -> f64 {
        let from = self.index[&from_id];
        let n = self.adj.len();
        let adj = &self.adj;
        let row = self.rows.entry(from).or_insert_with(|| {
            let mut row = vec![f64::INFINITY; n];
            row[from] = 0.0;
            let mut heap = MinHeap::new();
            heap.push(from as u32, 0.0);
            while heap.size() > 0 {
                let (id, key) = heap.pop().unwrap();
                let id = id as usize;
                if key > row[id] {
                    continue;
                }
                for &(to, dist) in &adj[id] {
                    let d = key + dist;
                    if d < row[to] {
                        row[to] = d;
                        heap.push(to as u32, d);
                    }
                }
            }
            row
        });
        row[self.index[&to_id]]
    }
}
