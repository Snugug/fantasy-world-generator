//! Walks the boundary edges between regions into chains (junction to junction, or closed loops) and
//! smooths each one in a direction that does not depend on which way it was walked.

use super::region_graph::SmoothedChain;
use super::ring_group::{smooth_canonical_interior_chain, BoundaryEdge};
use super::voronoi_topo::{Pt, VoronoiTopology};
use crate::core::WorldState;
use rustc_hash::{FxHashMap, FxHashSet};

/// The boundary edges being walked, which of them are already in a chain, and the chains so far.
struct ChainTracer<'a> {
    state: &'a WorldState,
    topo: &'a VoronoiTopology,
    layer_seed: u32,
    edges: &'a [BoundaryEdge],
    adj: &'a FxHashMap<i32, Vec<usize>>,
    junctions: &'a FxHashSet<i32>,
    visited: Vec<u8>,
    chains: Vec<SmoothedChain>,
}

/// Every boundary edge gathered into smoothed chains: first the ones between junctions, then the closed loops.
pub(super) fn trace_region_chains(
    state: &WorldState,
    topo: &VoronoiTopology,
    layer_seed: u32,
    edges: &[BoundaryEdge],
    adj: &FxHashMap<i32, Vec<usize>>,
    junctions: &FxHashSet<i32>,
) -> Vec<SmoothedChain> {
    let mut tracer = ChainTracer {
        state,
        topo,
        layer_seed,
        edges,
        adj,
        junctions,
        visited: vec![0u8; edges.len()],
        chains: Vec::new(),
    };
    tracer.trace_from_junctions();
    tracer.trace_closed_loops();
    tracer.chains
}

