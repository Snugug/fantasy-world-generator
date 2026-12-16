//! Local dry-grid A* fallback and string-pulled C1 Hermite fairing for complex coastal/estuary
//! railway approaches split out of `rail_approach_curve.rs`.

use super::rail_approach_curve::{eval_with_end_tangents, ApproachObstacles, CurveMetrics};
use super::rail_approach_helpers::resample_uniform;
use crate::gen::city::geom_helpers::Pt;
use std::cmp::Ordering;
use std::collections::BinaryHeap;

pub(crate) fn eval_hermite(p0: Pt, t0: Pt, p1: Pt, t1: Pt, k0: f64, k1: f64, step_m: f64) -> Vec<Pt> {
    let chord = crate::math::len2(p1[0] - p0[0], p1[1] - p0[1]).max(1.0);
    let m0 = [t0[0] * chord * k0, t0[1] * chord * k0];
    let m1 = [t1[0] * chord * k1, t1[1] * chord * k1];
    let steps = ((chord * 1.15 / step_m).ceil() as usize).clamp(6, 140);
    let mut out = Vec::with_capacity(steps + 1);
    for s in 0..=steps {
        let u = s as f64 / steps as f64;
        let u2 = u * u;
        let u3 = u2 * u;
        let h00 = 2.0 * u3 - 3.0 * u2 + 1.0;
        let h10 = u3 - 2.0 * u2 + u;
        let h01 = -2.0 * u3 + 3.0 * u2;
        let h11 = u3 - u2;
        out.push([
            h00 * p0[0] + h10 * m0[0] + h01 * p1[0] + h11 * m1[0],
            h00 * p0[1] + h10 * m0[1] + h01 * p1[1] + h11 * m1[1],
        ]);
    }
    out
}

pub(crate) fn signed_turn_rad(a: Pt, b: Pt, c: Pt) -> f64 {
    let v1x = b[0] - a[0];
    let v1y = b[1] - a[1];
    let v2x = c[0] - b[0];
    let v2y = c[1] - b[1];
    let l1 = crate::math::len2(v1x, v1y);
    let l2 = crate::math::len2(v2x, v2y);
    if l1 < 1e-6 || l2 < 1e-6 {
        return 0.0;
    }
    ((v1x * v2y - v1y * v2x) / (l1 * l2)).atan2(((v1x * v2x + v1y * v2y) / (l1 * l2)).clamp(-1.0, 1.0))
}

pub(crate) fn is_sharp_raw_neighborhood(pts: &[Pt], seg: usize) -> bool {
    let lo = seg.saturating_sub(1);
    let hi = (seg + 2).min(pts.len().saturating_sub(1));
    for k in lo..hi {
        if k > 0 && k + 1 < pts.len() && signed_turn_rad(pts[k - 1], pts[k], pts[k + 1]).abs().to_degrees() > 16.0 {
            return true;
        }
    }
    false
}

pub(crate) fn fair_curve_preserving_ends(pts: &mut [Pt], obs: &ApproachObstacles, margin_m: f64, iters: usize) {
    let n = pts.len();
    if n < 5 {
        return;
    }
    for _ in 0..iters {
        let prev = pts.to_vec();
        for i in 2..n - 2 {
            let cand = [
                0.25 * prev[i - 1][0] + 0.5 * prev[i][0] + 0.25 * prev[i + 1][0],
                0.25 * prev[i - 1][1] + 0.5 * prev[i][1] + 0.25 * prev[i + 1][1],
            ];
            let was_ok = !obs.point_blocked(prev[i][0], prev[i][1], margin_m);
            if !was_ok || (!obs.segment_blocked(pts[i - 1], cand, margin_m) && !obs.segment_blocked(cand, prev[i + 1], margin_m)) {
                pts[i] = cand;
            } else {
                // Tight corner (`R < ~140 m`) pinned against an inner obstacle: nudge outward into
                // open dry land so neighboring fairing passes widen the turning radius cleanly.
                let dx = cand[0] - prev[i][0];
                let dy = cand[1] - prev[i][1];
                if crate::math::len2(dx, dy) > 0.72 {
                    let out = [prev[i][0] - dx * 0.45, prev[i][1] - dy * 0.45];
                    if !obs.segment_blocked(pts[i - 1], out, margin_m) && !obs.segment_blocked(out, prev[i + 1], margin_m) {
                        pts[i] = out;
                    }
                }
            }
        }
    }
}

