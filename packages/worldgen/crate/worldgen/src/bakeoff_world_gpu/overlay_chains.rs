//! Boundary-edge collection, canonical Chaikin chain smoothing, and region graph extraction
//! for lazy world polygon/border overlays. Mirrors `vector_tile::region_graph` & `region_chains`.

use super::overlay_rings::{group_rings_into_polygons, stitch_region_rings};
use super::overlay_voronoi::{
    chaikin_closed_loop, chaikin_open_keep_endpoints, vertex_pair_hash, OverlayVoronoi, Pt,
};
use crate::core::WorldState;
use rustc_hash::{FxHashMap, FxHashSet};

#[derive(Clone, Copy)]
struct BoundaryEdge {
    u_min: i32,
    u_max: i32,
    c_left: i32,
    c_right: i32,
    reg_l: i32,
    reg_r: i32,
    min_reg: i32,
    max_reg: i32,
    is_smoothable: bool,
    is_land_border: bool,
}

pub(super) struct SmoothedChain {
    pub start_vid: i32,
    pub end_vid: i32,
    pub reg_left: i32,
    pub reg_right: i32,
    pub is_land_border: bool,
    pub is_closed_loop: bool,
    pub pts: Vec<Pt>,
}

pub(super) struct SmoothedRegionGraph {
    pub polygons_by_region: FxHashMap<i32, Vec<Vec<Vec<Pt>>>>,
    pub chains: Vec<SmoothedChain>,
}

pub(super) fn extract_smoothed_region_graph(
    state: &WorldState,
    topo: &OverlayVoronoi,
    region_of_cell: impl Fn(usize) -> i32,
    layer_seed: u32,
) -> SmoothedRegionGraph {
    let mut edges = Vec::new();
    let mut adj: FxHashMap<i32, Vec<usize>> = FxHashMap::default();
    collect_boundary_edges(state, topo, region_of_cell, &mut edges, &mut adj);
    let junctions = find_junctions(topo, &edges, &adj);
    let mut tracer = ChainTracer {
        state,
        topo,
        layer_seed,
        edges: &edges,
        adj: &adj,
        junctions: &junctions,
        visited: vec![0u8; edges.len()],
        chains: Vec::new(),
    };
    tracer.trace_from_junctions();
    tracer.trace_closed_loops();
    let rings_by_reg = stitch_region_rings(&tracer.chains);
    let mut polygons_by_region = FxHashMap::default();
    for (reg, rings) in rings_by_reg {
        let grouped = group_rings_into_polygons(&rings);
        if !grouped.is_empty() {
            polygons_by_region.insert(reg, grouped);
        }
    }
    SmoothedRegionGraph { polygons_by_region, chains: tracer.chains }
}

fn collect_boundary_edges(
    state: &WorldState,
    topo: &OverlayVoronoi,
    region_of_cell: impl Fn(usize) -> i32,
    edges: &mut Vec<BoundaryEdge>,
    adj: &mut FxHashMap<i32, Vec<usize>>,
) {
    let cells = &state.cells;
    for i in 0..topo.edge_u.len() {
        let (cl, cr) = (topo.edge_left[i], topo.edge_right[i]);
        let reg_l = if cl >= 0 { region_of_cell(cl as usize) } else { 0 };
        let reg_r = if cr >= 0 { region_of_cell(cr as usize) } else { 0 };
        if reg_l == reg_r {
            continue;
        }
        let dry_l = cl >= 0 && cells.elevation_meters[cl as usize] >= 0.0 && cells.waterbody_id[cl as usize] == -1;
        let dry_r = cr >= 0 && cells.elevation_meters[cr as usize] >= 0.0 && cells.waterbody_id[cr as usize] == -1;
        let is_smoothable = dry_l && dry_r;
        let (u_min, u_max) = (topo.edge_u[i], topo.edge_v[i]);
        let e_idx = edges.len();
        edges.push(BoundaryEdge {
            u_min,
            u_max,
            c_left: cl,
            c_right: cr,
            reg_l,
            reg_r,
            min_reg: reg_l.min(reg_r),
            max_reg: reg_l.max(reg_r),
            is_smoothable,
            is_land_border: is_smoothable,
        });
        adj.entry(u_min).or_default().push(e_idx);
        adj.entry(u_max).or_default().push(e_idx);
    }
}

