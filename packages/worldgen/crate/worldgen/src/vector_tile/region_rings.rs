//! Joins the smoothed chains around each region into closed rings.

use super::region_graph::SmoothedChain;
use super::voronoi_topo::Pt;
use rustc_hash::FxHashMap;

struct DirectedHalfChain {
    start_vid: i32,
    end_vid: i32,
    pts: Vec<Pt>,
    dir_out: f64,
    dir_back: f64,
    used: bool,
}

/// Files a chain, as walked with `reg` on its left, under that region with its leaving and arriving directions.
fn push_half_chain(map: &mut FxHashMap<i32, Vec<DirectedHalfChain>>, reg: i32, s_vid: i32, e_vid: i32, pts: Vec<Pt>) {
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
}

/// The closed rings around every region: closed loops as they are, open chains joined end to end.
pub(super) fn stitch_region_rings(chains: &[SmoothedChain]) -> FxHashMap<i32, Vec<Vec<Pt>>> {
    let mut rings_by_reg: FxHashMap<i32, Vec<Vec<Pt>>> = FxHashMap::default();
    let mut hc_by_reg: FxHashMap<i32, Vec<DirectedHalfChain>> = FxHashMap::default();

    for ch in chains {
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
                push_half_chain(&mut hc_by_reg, ch.reg_left, ch.start_vid, ch.end_vid, ch.pts.clone());
            }
            if ch.reg_right > 0 {
                let mut rev = ch.pts.clone();
                rev.reverse();
                push_half_chain(&mut hc_by_reg, ch.reg_right, ch.end_vid, ch.start_vid, rev);
            }
        }
    }

    for (reg, mut hc_list) in hc_by_reg {
        stitch_half_chains(reg, &mut hc_list, &mut rings_by_reg);
    }
    rings_by_reg
}

/// Joins one region's half-chains into rings, at each vertex taking the sharpest clockwise turn.
fn stitch_half_chains(reg: i32, hc_list: &mut [DirectedHalfChain], rings_by_reg: &mut FxHashMap<i32, Vec<Vec<Pt>>>) {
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
            let Some(bi) = sharpest_clockwise_turn(hc_list, cands, dir_back) else { break };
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

/// Of the unused half-chains leaving a vertex, the one turning most sharply clockwise from the arriving direction.
fn sharpest_clockwise_turn(hc_list: &[DirectedHalfChain], cands: &[usize], dir_back: f64) -> Option<usize> {
    let two_pi = std::f64::consts::TAU;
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
    best_idx
}