/// Uniformly resamples to `20 m` and runs staged dry-preserving elastic curvature fairing while
/// locking endpoint positions & tangents, keeping the lowest-cost snapshot across fairing stages.
pub(crate) fn polish_approach_curve(
    pts: Vec<Pt>,
    t0: Pt,
    t1: Pt,
    obs: &ApproachObstacles,
    margin: f64,
    iters: usize,
) -> (Vec<Pt>, CurveMetrics) {
    let orig_m = eval_with_end_tangents(&pts, t0, t1, obs, margin);
    if pts.len() < 2 {
        return (pts, orig_m);
    }
    let mut res = resample_uniform(&pts, 20.0);
    let n = res.len();
    if n < 6 {
        return (pts, orig_m);
    }
    let p0 = res[0];
    let p1 = res[n - 1];
    let d0 = crate::math::len2(res[1][0] - p0[0], res[1][1] - p0[1]);
    let d1 = crate::math::len2(p1[0] - res[n - 2][0], p1[1] - res[n - 2][1]);
    let a0 = [p0[0] + t0[0] * d0, p0[1] + t0[1] * d0];
    let a1 = [p1[0] - t1[0] * d1, p1[1] - t1[1] * d1];
    if !obs.segment_blocked(p0, a0, margin) && !obs.segment_blocked(a0, res[2], margin) {
        res[1] = a0;
    }
    if !obs.segment_blocked(res[n - 3], a1, margin) && !obs.segment_blocked(a1, p1, margin) {
        res[n - 2] = a1;
    }
    let mut best_pts = pts;
    let mut best_m = orig_m;
    let mut best_cost = orig_m.cost();
    let chunk = 8usize;
    let mut done = 0usize;
    while done < iters {
        let step = chunk.min(iters - done);
        fair_curve_preserving_ends(&mut res, obs, margin, step);
        done += step;
        let m = eval_with_end_tangents(&res, t0, t1, obs, margin);
        let c = m.cost();
        if c < best_cost {
            best_cost = c;
            best_m = m;
            best_pts = res.clone();
        }
    }
    (best_pts, best_m)
}

