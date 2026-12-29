//! Folded confluence triangle unfolding (`Route #446`), same-bank highway V-spike collapse
//! (`Qinan`), and multi-crossing confluence simplification (`Tovala`).

use super::lake_dry_index::{get_lake_polygon_index, LakePolygonIndex};
use super::river_bridge_probes::{deflect_out_of_water, push_pt_dedup, snap_perpendicular_crossing};
use super::river_crossing_index::RiverCrossingIndex;
use crate::core::WorldState;
use crate::core::geo::haversine_meters;
use crate::gen::spline::Point2D;

const DEG_TO_RAD: f64 = std::f64::consts::PI / 180.0;

fn turn_angle_deg(a: Point2D, b: Point2D, c: Point2D) -> f64 {
    let cos_lat = f64::cos(b[1] * DEG_TO_RAD).max(0.15);
    let v1x = (b[0] - a[0]) * cos_lat;
    let v1y = b[1] - a[1];
    let v2x = (c[0] - b[0]) * cos_lat;
    let v2y = c[1] - b[1];
    let l1 = crate::math::len2(v1x, v1y);
    let l2 = crate::math::len2(v2x, v2y);
    if l1 < 1e-9 || l2 < 1e-9 {
        return 0.0;
    }
    let dot = ((v1x * v2x + v1y * v2y) / (l1 * l2)).clamp(-1.0, 1.0);
    dot.acos().to_degrees()
}

fn segs_properly_cross(a: Point2D, b: Point2D, c: Point2D, d: Point2D) -> bool {
    let o = |p: Point2D, q: Point2D, r: Point2D| (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    let o1 = o(a, b, c);
    let o2 = o(a, b, d);
    let o3 = o(c, d, a);
    let o4 = o(c, d, b);
    ((o1 > 0.0 && o2 < 0.0) || (o1 < 0.0 && o2 > 0.0)) && ((o3 > 0.0 && o4 < 0.0) || (o3 < 0.0 && o4 > 0.0))
}

#[inline]
fn seg_has_river_water(idx: &RiverCrossingIndex, a: Point2D, b: Point2D, _r: f64, min_bridge_w: f64) -> bool {
    idx.segment_crosses_river(a, b, min_bridge_w)
}

/// A stretch of the road to replace: points `first..=last` give way to the listed points.
type SpikeReplacement = (usize, usize, Vec<Point2D>);

/// What the cleanup of one road's spikes works with.
struct SpikeCleanup<'a> {
    state: &'a WorldState,
    idx: &'a RiverCrossingIndex,
    lake_idx: &'a LakePolygonIndex,
    min_bridge_w: f64,
    r: f64,
    m_per_deg: f64,
}

