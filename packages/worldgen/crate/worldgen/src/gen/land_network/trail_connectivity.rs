//! Connectivity helpers (`CellUnion`, `UrquhartDistances`) split out of `build_trail_web.rs`.

use crate::core::Settlement;
use crate::gen::min_heap::MinHeap;
use crate::gen::road_graph::SettlementEdge;
use rustc_hash::FxHashMap;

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