#[derive(Copy, Clone, PartialEq)]
struct GridNode {
    f: f64,
    g: f64,
    idx: usize,
}
impl Eq for GridNode {}
impl Ord for GridNode {
    fn cmp(&self, other: &Self) -> Ordering {
        other.f.partial_cmp(&self.f).unwrap_or(Ordering::Equal)
    }
}
impl PartialOrd for GridNode {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

pub(crate) fn dry_grid_fallback_curve(
    p0: Pt,
    t0: Pt,
    p1: Pt,
    t1: Pt,
    obs: &ApproachObstacles,
    margin_m: f64,
) -> Option<Vec<Pt>> {
    // Route A* to the longest dry pre-gate ahead of `p1` along `-t1` (90 / 60 / 35 m) so the
    // curve aligns with the station axis well before `lead_pt` instead of whipping at the last 20 m.
    let pre_gate_opt = [90.0_f64, 60.0, 35.0].into_iter().find_map(|d| {
        let g = [p1[0] - t1[0] * d, p1[1] - t1[1] * d];
        (!obs.segment_blocked(g, p1, margin_m * 0.5) && crate::math::len2(p0[0] - g[0], p0[1] - g[1]) > 160.0).then_some(g)
    });
    let use_pre_gate = pre_gate_opt.is_some();
    let pre_gate = pre_gate_opt.unwrap_or(p1);
    let target = pre_gate;

    let chord = crate::math::len2(target[0] - p0[0], target[1] - p0[1]).max(120.0);
    let pad = (chord * 0.45).clamp(320.0, 900.0);
    let min_x = p0[0].min(target[0]) - pad;
    let max_x = p0[0].max(target[0]) + pad;
    let min_y = p0[1].min(target[1]) - pad;
    let max_y = p0[1].max(target[1]) + pad;
    let span = (max_x - min_x).max(max_y - min_y).max(200.0);
    let cell = (span / 76.0).max(18.0);
    let nx = (((max_x - min_x) / cell).ceil() as usize).max(12);
    let ny = (((max_y - min_y) / cell).ceil() as usize).max(12);
    let to_xy = |gx: usize, gy: usize| -> Pt { [min_x + (gx as f64 + 0.5) * cell, min_y + (gy as f64 + 0.5) * cell] };
    let to_cell = |p: Pt| -> (usize, usize) {
        (
            (((p[0] - min_x) / cell).floor() as isize).clamp(0, nx as isize - 1) as usize,
            (((p[1] - min_y) / cell).floor() as isize).clamp(0, ny as isize - 1) as usize,
        )
    };
    let (sx, sy) = to_cell(p0);
    let (ex, ey) = to_cell(target);
    let start = sy * nx + sx;
    let goal = ey * nx + ex;
    let mut blocked = vec![false; nx * ny];
    for gy in 0..ny {
        for gx in 0..nx {
            let p = to_xy(gx, gy);
            blocked[gy * nx + gx] = obs.point_blocked(p[0], p[1], margin_m);
        }
    }
    blocked[start] = false;
    blocked[goal] = false;

    let mut dist = vec![f64::INFINITY; nx * ny];
    let mut parent = vec![usize::MAX; nx * ny];
    let mut heap = BinaryHeap::new();
    dist[start] = 0.0;
    heap.push(GridNode { f: chord, g: 0.0, idx: start });
    let dirs: [(isize, isize, f64); 8] = [
        (1, 0, 1.0), (-1, 0, 1.0), (0, 1, 1.0), (0, -1, 1.0),
        (1, 1, 1.414), (-1, 1, 1.414), (1, -1, 1.414), (-1, -1, 1.414),
    ];
    while let Some(cur) = heap.pop() {
        if cur.idx == goal {
            break;
        }
        if cur.g > dist[cur.idx] + 1e-6 {
            continue;
        }
        let gx = cur.idx % nx;
        let gy = cur.idx / nx;
        let cp = if cur.idx == start { p0 } else { to_xy(gx, gy) };
        for (dx, dy, mult) in dirs {
            let ngx = gx as isize + dx;
            let ngy = gy as isize + dy;
            if ngx < 0 || ngy < 0 || ngx >= nx as isize || ngy >= ny as isize {
                continue;
            }
            let nidx = ngy as usize * nx + ngx as usize;
            let np = if nidx == goal { target } else { to_xy(ngx as usize, ngy as usize) };
            let edge_blk = blocked[nidx]
                || (obs.same_bank_river && obs.segment_blocked(cp, np, 5.5));
            let step_cost = cell * mult * if edge_blk { 400.0 } else { 1.0 };
            let ng = cur.g + step_cost;
            if ng < dist[nidx] {
                dist[nidx] = ng;
                parent[nidx] = cur.idx;
                let h = crate::math::len2(target[0] - np[0], target[1] - np[1]);
                heap.push(GridNode { f: ng + h, g: ng, idx: nidx });
            }
        }
    }
    if parent[goal] == usize::MAX && goal != start {
        return None;
    }
    let mut raw: Vec<Pt> = Vec::new();
    let mut c = goal;
    while c != usize::MAX {
        raw.push(to_xy(c % nx, c / nx));
        if c == start {
            break;
        }
        c = parent[c];
    }
    raw.reverse();
    if let Some(first) = raw.first_mut() { *first = p0; }
    if let Some(last) = raw.last_mut() { *last = target; }

    let mut pulled: Vec<Pt> = vec![raw[0]];
    let mut cur_i = 0usize;
    while cur_i + 1 < raw.len() {
        let mut far = cur_i + 1;
        for j in (cur_i + 2..raw.len()).rev() {
            if !obs.segment_blocked(raw[cur_i], raw[j], margin_m) {
                far = j;
                break;
            }
        }
        pulled.push(raw[far]);
        cur_i = far;
    }
    while pulled.len() >= 3 {
        let next_first = pulled[1];
        if crate::math::len2(next_first[0] - p0[0], next_first[1] - p0[1]) < 240.0
            && !obs.segment_blocked(pulled[0], pulled[2], margin_m)
        {
            pulled.remove(1);
        } else {
            break;
        }
    }
    while pulled.len() >= 3 {
        let prev_last = pulled[pulled.len() - 2];
        if crate::math::len2(prev_last[0] - target[0], prev_last[1] - target[1]) < 240.0
            && !obs.segment_blocked(pulled[pulled.len() - 3], pulled[pulled.len() - 1], margin_m)
        {
            pulled.remove(pulled.len() - 2);
        } else {
            break;
        }
    }
    let m = pulled.len();
    if m < 2 {
        return None;
    }
    let mut tangents: Vec<Pt> = vec![[0.0, 0.0]; m];
    tangents[0] = t0;
    tangents[m - 1] = t1;
    for i in 1..m - 1 {
        let d0 = [pulled[i][0] - pulled[i - 1][0], pulled[i][1] - pulled[i - 1][1]];
        let d1 = [pulled[i + 1][0] - pulled[i][0], pulled[i + 1][1] - pulled[i][1]];
        let l0 = crate::math::len2(d0[0], d0[1]).max(1e-6);
        let l1 = crate::math::len2(d1[0], d1[1]).max(1e-6);
        let tx = d0[0] / l0 + d1[0] / l1;
        let ty = d0[1] / l0 + d1[1] / l1;
        let tl = crate::math::len2(tx, ty);
        tangents[i] = if tl > 1e-4 { [tx / tl, ty / tl] } else { [d1[0] / l1, d1[1] / l1] };
    }
    let mut curve: Vec<Pt> = Vec::new();
    for i in 0..m - 1 {
        let piece = eval_hermite(pulled[i], tangents[i], pulled[i + 1], tangents[i + 1], 0.96, 0.96, 20.0);
        if i > 0 {
            curve.extend_from_slice(&piece[1..]);
        } else {
            curve.extend(piece);
        }
    }
    if use_pre_gate {
        for s in 1..=4 {
            let u = s as f64 / 4.0;
            curve.push([pre_gate[0] + (p1[0] - pre_gate[0]) * u, pre_gate[1] + (p1[1] - pre_gate[1]) * u]);
        }
    }
    fair_curve_preserving_ends(&mut curve, obs, margin_m, 16);
    let (best_herm, hm) = polish_approach_curve(curve, t0, t1, obs, margin_m, 36);

    // Also evaluate an elastic dry-faired curve directly from the resampled string-pulled corridor,
    // which naturally finds the minimum-curvature path inside tight river/harbor channels.
    let mut elastic = pulled;
    if use_pre_gate {
        elastic.push(p1);
    }
    let elastic_res = resample_uniform(&elastic, 20.0);
    let (best_el, em) = polish_approach_curve(elastic_res, t0, t1, obs, margin_m, 120);
    if em.cost() < hm.cost() {
        Some(best_el)
    } else {
        Some(best_herm)
    }
}