impl SpikeCleanup<'_> {
    /// Where the road goes on when the segment from `i` is crossed again within the next 6
    /// vertices by a loop short enough (and clear of lakes) to cut out.
    fn loop_exit_from(&self, cur: &[Point2D], i: usize) -> Option<usize> {
        if i + 3 < cur.len() {
            let max_j = (i + 6).min(cur.len() - 1);
            for j in (i + 2..=max_j).rev() {
                if j + 1 < cur.len() && segs_properly_cross(cur[i], cur[i + 1], cur[j], cur[j + 1]) {
                    let d_span = haversine_meters(cur[i][0], cur[i][1], cur[j + 1][0], cur[j + 1][1], self.r);
                    if d_span <= 900.0
                        && !self.lake_idx.segment_crosses_any_lake(cur[i], cur[j + 1])
                        && (d_span <= 180.0 || !seg_has_river_water(self.idx, cur[i], cur[j + 1], self.r, self.min_bridge_w))
                    {
                        return Some(j + 1);
                    }
                }
            }
        }
        None
    }

    /// One pass unfolding any local self-intersecting loop or acute > 130 deg backtrack spike
    /// within a 6-vertex window. Returns the road and whether anything was removed.
    fn unfold_loops_once(&self, cur: &[Point2D]) -> (Vec<Point2D>, bool) {
        let (lake_idx, r) = (self.lake_idx, self.r);
        let mut changed = false;
        let mut out: Vec<Point2D> = Vec::with_capacity(cur.len());
        let mut i = 0usize;
        while i < cur.len() {
            if let Some(next_i) = self.loop_exit_from(cur, i) {
                push_pt_dedup(&mut out, cur[i]);
                i = next_i;
                changed = true;
                continue;
            }
            if !out.is_empty() && i + 1 < cur.len() {
                let prev = *out.last().unwrap();
                let ang = turn_angle_deg(prev, cur[i], cur[i + 1]);
                let leg1 = haversine_meters(prev[0], prev[1], cur[i][0], cur[i][1], r);
                let leg2 = haversine_meters(cur[i][0], cur[i][1], cur[i + 1][0], cur[i + 1][1], r);
                let shortcut_m = haversine_meters(prev[0], prev[1], cur[i + 1][0], cur[i + 1][1], r);
                if ang > 128.0
                    && leg1.min(leg2) <= 450.0
                    && !lake_idx.segment_crosses_any_lake(prev, cur[i + 1])
                    && (shortcut_m <= 180.0 || !seg_has_river_water(self.idx, prev, cur[i + 1], r, self.min_bridge_w))
                {
                    i += 1;
                    changed = true;
                    continue;
                }
            }
            push_pt_dedup(&mut out, cur[i]);
            i += 1;
        }
        (out, changed)
    }

    /// The runs of consecutive segments over river water, each as `(first point, last point)`.
    fn wet_segment_runs(&self, cur: &[Point2D]) -> Vec<(usize, usize)> {
        let n_seg = cur.len().saturating_sub(1);
        let seg_wet: Vec<bool> = (0..n_seg)
            .map(|k| seg_has_river_water(self.idx, cur[k], cur[k + 1], self.r, self.min_bridge_w))
            .collect();
        let mut wet_runs: Vec<(usize, usize)> = Vec::new();
        let mut k = 0usize;
        while k < n_seg {
            if !seg_wet[k] {
                k += 1;
                continue;
            }
            let s = k;
            while k + 1 < n_seg && seg_wet[k + 1] {
                k += 1;
            }
            wet_runs.push((s, k + 1));
            k += 1;
        }
        wet_runs
    }

    /// The road's length from point `from` to point `to`.
    fn gap_meters(&self, cur: &[Point2D], from: usize, to: usize) -> f64 {
        let mut gap_m = 0.0;
        for g in from..to {
            gap_m += haversine_meters(cur[g][0], cur[g][1], cur[g + 1][0], cur[g + 1][1], self.r);
        }
        gap_m
    }

    /// Case B: a 3-point Bank-A deflected bypass from `p_start` to `p_end` keeping entirely on
    /// `p_start`'s bank of the river `h` (both ends being on that bank).
    fn same_bank_bypass(&self, h: &super::river_crossing_index::RiverWaterHit, mid: Point2D, p_start: Point2D, p_end: Point2D) -> Option<Vec<Point2D>> {
        let (idx, lake_idx, r, min_bridge_w) = (self.idx, self.lake_idx, self.r, self.min_bridge_w);
        let wp = deflect_out_of_water(self.state, idx, mid, h, p_start, self.m_per_deg, false)?;
        if !seg_has_river_water(idx, p_start, wp, r, min_bridge_w)
            && !seg_has_river_water(idx, wp, p_end, r, min_bridge_w)
            && !lake_idx.segment_crosses_any_lake(p_start, wp)
            && !lake_idx.segment_crosses_any_lake(wp, p_end)
        {
            return Some(vec![p_start, wp, p_end]);
        }
        None
    }

    /// Case C: 3 crossings in <= 350 m (zigzag across confluence like Tovala #47): collapse to a
    /// single clean perpendicular crossing from the first run's start to the third run's end!
    fn single_crossing_for_zigzag(&self, cur: &[Point2D], wet_runs: &[(usize, usize)], ri: usize, gap_m: f64) -> Option<SpikeReplacement> {
        let (s0, _) = wet_runs[ri];
        let (_, e1) = wet_runs[ri + 1];
        let p_start = cur[s0];
        let (s2, e2) = wet_runs[ri + 2];
        let gap2 = self.gap_meters(cur, e1, s2);
        if gap_m + gap2 <= 360.0 {
            let p_end2 = cur[e2];
            let mid2 = [(p_start[0] + p_end2[0]) * 0.5, (p_start[1] + p_end2[1]) * 0.5];
            if let Some(h2) = self.idx.query_river_water(mid2[0], mid2[1], 140.0, self.min_bridge_w) {
                if let Some((b0, b1, _)) = snap_perpendicular_crossing(self.state, self.idx, [p_start, h2.axis_pt, p_end2], h2.tangent, h2.width_m, self.m_per_deg) {
                    if !self.lake_idx.segment_crosses_any_lake(p_start, b0) && !self.lake_idx.segment_crosses_any_lake(b1, p_end2) {
                        return Some((s0, e2, vec![p_start, b0, b1, p_end2]));
                    }
                }
            }
        }
        None
    }

    /// The simpler way past wet runs `ri` and `ri + 1` when they are a spike or zigzag: two
    /// crossings within 520 m of road whose ends lie within 750 m of each other.
    fn replacement_for_runs(&self, cur: &[Point2D], wet_runs: &[(usize, usize)], ri: usize) -> Option<SpikeReplacement> {
        let (idx, r, min_bridge_w, m_per_deg) = (self.idx, self.r, self.min_bridge_w, self.m_per_deg);
        let (s0, e0) = wet_runs[ri];
        let (s1, e1) = wet_runs[ri + 1];
        let gap_m = self.gap_meters(cur, e0, s1);
        if gap_m > 520.0 {
            return None;
        }
        let p_start = cur[s0];
        let p_end = cur[e1];
        let direct_m = haversine_meters(p_start[0], p_start[1], p_end[0], p_end[1], r);
        if direct_m > 750.0 || self.lake_idx.segment_crosses_any_lake(p_start, p_end) {
            return None;
        }
        // Case A: Direct dry path exists between p_start and p_end (true same-bank V-spike!).
        if !seg_has_river_water(idx, p_start, p_end, r, min_bridge_w) {
            return Some((s0, e1, vec![p_start, p_end]));
        }
        // Case B: Try a 3-point Bank-A deflected bypass keeping entirely on `p_start`'s bank!
        let mid = [(p_start[0] + p_end[0]) * 0.5, (p_start[1] + p_end[1]) * 0.5];
        let h = idx.query_river_water(mid[0], mid[1], 140.0, min_bridge_w)?;
        let cos_lat = f64::cos(h.axis_pt[1] * DEG_TO_RAD).max(0.15);
        let m_lon = m_per_deg * cos_lat;
        let nx = -h.tangent[1];
        let ny = h.tangent[0];
        let s_a = (p_start[0] - h.axis_pt[0]) * m_lon * nx + (p_start[1] - h.axis_pt[1]) * m_per_deg * ny;
        let s_b = (p_end[0] - h.axis_pt[0]) * m_lon * nx + (p_end[1] - h.axis_pt[1]) * m_per_deg * ny;
        if s_a * s_b > 0.0 {
            return self.same_bank_bypass(&h, mid, p_start, p_end).map(|rep| (s0, e1, rep));
        }
        if ri + 2 < wet_runs.len() {
            return self.single_crossing_for_zigzag(cur, wet_runs, ri, gap_m);
        }
        None
    }
}

