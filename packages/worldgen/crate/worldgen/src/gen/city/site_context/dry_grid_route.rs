//! Local dry-grid A* fallback for complex coastal/estuary railway approaches: a coarse grid
//! search for a dry path, string-pulled and faired into a curve.

use super::rail_approach_curve::ApproachObstacles;
use super::rail_approach_grid::{eval_hermite, fair_curve_preserving_ends, polish_approach_curve};
use super::rail_approach_helpers::resample_uniform;
use crate::gen::city::geom_helpers::Pt;
use std::cmp::Ordering;
use std::collections::BinaryHeap;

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

/// The square-celled grid laid over the start and target with padding.
struct SearchGrid {
    min_x: f64,
    min_y: f64,
    cell: f64,
    nx: usize,
    ny: usize,
}

impl SearchGrid {
    /// A grid of about 76 cells across the padded box around `p0` and `target`.
    fn around(p0: Pt, target: Pt, chord: f64) -> Self {
        let pad = (chord * 0.45).clamp(320.0, 900.0);
        let min_x = p0[0].min(target[0]) - pad;
        let max_x = p0[0].max(target[0]) + pad;
        let min_y = p0[1].min(target[1]) - pad;
        let max_y = p0[1].max(target[1]) + pad;
        let span = (max_x - min_x).max(max_y - min_y).max(200.0);
        let cell = (span / 76.0).max(18.0);
        let nx = (((max_x - min_x) / cell).ceil() as usize).max(12);
        let ny = (((max_y - min_y) / cell).ceil() as usize).max(12);
        SearchGrid { min_x, min_y, cell, nx, ny }
    }

    /// The centre of cell `(gx, gy)`.
    fn to_xy(&self, gx: usize, gy: usize) -> Pt {
        [self.min_x + (gx as f64 + 0.5) * self.cell, self.min_y + (gy as f64 + 0.5) * self.cell]
    }

    /// The index of the cell holding `p`, clamped into the grid.
    fn to_index(&self, p: Pt) -> usize {
        let (min_x, min_y, cell, nx, ny) = (self.min_x, self.min_y, self.cell, self.nx, self.ny);
        let (x, y) = (
            (((p[0] - min_x) / cell).floor() as isize).clamp(0, nx as isize - 1) as usize,
            (((p[1] - min_y) / cell).floor() as isize).clamp(0, ny as isize - 1) as usize,
        );
        y * nx + x
    }
}

/// One A* search from `p0` to `target` over the grid, around the obstacles.
struct DryGridSearch<'a> {
    grid: SearchGrid,
    obs: &'a ApproachObstacles<'a>,
    p0: Pt,
    target: Pt,
    start: usize,
    goal: usize,
    blocked: Vec<bool>,
}

impl DryGridSearch<'_> {
    /// Marks the cells whose centres are blocked; the start and goal cells never are.
    fn mark_blocked(&mut self, margin_m: f64) {
        let (nx, ny) = (self.grid.nx, self.grid.ny);
        for gy in 0..ny {
            for gx in 0..nx {
                let p = self.grid.to_xy(gx, gy);
                self.blocked[gy * nx + gx] = self.obs.point_blocked(p[0], p[1], margin_m);
            }
        }
        self.blocked[self.start] = false;
        self.blocked[self.goal] = false;
    }

    /// A* over the eight neighbours, blocked steps costing 400 times as much. Returns each
    /// cell's parent on the cheapest way found (`usize::MAX` where unreached).
    fn search_parents(&self, chord: f64) -> Vec<usize> {
        let (obs, p0, target, start, goal, blocked) = (self.obs, self.p0, self.target, self.start, self.goal, &self.blocked);
        let (cell, nx, ny) = (self.grid.cell, self.grid.nx, self.grid.ny);
        let to_xy = |gx: usize, gy: usize| self.grid.to_xy(gx, gy);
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
        parent
    }

    /// The cell centres from start to goal along the parents, ending exactly on `p0` and `target`.
    fn trace_path(&self, parent: &[usize]) -> Vec<Pt> {
        let (p0, target, start, goal, nx) = (self.p0, self.target, self.start, self.goal, self.grid.nx);
        let to_xy = |gx: usize, gy: usize| self.grid.to_xy(gx, gy);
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
        raw
    }
}

/// String-pulls the path: from each kept point, jumps to the farthest point seen unblocked.
fn string_pull(raw: &[Pt], obs: &ApproachObstacles, margin_m: f64) -> Vec<Pt> {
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
    pulled
}

/// Drops corners within 240 m of either end when the points either side see each other.
fn drop_corners_near_ends(pulled: &mut Vec<Pt>, p0: Pt, target: Pt, obs: &ApproachObstacles, margin_m: f64) {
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
}

/// The given end tangents, and at each inner point the mean direction of its two sides.
fn corner_tangents(pulled: &[Pt], t0: Pt, t1: Pt) -> Vec<Pt> {
    let m = pulled.len();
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
    tangents
}

/// C1 Hermite pieces through the pulled points, run on to `p1` when a pre-gate was used.
fn hermite_through(pulled: &[Pt], tangents: &[Pt], pre_gate: Option<Pt>, p1: Pt) -> Vec<Pt> {
    let m = pulled.len();
    let mut curve: Vec<Pt> = Vec::new();
    for i in 0..m - 1 {
        let piece = eval_hermite(pulled[i], tangents[i], pulled[i + 1], tangents[i + 1], 0.96, 0.96, 20.0);
        if i > 0 {
            curve.extend_from_slice(&piece[1..]);
        } else {
            curve.extend(piece);
        }
    }
    if let Some(pre_gate) = pre_gate {
        for s in 1..=4 {
            let u = s as f64 / 4.0;
            curve.push([pre_gate[0] + (p1[0] - pre_gate[0]) * u, pre_gate[1] + (p1[1] - pre_gate[1]) * u]);
        }
    }
    curve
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
    let target = pre_gate_opt.unwrap_or(p1);

    let chord = crate::math::len2(target[0] - p0[0], target[1] - p0[1]).max(120.0);
    let grid = SearchGrid::around(p0, target, chord);
    let (start, goal) = (grid.to_index(p0), grid.to_index(target));
    let blocked = vec![false; grid.nx * grid.ny];
    let mut search = DryGridSearch { grid, obs, p0, target, start, goal, blocked };
    search.mark_blocked(margin_m);
    let parent = search.search_parents(chord);
    if parent[goal] == usize::MAX && goal != start {
        return None;
    }
    let raw = search.trace_path(&parent);

    let mut pulled = string_pull(&raw, obs, margin_m);
    drop_corners_near_ends(&mut pulled, p0, target, obs, margin_m);
    if pulled.len() < 2 {
        return None;
    }
    let tangents = corner_tangents(&pulled, t0, t1);
    let mut curve = hermite_through(&pulled, &tangents, pre_gate_opt, p1);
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
