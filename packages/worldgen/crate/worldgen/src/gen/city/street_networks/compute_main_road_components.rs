//! Port of packages/generator/src/city/street-networks/compute-main-road-components.ts.

use std::rc::Rc;

use super::generate_street_network::{MainRoadComponents, StreetNetworkState};
use super::raw_street_line::RawStreetLine;
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, polyline_length, segment_intersection, Pt};
use std::collections::BTreeMap;

const TOUCH_TOL: f64 = 11.0;
const TOUCH_TOL_SQ: f64 = TOUCH_TOL * TOUCH_TOL;

fn find(parent: &mut [usize], x: usize) -> usize {
    if parent[x] == x {
        x
    } else {
        let r = find(parent, parent[x]);
        parent[x] = r;
        r
    }
}

fn lines_touch(pts_a: &[Pt], pts_b: &[Pt]) -> bool {
    // Check vertex-to-segment proximity
    for p in pts_a {
        for j in 0..pts_b.len().saturating_sub(1) {
            let b0 = pts_b[j];
            let b1 = pts_b[j + 1];
            if dist_point_to_segment_sq(p[0], p[1], b0[0], b0[1], b1[0], b1[1]) <= TOUCH_TOL_SQ {
                return true;
            }
        }
    }
    for p in pts_b {
        for j in 0..pts_a.len().saturating_sub(1) {
            let a0 = pts_a[j];
            let a1 = pts_a[j + 1];
            if dist_point_to_segment_sq(p[0], p[1], a0[0], a0[1], a1[0], a1[1]) <= TOUCH_TOL_SQ {
                return true;
            }
        }
    }
    // Check true segment intersections with fast bbox reject
    for i in 0..pts_a.len().saturating_sub(1) {
        let a0 = pts_a[i];
        let a1 = pts_a[i + 1];
        let a_min_x = if a0[0] < a1[0] { a0[0] } else { a1[0] };
        let a_max_x = if a0[0] > a1[0] { a0[0] } else { a1[0] };
        let a_min_y = if a0[1] < a1[1] { a0[1] } else { a1[1] };
        let a_max_y = if a0[1] > a1[1] { a0[1] } else { a1[1] };
        for j in 0..pts_b.len().saturating_sub(1) {
            let b0 = pts_b[j];
            let b1 = pts_b[j + 1];
            if (b0[0] < a_min_x && b1[0] < a_min_x)
                || (b0[0] > a_max_x && b1[0] > a_max_x)
                || (b0[1] < a_min_y && b1[1] < a_min_y)
                || (b0[1] > a_max_y && b1[1] > a_max_y)
            {
                continue;
            }
            if segment_intersection(a0[0], a0[1], a1[0], a1[1], b0[0], b0[1], b1[0], b1[1]).is_some() {
                return true;
            }
        }
    }
    false
}

/// The box about a line: [min x, min y, max x, max y].
fn line_bbox(pts: &[Pt]) -> [f64; 4] {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for p in pts {
        if p[0] < min_x {
            min_x = p[0];
        }
        if p[1] < min_y {
            min_y = p[1];
        }
        if p[0] > max_x {
            max_x = p[0];
        }
        if p[1] > max_y {
            max_y = p[1];
        }
    }
    [min_x, min_y, max_x, max_y]
}

/// Union-find over the main roads (`indices` into the raw lines): two that touch share a root.
fn union_touching(raw_lines: &[RawStreetLine], indices: &[usize], bboxes: &[[f64; 4]]) -> Vec<usize> {
    let n = indices.len();
    let mut parent: Vec<usize> = (0..n).collect();
    for i in 0..n {
        let bi = bboxes[i];
        let pts_a = &raw_lines[indices[i]].pts;
        for j in i + 1..n {
            if find(&mut parent, i) == find(&mut parent, j) {
                continue;
            }
            let bj = bboxes[j];
            if bi[2] + TOUCH_TOL < bj[0] || bi[0] - TOUCH_TOL > bj[2] || bi[3] + TOUCH_TOL < bj[1] || bi[1] - TOUCH_TOL > bj[3] {
                continue;
            }
            if lines_touch(pts_a, &raw_lines[indices[j]].pts) {
                let ra = find(&mut parent, i);
                let rb = find(&mut parent, j);
                if ra != rb {
                    parent[ra] = rb;
                }
            }
        }
    }
    parent
}

/// The components (raw-line indices and total length of each), longest first.
fn components_by_length(raw_lines: &[RawStreetLine], indices: &[usize], parent: &mut [usize]) -> Vec<(Vec<usize>, f64)> {
    let n = indices.len();
    let mut by_root: BTreeMap<usize, (Vec<usize>, f64)> = BTreeMap::new();
    for i in 0..n {
        let r = find(parent, i);
        let raw_idx = indices[i];
        let len = polyline_length(&raw_lines[raw_idx].pts);
        let entry = by_root.entry(r).or_insert_with(|| (Vec::new(), 0.0));
        entry.0.push(raw_idx);
        entry.1 += len;
    }
    let mut sorted: Vec<(Vec<usize>, f64)> = by_root.into_values().collect();
    sorted.sort_by(|a, b| b.1.total_cmp(&a.1));
    sorted
}

impl StreetNetworkState {
    /// `computeMainRoadComponents`: connected components of all actually-emitted main paved roads
    /// (arterial, causeway, bridge). Cached by `(rawLines.length, emittedBridges.length)` exactly as
    /// the TS caches it (a stale entry is reused when both lengths match).
    pub(crate) fn compute_main_road_components(&mut self) -> Rc<MainRoadComponents> {
        self.flush_new_bridges();
        if let Some(c) = &self.cached_main_comp_result {
            if self.cached_main_comp_raw_len == Some(self.raw_lines.len())
                && self.cached_main_comp_bridge_len == Some(self.emitted_bridges.len())
            {
                return c.clone();
            }
        }
        let raw_lines = &self.raw_lines;
        let mut indices: Vec<usize> = Vec::new();
        for (i, l) in raw_lines.iter().enumerate() {
            if Self::is_main_road_tier(l.tier) && l.pts.len() >= 2 {
                indices.push(i);
            }
        }
        let n = indices.len();
        if n == 0 {
            return Rc::new(MainRoadComponents::default());
        }
        let mut bboxes: Vec<[f64; 4]> = Vec::with_capacity(n);
        for &ri in &indices {
            bboxes.push(line_bbox(&raw_lines[ri].pts));
        }
        let mut parent = union_touching(raw_lines, &indices, &bboxes);
        let sorted = components_by_length(raw_lines, &indices, &mut parent);
        let primary_component = sorted.first().map(|c| c.0.clone()).unwrap_or_default();
        let components: Vec<Vec<usize>> = sorted.into_iter().map(|c| c.0).collect();
        self.cached_main_comp_raw_len = Some(self.raw_lines.len());
        self.cached_main_comp_bridge_len = Some(self.emitted_bridges.len());
        let res = Rc::new(MainRoadComponents { indices, components, primary_component });
        self.cached_main_comp_result = Some(res.clone());
        res
    }
}