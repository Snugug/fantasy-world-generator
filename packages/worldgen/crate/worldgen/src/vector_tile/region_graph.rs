//! Smoothed Voronoi region graph extraction (biomes, polities, terrestrial borders) and polygon
//! outer/hole ring grouping, mirroring `extract-smoothed-region-graph.ts` & `group-rings-into-polygons.ts`.

use super::ring_group::{group_rings_into_polygons, smooth_canonical_interior_chain, BoundaryEdge};
use super::voronoi_topo::{Pt, VoronoiTopology};
use crate::core::WorldState;
use rustc_hash::{FxHashMap, FxHashSet};

pub struct SmoothedChain {
    pub start_vid: i32,
    pub end_vid: i32,
    pub reg_left: i32,
    pub reg_right: i32,
    pub is_land_border: bool,
    pub is_closed_loop: bool,
    pub pts: Vec<Pt>,
}

pub struct SmoothedRegionGraph {
    pub polygons_by_region: FxHashMap<i32, Vec<Vec<Vec<Pt>>>>,
    pub chains: Vec<SmoothedChain>,
}

struct DirectedHalfChain {
    start_vid: i32,
    end_vid: i32,
    pts: Vec<Pt>,
    dir_out: f64,
    dir_back: f64,
    used: bool,
}