impl ChainTracer<'_> {
    /// Walks out of every junction (in vertex order) along each unvisited edge to the next junction.
    fn trace_from_junctions(&mut self) {
        let (edges, adj, junctions) = (self.edges, self.adj, self.junctions);
        let mut sorted_j: Vec<i32> = junctions.iter().copied().collect();
        sorted_j.sort_unstable();
        for start_v in sorted_j {
            let Some(inc) = adj.get(&start_v) else { continue };
            for &first_e in inc {
                if self.visited[first_e] != 0 {
                    continue;
                }
                self.visited[first_e] = 1;
                let e_first = edges[first_e];
                let mut cur_v = if e_first.u_min == start_v { e_first.u_max } else { e_first.u_min };
                let mut c_vids = vec![start_v, cur_v];
                let mut c_edges = vec![e_first];
                while !junctions.contains(&cur_v) {
                    let cur_inc = &adj[&cur_v];
                    let next_e = if self.visited[cur_inc[0]] != 0 { cur_inc.get(1).copied() } else { Some(cur_inc[0]) };
                    let Some(ne) = next_e else { break };
                    if self.visited[ne] != 0 {
                        break;
                    }
                    self.visited[ne] = 1;
                    let e_next = edges[ne];
                    cur_v = if e_next.u_min == cur_v { e_next.u_max } else { e_next.u_min };
                    c_vids.push(cur_v);
                    c_edges.push(e_next);
                }
                self.record_chain(&c_vids, &c_edges, false);
            }
        }
    }

    /// Walks the edges no junction reached, which lie on loops without junctions.
    fn trace_closed_loops(&mut self) {
        let (edges, adj) = (self.edges, self.adj);
        for e_idx in 0..edges.len() {
            if self.visited[e_idx] != 0 {
                continue;
            }
            self.visited[e_idx] = 1;
            let e_first = edges[e_idx];
            let start_v = e_first.u_min;
            let mut cur_v = e_first.u_max;
            let mut c_vids = vec![start_v, cur_v];
            let mut c_edges = vec![e_first];
            while cur_v != start_v {
                let Some(cur_inc) = adj.get(&cur_v) else { break };
                let Some(&ne) = cur_inc.iter().find(|&&cand| self.visited[cand] == 0) else { break };
                self.visited[ne] = 1;
                let e_next = edges[ne];
                cur_v = if e_next.u_min == cur_v { e_next.u_max } else { e_next.u_min };
                c_vids.push(cur_v);
                c_edges.push(e_next);
            }
            if cur_v == start_v && c_vids.len() >= 4 {
                self.record_chain(&c_vids, &c_edges, true);
            }
        }
    }

    /// Smooths one walked chain and stores it with the regions on its left and right.
    fn record_chain(&mut self, raw_vids: &[i32], raw_edges: &[BoundaryEdge], is_closed: bool) {
        let topo = self.topo;
        let e0 = raw_edges[0];
        let (v0, v1) = (raw_vids[0], raw_vids[1]);
        let fwd = v0 == e0.u_min && v1 == e0.u_max;
        let (reg_left, reg_right) = if fwd { (e0.reg_l, e0.reg_r) } else { (e0.reg_r, e0.reg_l) };
        let pts = if !e0.is_smoothable {
            raw_vids.iter().map(|&v| [topo.disp_lon[v as usize], topo.disp_lat[v as usize]]).collect()
        } else if is_closed {
            self.smooth_closed_loop(raw_vids, raw_edges)
        } else {
            self.smooth_open_chain(raw_vids, raw_edges)
        };
        self.chains.push(SmoothedChain {
            start_vid: raw_vids[0],
            end_vid: *raw_vids.last().unwrap(),
            reg_left,
            reg_right,
            is_land_border: e0.is_land_border,
            is_closed_loop: is_closed,
            pts,
        });
    }

    /// Smooths a closed loop, started at its lowest vertex and turned towards that vertex's lower neighbour.
    fn smooth_closed_loop(&self, raw_vids: &[i32], raw_edges: &[BoundaryEdge]) -> Vec<Pt> {
        let (state, topo, layer_seed) = (self.state, self.topo, self.layer_seed);
        let open_len = raw_vids.len() - 1;
        let mut min_pos = 0usize;
        for i in 1..open_len {
            if raw_vids[i] < raw_vids[min_pos] {
                min_pos = i;
            }
        }
        let need_rev = raw_vids[(min_pos + 1) % open_len] > raw_vids[(min_pos + open_len - 1) % open_len];
        let mut c_vids = Vec::with_capacity(open_len + 1);
        let mut c_edges = Vec::with_capacity(open_len);
        for i in 0..open_len {
            if !need_rev {
                c_vids.push(raw_vids[(min_pos + i) % open_len]);
                c_edges.push(raw_edges[(min_pos + i) % open_len]);
            } else {
                let idx = (min_pos + open_len - i) % open_len;
                c_vids.push(raw_vids[idx]);
                c_edges.push(raw_edges[(idx + open_len - 1) % open_len]);
            }
        }
        c_vids.push(c_vids[0]);
        let mut sm = smooth_canonical_interior_chain(state, topo, &c_vids, &c_edges, true, layer_seed);
        if need_rev {
            sm.reverse();
        }
        sm
    }

    /// Smooths an open chain, walked from its lower end vertex.
    fn smooth_open_chain(&self, raw_vids: &[i32], raw_edges: &[BoundaryEdge]) -> Vec<Pt> {
        let (state, topo, layer_seed) = (self.state, self.topo, self.layer_seed);
        let v0 = raw_vids[0];
        let end_vid = *raw_vids.last().unwrap();
        let need_rev =
            v0 > end_vid || (v0 == end_vid && raw_vids.len() >= 3 && raw_vids[1] > raw_vids[raw_vids.len() - 2]);
        let mut sm = if need_rev {
            let cv: Vec<i32> = raw_vids.iter().rev().copied().collect();
            let ce: Vec<BoundaryEdge> = raw_edges.iter().rev().copied().collect();
            smooth_canonical_interior_chain(state, topo, &cv, &ce, false, layer_seed)
        } else {
            smooth_canonical_interior_chain(state, topo, raw_vids, raw_edges, false, layer_seed)
        };
        if need_rev {
            sm.reverse();
        }
        sm
    }
}