/// The road with points `s_idx..=e_idx` replaced by `rep`.
fn splice_replacement(cur: &[Point2D], (s_idx, e_idx, rep): SpikeReplacement) -> Vec<Point2D> {
    let mut next = Vec::with_capacity(cur.len());
    for &p in &cur[..s_idx] {
        push_pt_dedup(&mut next, p);
    }
    for p in rep {
        push_pt_dedup(&mut next, p);
    }
    for &p in &cur[(e_idx + 1).min(cur.len())..] {
        push_pt_dedup(&mut next, p);
    }
    next
}

/// Removes local folded backtrack loops (`Route #446` confluence triangle), collapses same-bank
/// transient V-spikes (`Qinan` ENE highway), and simplifies rapid multi-bridge zigzags (`Tovala`).
pub(crate) fn unfold_and_collapse_v_spikes(
    state: &WorldState,
    idx: &RiverCrossingIndex,
    pts: Vec<Point2D>,
    min_bridge_w: f64,
    r: f64,
    m_per_deg: f64,
) -> Vec<Point2D> {
    if pts.len() < 4 {
        return pts;
    }
    let lake_idx = get_lake_polygon_index(state);
    let cleanup = SpikeCleanup { state, idx, lake_idx: &lake_idx, min_bridge_w, r, m_per_deg };
    let mut cur = pts;

    // 1. Unfold any local self-intersecting loop or acute > 130 deg backtrack spike within a 6-vertex window.
    for _pass in 0..3 {
        let (out, changed) = cleanup.unfold_loops_once(&cur);
        cur = out;
        if !changed || cur.len() < 4 {
            break;
        }
    }

    // 2. Collapse same-bank V-spikes (`Bank A -> Bank B -> Bank A` within <= 520 m, e.g. Qinan ENE)
    //    and simplify triple-crossing confluence zigzags (e.g. Tovala Flour Mill).
    for _pass in 0..2 {
        let n_seg = cur.len().saturating_sub(1);
        if n_seg < 3 {
            break;
        }
        let wet_runs = cleanup.wet_segment_runs(&cur);
        if wet_runs.len() < 2 {
            break;
        }

        let mut replacement: Option<SpikeReplacement> = None;
        for ri in 0..wet_runs.len() - 1 {
            replacement = cleanup.replacement_for_runs(&cur, &wet_runs, ri);
            if replacement.is_some() {
                break;
            }
        }
        let Some(replacement) = replacement else { break };
        cur = splice_replacement(&cur, replacement);
    }
    cur
}
