//! Stitching smoothed chains into closed region rings and grouping outer+hole polygons
//! by even-odd containment depth for lazy world overlays.

use super::overlay_chains::SmoothedChain;
use super::overlay_voronoi::Pt;
use rustc_hash::FxHashMap;

struct DirectedHalfChain {
    start_vid: i32,
    end_vid: i32,
    pts: Vec<Pt>,
    dir_out: f64,
    dir_back: f64,
    used: bool,
}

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
        let (mut cur_i, mut guard) = (start_i, 0usize);
        while hc_list[cur_i].end_vid != start_vid && guard <= hc_len + 2 {
            guard += 1;
            let Some(cands) = out_by_v.get(&hc_list[cur_i].end_vid) else { break };
            let Some(bi) = sharpest_clockwise_turn(hc_list, cands, hc_list[cur_i].dir_back) else { break };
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

fn sharpest_clockwise_turn(hc_list: &[DirectedHalfChain], cands: &[usize], dir_back: f64) -> Option<usize> {
    let two_pi = std::f64::consts::TAU;
    let (mut best_idx, mut best_turn) = (None, f64::INFINITY);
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

fn signed_area(ring: &[Pt]) -> f64 {
    let (mut area, mut j) = (0.0, ring.len().saturating_sub(1));
    for (i, p) in ring.iter().enumerate() {
        area += ring[j][0] * p[1] - p[0] * ring[j][1];
        j = i;
    }
    area * 0.5
}

fn point_in_ring(px: f64, py: f64, ring: &[Pt]) -> bool {
    let (mut inside, mut j) = (false, ring.len().saturating_sub(1));
    for (i, &[xi, yi]) in ring.iter().enumerate() {
        let [xj, yj] = ring[j];
        if (yi > py) != (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi {
            inside = !inside;
        }
        j = i;
    }
    inside
}

fn normalize_ring(raw: &[Pt], want_ccw: bool) -> Vec<Pt> {
    let mut ring = raw.to_vec();
    if ring.len() >= 2 && (ring[0][0] != ring[ring.len() - 1][0] || ring[0][1] != ring[ring.len() - 1][1]) {
        ring.push(ring[0]);
    }
    if (signed_area(&ring) > 0.0) != want_ccw {
        ring.reverse();
    }
    ring
}

struct RingInfo<'a> {
    ring: &'a [Pt],
    min_x: f64,
    min_y: f64,
    max_x: f64,
    max_y: f64,
    abs_area: f64,
}

impl<'a> RingInfo<'a> {
    fn measure(ring: &'a [Pt]) -> Option<Self> {
        if ring.len() < 4 {
            return None;
        }
        let abs_area = signed_area(ring).abs();
        if abs_area < 1e-14 {
            return None;
        }
        let (mut min_x, mut min_y, mut max_x, mut max_y) =
            (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
        for &[x, y] in ring {
            min_x = min_x.min(x);
            min_y = min_y.min(y);
            max_x = max_x.max(x);
            max_y = max_y.max(y);
        }
        Some(Self { ring, min_x, min_y, max_x, max_y, abs_area })
    }

    fn contains(&self, inner: &Self) -> bool {
        if self.abs_area <= inner.abs_area
            || inner.min_x < self.min_x
            || inner.max_x > self.max_x
            || inner.min_y < self.min_y
            || inner.max_y > self.max_y
        {
            return false;
        }
        let open = (inner.ring.len() - 1).max(1);
        let votes = [0, open / 3, (2 * open) / 3]
            .into_iter()
            .filter(|&k| point_in_ring(inner.ring[k][0], inner.ring[k][1], self.ring))
            .count();
        votes >= 2
    }
}

pub(super) fn group_rings_into_polygons(rings: &[Vec<Pt>]) -> Vec<Vec<Vec<Pt>>> {
    let mut infos: Vec<RingInfo<'_>> = rings.iter().filter_map(|r| RingInfo::measure(r)).collect();
    if infos.is_empty() {
        return Vec::new();
    }
    if infos.len() == 1 {
        return vec![vec![normalize_ring(infos[0].ring, true)]];
    }
    infos.sort_by(|a, b| b.abs_area.total_cmp(&a.abs_area));
    let n = infos.len();
    let (mut depths, mut smallest_even) = (vec![0i32; n], vec![-1i32; n]);
    for i in 0..n {
        for j in 0..i {
            if infos[j].contains(&infos[i]) {
                depths[i] += 1;
                if (depths[j] & 1) == 0 {
                    smallest_even[i] = j as i32;
                }
            }
        }
    }
    let mut outer_idx = vec![usize::MAX; n];
    let mut polys = Vec::new();
    for i in 0..n {
        if (depths[i] & 1) == 0 {
            outer_idx[i] = polys.len();
            polys.push(vec![normalize_ring(infos[i].ring, true)]);
        } else if smallest_even[i] >= 0 {
            polys[outer_idx[smallest_even[i] as usize]].push(normalize_ring(infos[i].ring, false));
        } else {
            polys.push(vec![normalize_ring(infos[i].ring, true)]);
        }
    }
    polys
}