fn find_junctions(
    topo: &OverlayVoronoi,
    edges: &[BoundaryEdge],
    adj: &FxHashMap<i32, Vec<usize>>,
) -> FxHashSet<i32> {
    let mut junctions = FxHashSet::default();
    for (&vid, inc) in adj {
        if inc.len() != 2 {
            junctions.insert(vid);
            continue;
        }
        let (e0, e1) = (edges[inc[0]], edges[inc[1]]);
        if e0.min_reg != e1.min_reg
            || e0.max_reg != e1.max_reg
            || e0.is_smoothable != e1.is_smoothable
            || e0.is_land_border != e1.is_land_border
            || (e0.is_smoothable && topo.on_map_bound[vid as usize] == 1)
        {
            junctions.insert(vid);
        }
    }
    junctions
}

struct ChainTracer<'a> {
    state: &'a WorldState,
    topo: &'a OverlayVoronoi,
    layer_seed: u32,
    edges: &'a [BoundaryEdge],
    adj: &'a FxHashMap<i32, Vec<usize>>,
    junctions: &'a FxHashSet<i32>,
    visited: Vec<u8>,
    chains: Vec<SmoothedChain>,
}

impl ChainTracer<'_> {
    fn trace_from_junctions(&mut self) {
        let mut sorted_j: Vec<i32> = self.junctions.iter().copied().collect();
        sorted_j.sort_unstable();
        for start_v in sorted_j {
            let Some(inc) = self.adj.get(&start_v) else { continue };
            for &first_e in inc {
                if self.visited[first_e] != 0 {
                    continue;
                }
                self.visited[first_e] = 1;
                let e_first = self.edges[first_e];
                let mut cur_v = if e_first.u_min == start_v { e_first.u_max } else { e_first.u_min };
                let (mut c_vids, mut c_edges) = (vec![start_v, cur_v], vec![e_first]);
                while !self.junctions.contains(&cur_v) {
                    let cur_inc = &self.adj[&cur_v];
                    let next_e = if self.visited[cur_inc[0]] != 0 { cur_inc.get(1).copied() } else { Some(cur_inc[0]) };
                    let Some(ne) = next_e else { break };
                    if self.visited[ne] != 0 {
                        break;
                    }
                    self.visited[ne] = 1;
                    let e_next = self.edges[ne];
                    cur_v = if e_next.u_min == cur_v { e_next.u_max } else { e_next.u_min };
                    c_vids.push(cur_v);
                    c_edges.push(e_next);
                }
                self.record_chain(&c_vids, &c_edges, false);
            }
        }
    }

    fn trace_closed_loops(&mut self) {
        for e_idx in 0..self.edges.len() {
            if self.visited[e_idx] != 0 {
                continue;
            }
            self.visited[e_idx] = 1;
            let e_first = self.edges[e_idx];
            let (start_v, mut cur_v) = (e_first.u_min, e_first.u_max);
            let (mut c_vids, mut c_edges) = (vec![start_v, cur_v], vec![e_first]);
            while cur_v != start_v {
                let Some(cur_inc) = self.adj.get(&cur_v) else { break };
                let Some(&ne) = cur_inc.iter().find(|&&cand| self.visited[cand] == 0) else { break };
                self.visited[ne] = 1;
                let e_next = self.edges[ne];
                cur_v = if e_next.u_min == cur_v { e_next.u_max } else { e_next.u_min };
                c_vids.push(cur_v);
                c_edges.push(e_next);
            }
            if cur_v == start_v && c_vids.len() >= 4 {
                self.record_chain(&c_vids, &c_edges, true);
            }
        }
    }

    fn record_chain(&mut self, raw_vids: &[i32], raw_edges: &[BoundaryEdge], is_closed: bool) {
        let e0 = raw_edges[0];
        let fwd = raw_vids[0] == e0.u_min && raw_vids[1] == e0.u_max;
        let (reg_left, reg_right) = if fwd { (e0.reg_l, e0.reg_r) } else { (e0.reg_r, e0.reg_l) };
        let pts = if !e0.is_smoothable {
            raw_vids.iter().map(|&v| [self.topo.disp_lon[v as usize], self.topo.disp_lat[v as usize]]).collect()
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

    fn smooth_closed_loop(&self, raw_vids: &[i32], raw_edges: &[BoundaryEdge]) -> Vec<Pt> {
        let open_len = raw_vids.len() - 1;
        let min_pos = (0..open_len).min_by_key(|&i| raw_vids[i]).unwrap_or(0);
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
        let mut sm = smooth_interior(self.state, self.topo, &c_vids, &c_edges, true, self.layer_seed);
        if need_rev {
            sm.reverse();
        }
        sm
    }

    fn smooth_open_chain(&self, raw_vids: &[i32], raw_edges: &[BoundaryEdge]) -> Vec<Pt> {
        let (v0, end_vid) = (raw_vids[0], *raw_vids.last().unwrap());
        let need_rev =
            v0 > end_vid || (v0 == end_vid && raw_vids.len() >= 3 && raw_vids[1] > raw_vids[raw_vids.len() - 2]);
        let mut sm = if need_rev {
            let cv: Vec<i32> = raw_vids.iter().rev().copied().collect();
            let ce: Vec<BoundaryEdge> = raw_edges.iter().rev().copied().collect();
            smooth_interior(self.state, self.topo, &cv, &ce, false, self.layer_seed)
        } else {
            smooth_interior(self.state, self.topo, raw_vids, raw_edges, false, self.layer_seed)
        };
        if need_rev {
            sm.reverse();
        }
        sm
    }
}

fn smooth_interior(
    state: &WorldState,
    topo: &OverlayVoronoi,
    vids: &[i32],
    edges: &[BoundaryEdge],
    is_closed: bool,
    seed: u32,
) -> Vec<Pt> {
    let (b, mesh) = (&state.meta.bounds, &state.mesh);
    let segs = vids.len().saturating_sub(1);
    if segs == 0 {
        return Vec::new();
    }
    let mut ctrl = Vec::with_capacity(segs * 4 + 1);
    for k in 0..segs {
        let (va, vb, e) = (vids[k], vids[k + 1], edges[k]);
        let (ax, ay) = (topo.disp_lon[va as usize], topo.disp_lat[va as usize]);
        let (bx, by) = (topo.disp_lon[vb as usize], topo.disp_lat[vb as usize]);
        ctrl.push([ax, ay]);
        let edge_len = crate::math::len2(bx - ax, by - ay);
        let (mut mx, mut my) = ((ax + bx) * 0.5, (ay + by) * 0.5);
        let jit = vertex_pair_hash(va, vb, 0, seed);
        let tc = if jit >= 0.0 { e.c_left } else { e.c_right };
        if tc >= 0 && edge_len > 1e-9 {
            let (tx, ty) = (f64::from(mesh.cell_lon[tc as usize]) - mx, f64::from(mesh.cell_lat[tc as usize]) - my);
            let td = crate::math::len2(tx, ty);
            if td > 1e-9 {
                let mut amp = jit.abs() * 2.0;
                if !is_closed && segs >= 2 && (k == 0 || k + 1 == segs) {
                    amp *= 0.65;
                }
                let mv = (0.22 * edge_len).min(0.28 * td) * amp;
                mx = (mx + (tx / td) * mv).clamp(b.min_lon, b.max_lon);
                my = (my + (ty / td) * mv).clamp(b.min_lat, b.max_lat);
            }
        }
        let j1 = vertex_pair_hash(va, vb, 1, seed) * if !is_closed && k == 0 { 0.05 } else { 0.09 };
        let j2 = vertex_pair_hash(va, vb, 2, seed) * if !is_closed && k + 1 == segs { 0.05 } else { 0.09 };
        ctrl.push([((ax + mx) * 0.5 - (my - ay) * j1).clamp(b.min_lon, b.max_lon), ((ay + my) * 0.5 + (mx - ax) * j1).clamp(b.min_lat, b.max_lat)]);
        ctrl.push([mx, my]);
        ctrl.push([((mx + bx) * 0.5 - (by - my) * j2).clamp(b.min_lon, b.max_lon), ((my + by) * 0.5 + (bx - mx) * j2).clamp(b.min_lat, b.max_lat)]);
    }
    let last = vids[segs] as usize;
    ctrl.push([topo.disp_lon[last], topo.disp_lat[last]]);
    if is_closed { chaikin_closed_loop(&ctrl, 2) } else { chaikin_open_keep_endpoints(&ctrl, 2) }
}