/// Exact port of `extractSmoothedRegionGraph(state, topo, regionOfCell, layerSeed)`.
pub fn extract_smoothed_region_graph(
    state: &WorldState,
    topo: &VoronoiTopology,
    region_of_cell: impl Fn(usize) -> i32,
    layer_seed: u32,
) -> SmoothedRegionGraph {
    let cells = &state.cells;
    let mut edges: Vec<BoundaryEdge> = Vec::new();
    let mut adj: FxHashMap<i32, Vec<usize>> = FxHashMap::default();

    for i in 0..topo.edge_u.len() {
        let c_left = topo.edge_left[i];
        let c_right = topo.edge_right[i];
        let reg_l = if c_left >= 0 { region_of_cell(c_left as usize) } else { 0 };
        let reg_r = if c_right >= 0 { region_of_cell(c_right as usize) } else { 0 };
        if reg_l == reg_r {
            continue;
        }
        let u_min = topo.edge_u[i];
        let u_max = topo.edge_v[i];
        let dry_l = c_left >= 0
            && cells.elevation_meters[c_left as usize] >= 0.0
            && cells.waterbody_id[c_left as usize] == -1;
        let dry_r = c_right >= 0
            && cells.elevation_meters[c_right as usize] >= 0.0
            && cells.waterbody_id[c_right as usize] == -1;
        let is_smoothable = dry_l && dry_r;
        let e_idx = edges.len();
        edges.push(BoundaryEdge {
            u_min,
            u_max,
            c_left,
            c_right,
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

    let mut junctions: FxHashSet<i32> = FxHashSet::default();
    for (&vid, inc) in &adj {
        if inc.len() != 2 {
            junctions.insert(vid);
            continue;
        }
        let e0 = edges[inc[0]];
        let e1 = edges[inc[1]];
        if e0.min_reg != e1.min_reg
            || e0.max_reg != e1.max_reg
            || e0.is_smoothable != e1.is_smoothable
            || e0.is_land_border != e1.is_land_border
            || (e0.is_smoothable && topo.on_map_bound[vid as usize] == 1)
        {
            junctions.insert(vid);
        }
    }

    let mut visited = vec![0u8; edges.len()];
    let mut chains: Vec<SmoothedChain> = Vec::new();
    let record_chain = |chains: &mut Vec<SmoothedChain>, raw_vids: &[i32], raw_edges: &[BoundaryEdge], is_closed: bool| {
        let e0 = raw_edges[0];
        let (v0, v1) = (raw_vids[0], raw_vids[1]);
        let fwd = v0 == e0.u_min && v1 == e0.u_max;
        let (reg_left, reg_right) = if fwd { (e0.reg_l, e0.reg_r) } else { (e0.reg_r, e0.reg_l) };
        let pts = if !e0.is_smoothable {
            raw_vids.iter().map(|&v| [topo.disp_lon[v as usize], topo.disp_lat[v as usize]]).collect()
        } else if is_closed {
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
        } else {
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
        };
        chains.push(SmoothedChain {
            start_vid: raw_vids[0],
            end_vid: *raw_vids.last().unwrap(),
            reg_left,
            reg_right,
            is_land_border: e0.is_land_border,
            is_closed_loop: is_closed,
            pts,
        });
    };

    let mut sorted_j: Vec<i32> = junctions.iter().copied().collect();
    sorted_j.sort_unstable();
    for start_v in sorted_j {
        let Some(inc) = adj.get(&start_v) else { continue };
        for &first_e in inc {
            if visited[first_e] != 0 {
                continue;
            }
            visited[first_e] = 1;
            let e_first = edges[first_e];
            let mut cur_v = if e_first.u_min == start_v { e_first.u_max } else { e_first.u_min };
            let mut c_vids = vec![start_v, cur_v];
            let mut c_edges = vec![e_first];
            while !junctions.contains(&cur_v) {
                let cur_inc = &adj[&cur_v];
                let next_e = if visited[cur_inc[0]] != 0 { cur_inc.get(1).copied() } else { Some(cur_inc[0]) };
                let Some(ne) = next_e else { break };
                if visited[ne] != 0 {
                    break;
                }
                visited[ne] = 1;
                let e_next = edges[ne];
                cur_v = if e_next.u_min == cur_v { e_next.u_max } else { e_next.u_min };
                c_vids.push(cur_v);
                c_edges.push(e_next);
            }
            record_chain(&mut chains, &c_vids, &c_edges, false);
        }
    }
    for e_idx in 0..edges.len() {
        if visited[e_idx] != 0 {
            continue;
        }
        visited[e_idx] = 1;
        let e_first = edges[e_idx];
        let start_v = e_first.u_min;
        let mut cur_v = e_first.u_max;
        let mut c_vids = vec![start_v, cur_v];
        let mut c_edges = vec![e_first];
        while cur_v != start_v {
            let Some(cur_inc) = adj.get(&cur_v) else { break };
            let Some(&ne) = cur_inc.iter().find(|&&cand| visited[cand] == 0) else { break };
            visited[ne] = 1;
            let e_next = edges[ne];
            cur_v = if e_next.u_min == cur_v { e_next.u_max } else { e_next.u_min };
            c_vids.push(cur_v);
            c_edges.push(e_next);
        }
        if cur_v == start_v && c_vids.len() >= 4 {
            record_chain(&mut chains, &c_vids, &c_edges, true);
        }
    }

    let mut rings_by_reg: FxHashMap<i32, Vec<Vec<Pt>>> = FxHashMap::default();
    let mut hc_by_reg: FxHashMap<i32, Vec<DirectedHalfChain>> = FxHashMap::default();
    let push_hc = |map: &mut FxHashMap<i32, Vec<DirectedHalfChain>>, reg: i32, s_vid: i32, e_vid: i32, pts: Vec<Pt>| {
        if pts.len() < 2 {
            return;
        }
        let n = pts.len();
        let dir_out = (pts[1][1] - pts[0][1]).atan2(pts[1][0] - pts[0][0]);
        let dir_back = (pts[n - 2][1] - pts[n - 1][1]).atan2(pts[n - 2][0] - pts[n - 1][0]);
        map.entry(reg).or_default().push(DirectedHalfChain {
            start_vid: s_vid,
            end_vid: e_vid,
            pts,
            dir_out,
            dir_back,
            used: false,
        });
    };

    for ch in &chains {
        if ch.is_closed_loop {
            if ch.reg_left > 0 {
                rings_by_reg.entry(ch.reg_left).or_default().push(ch.pts.clone());
            }
            if ch.reg_right > 0 {
                let mut rev = ch.pts.clone();
                rev.reverse();
                rings_by_reg.entry(ch.reg_right).or_default().push(rev);
            }
        } else {
            if ch.reg_left > 0 {
                push_hc(&mut hc_by_reg, ch.reg_left, ch.start_vid, ch.end_vid, ch.pts.clone());
            }
            if ch.reg_right > 0 {
                let mut rev = ch.pts.clone();
                rev.reverse();
                push_hc(&mut hc_by_reg, ch.reg_right, ch.end_vid, ch.start_vid, rev);
            }
        }
    }

    let two_pi = std::f64::consts::TAU;
    for (reg, mut hc_list) in hc_by_reg {
        let mut out_by_v: FxHashMap<i32, Vec<usize>> = FxHashMap::default();
        for (i, hc) in hc_list.iter().enumerate() {
            out_by_v.entry(hc.start_vid).or_default().push(i);
        }
        let hc_len = hc_list.len();
        for start_i in 0..hc_len {
            if hc_list[start_i].used {
                continue;
            }
            hc_list[start_i].used = true;
            let start_vid = hc_list[start_i].start_vid;
            let mut ring_pts = hc_list[start_i].pts.clone();
            let mut cur_i = start_i;
            let mut guard = 0usize;
            while hc_list[cur_i].end_vid != start_vid && guard <= hc_len + 2 {
                guard += 1;
                let Some(cands) = out_by_v.get(&hc_list[cur_i].end_vid) else { break };
                let dir_back = hc_list[cur_i].dir_back;
                let mut best_idx = None;
                let mut best_turn = f64::INFINITY;
                for &ci in cands {
                    if hc_list[ci].used {
                        continue;
                    }
                    let mut cw = (dir_back - hc_list[ci].dir_out) % two_pi;
                    if cw <= 1e-9 {
                        cw += two_pi;
                    }
                    if cw < best_turn {
                        best_turn = cw;
                        best_idx = Some(ci);
                    }
                }
                let Some(bi) = best_idx else { break };
                hc_list[bi].used = true;
                ring_pts.extend_from_slice(&hc_list[bi].pts[1..]);
                cur_i = bi;
            }
            if hc_list[cur_i].end_vid == start_vid && ring_pts.len() >= 4 {
                let first = ring_pts[0];
                *ring_pts.last_mut().unwrap() = first;
                rings_by_reg.entry(reg).or_default().push(ring_pts);
            }
        }
    }

    let mut polygons_by_region: FxHashMap<i32, Vec<Vec<Vec<Pt>>>> = FxHashMap::default();
    for (reg, rings) in rings_by_reg {
        let grouped = group_rings_into_polygons(&rings);
        if !grouped.is_empty() {
            polygons_by_region.insert(reg, grouped);
        }
    }
    SmoothedRegionGraph { polygons_by_region, chains }
}
