//! Post-deflection smoothing, folded confluence triangle unfolding (`Route #446`), same-bank
//! highway V-spike collapse (`Qinan`), and multi-crossing confluence simplification (`Tovala`).

use super::lake_dry_index::get_lake_polygon_index;
use super::river_bridge_probes::{deflect_out_of_water, push_pt_dedup, snap_perpendicular_crossing};
use super::river_crossing_index::RiverCrossingIndex;
use crate::core::WorldState;
use crate::gen::det_geo::haversine_meters;
use crate::gen::det_math::det_cos;
use crate::gen::polities::rendered_dry_land_index::{get_rendered_dry_land_index, RenderedDryLandIndex};
use crate::gen::spline::Point2D;
use fmg_js::fround;

const DEG_TO_RAD: f64 = std::f64::consts::PI / 180.0;

fn turn_angle_deg(a: Point2D, b: Point2D, c: Point2D) -> f64 {
    let cos_lat = det_cos(b[1] * DEG_TO_RAD).max(0.15);
    let v1x = (b[0] - a[0]) * cos_lat;
    let v1y = b[1] - a[1];
    let v2x = (c[0] - b[0]) * cos_lat;
    let v2y = c[1] - b[1];
    let l1 = v1x.hypot(v1y);
    let l2 = v2x.hypot(v2y);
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

/// Smooths a bank-deflected run with dry-preserving Laplacian relaxation to eliminate sawtooth
/// bank wobbles (`Kalutiv`, `Route #501`, `Route #446`).
pub(crate) fn smooth_deflected_bank_run(
    state: &WorldState,
    idx: &RiverCrossingIndex,
    pts: &mut [Point2D],
    min_bridge_w: f64,
) {
    if pts.len() < 3 {
        return;
    }
    let dry_idx = get_rendered_dry_land_index(state);
    let lake_idx = get_lake_polygon_index(state);
    for _pass in 0..3 {
        let prev_copy = pts.to_vec();
        for i in 1..pts.len() - 1 {
            let a = prev_copy[i - 1];
            let b = prev_copy[i];
            let c = prev_copy[i + 1];
            let cand = [
                fround(a[0] * 0.25 + b[0] * 0.5 + c[0] * 0.25),
                fround(a[1] * 0.25 + b[1] * 0.5 + c[1] * 0.25),
            ];
            if dry_idx.is_dry_land(cand[0], cand[1])
                && !lake_idx.point_in_any_lake(cand[0], cand[1])
                && !idx.near_waterfall(cand[0], cand[1], 16.0)
                && idx.query_river_water(cand[0], cand[1], 8.0, min_bridge_w).is_none()
            {
                pts[i] = cand;
            }
        }
    }
}

#[inline]
fn seg_has_river_water(idx: &RiverCrossingIndex, a: Point2D, b: Point2D, _r: f64, min_bridge_w: f64) -> bool {
    idx.segment_crosses_river(a, b, min_bridge_w)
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
    let mut cur = pts;

    // 1. Unfold any local self-intersecting loop or acute > 130 deg backtrack spike within a 6-vertex window.
    for _pass in 0..3 {
        let mut changed = false;
        let mut out: Vec<Point2D> = Vec::with_capacity(cur.len());
        let mut i = 0usize;
        while i < cur.len() {
            let mut skipped_to: Option<usize> = None;
            if i + 3 < cur.len() {
                let max_j = (i + 6).min(cur.len() - 1);
                for j in (i + 2..=max_j).rev() {
                    if j + 1 < cur.len() && segs_properly_cross(cur[i], cur[i + 1], cur[j], cur[j + 1]) {
                        let d_span = haversine_meters(cur[i][0], cur[i][1], cur[j + 1][0], cur[j + 1][1], r);
                        if d_span <= 900.0 && !lake_idx.segment_crosses_any_lake(cur[i], cur[j + 1]) {
                            skipped_to = Some(j + 1);
                            break;
                        }
                    }
                }
            }
            if let Some(next_i) = skipped_to {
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
                if ang > 128.0
                    && leg1.min(leg2) <= 450.0
                    && !lake_idx.segment_crosses_any_lake(prev, cur[i + 1])
                {
                    i += 1;
                    changed = true;
                    continue;
                }
            }
            push_pt_dedup(&mut out, cur[i]);
            i += 1;
        }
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
        let seg_wet: Vec<bool> = (0..n_seg)
            .map(|k| seg_has_river_water(idx, cur[k], cur[k + 1], r, min_bridge_w))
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
        if wet_runs.len() < 2 {
            break;
        }

        let mut replacement: Option<(usize, usize, Vec<Point2D>)> = None;
        for ri in 0..wet_runs.len() - 1 {
            let (s0, e0) = wet_runs[ri];
            let (s1, e1) = wet_runs[ri + 1];
            let mut gap_m = 0.0;
            for g in e0..s1 {
                gap_m += haversine_meters(cur[g][0], cur[g][1], cur[g + 1][0], cur[g + 1][1], r);
            }
            if gap_m > 520.0 {
                continue;
            }
            let p_start = cur[s0];
            let p_end = cur[e1];
            let direct_m = haversine_meters(p_start[0], p_start[1], p_end[0], p_end[1], r);
            if direct_m > 750.0 || lake_idx.segment_crosses_any_lake(p_start, p_end) {
                continue;
            }
            // Case A: Direct dry path exists between p_start and p_end (true same-bank V-spike!).
            if !seg_has_river_water(idx, p_start, p_end, r, min_bridge_w) {
                replacement = Some((s0, e1, vec![p_start, p_end]));
                break;
            }
            // Case B: Try a 3-point Bank-A deflected bypass keeping entirely on `p_start`'s bank!
            let mid = [(p_start[0] + p_end[0]) * 0.5, (p_start[1] + p_end[1]) * 0.5];
            if let Some(h) = idx.query_river_water(mid[0], mid[1], 140.0, min_bridge_w) {
                let cos_lat = det_cos(h.axis_pt[1] * DEG_TO_RAD).max(0.15);
                let m_lon = m_per_deg * cos_lat;
                let nx = -h.tangent[1];
                let ny = h.tangent[0];
                let s_a = (p_start[0] - h.axis_pt[0]) * m_lon * nx + (p_start[1] - h.axis_pt[1]) * m_per_deg * ny;
                let s_b = (p_end[0] - h.axis_pt[0]) * m_lon * nx + (p_end[1] - h.axis_pt[1]) * m_per_deg * ny;
                if s_a * s_b > 0.0 {
                    if let Some(wp) = deflect_out_of_water(state, idx, mid, h.axis_pt, h.tangent, h.width_m, p_start, m_per_deg, false) {
                        if !seg_has_river_water(idx, p_start, wp, r, min_bridge_w)
                            && !seg_has_river_water(idx, wp, p_end, r, min_bridge_w)
                            && !lake_idx.segment_crosses_any_lake(p_start, wp)
                            && !lake_idx.segment_crosses_any_lake(wp, p_end)
                        {
                            replacement = Some((s0, e1, vec![p_start, wp, p_end]));
                            break;
                        }
                    }
                } else if ri + 2 < wet_runs.len() {
                    // Case C: 3 crossings in <= 350 m (zigzag across confluence like Tovala #47):
                    // collapse to a single clean perpendicular crossing from s0 to e2!
                    let (s2, e2) = wet_runs[ri + 2];
                    let mut gap2 = 0.0;
                    for g in e1..s2 {
                        gap2 += haversine_meters(cur[g][0], cur[g][1], cur[g + 1][0], cur[g + 1][1], r);
                    }
                    if gap_m + gap2 <= 360.0 {
                        let p_end2 = cur[e2];
                        let mid2 = [(p_start[0] + p_end2[0]) * 0.5, (p_start[1] + p_end2[1]) * 0.5];
                        if let Some(h2) = idx.query_river_water(mid2[0], mid2[1], 140.0, min_bridge_w) {
                            if let Some((b0, b1, _)) = snap_perpendicular_crossing(state, idx, p_start, h2.axis_pt, p_end2, h2.tangent, h2.width_m, m_per_deg) {
                                if !lake_idx.segment_crosses_any_lake(p_start, b0) && !lake_idx.segment_crosses_any_lake(b1, p_end2) {
                                    replacement = Some((s0, e2, vec![p_start, b0, b1, p_end2]));
                                    break;
                                }
                            }
                        }
                    }
                }
            }
        }
        if let Some((s_idx, e_idx, rep)) = replacement {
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
            cur = next;
        } else {
            break;
        }
    }
    cur
}

/// Extracts finalized `bridge_spans` (`<= max_bridge_span_m`) and `ferry_spans` (`> max_bridge_span_m`)
/// across every river-wet OR coastal estuary/inlet (`!is_dry_land`) segment run on the cleaned route.
pub(crate) fn extract_bridge_and_ferry_spans(
    idx: &RiverCrossingIndex,
    dry_idx: &RenderedDryLandIndex,
    clean: &[Point2D],
    min_bridge_w: f64,
    r: f64,
    max_bridge_span_m: f64,
) -> (Vec<[u32; 2]>, Vec<[u32; 2]>) {
    let mut bridge_spans: Vec<[u32; 2]> = Vec::new();
    let mut ferry_spans: Vec<[u32; 2]> = Vec::new();
    let n_seg = clean.len().saturating_sub(1);
    let mut seg_is_wet = vec![false; n_seg];
    for k in 0..n_seg {
        let a = clean[k];
        let b = clean[k + 1];
        if idx.segment_crosses_river(a, b, min_bridge_w) {
            seg_is_wet[k] = true;
            continue;
        }
        if !dry_idx.bbox_may_have_water(a, b) {
            continue;
        }
        let len_m = haversine_meters(a[0], a[1], b[0], b[1], r);
        let probes = ((len_m / 40.0).ceil() as usize).clamp(3, 64);
        for s in 1..probes {
            let t = s as f64 / probes as f64;
            let px = a[0] + (b[0] - a[0]) * t;
            let py = a[1] + (b[1] - a[1]) * t;
            if !dry_idx.is_dry_land(px, py) {
                seg_is_wet[k] = true;
                break;
            }
        }
    }
    let mut k = 0usize;
    while k < n_seg {
        if !seg_is_wet[k] {
            k += 1;
            continue;
        }
        let s_idx = k;
        let mut e_idx = k + 1;
        let mut span_m = haversine_meters(clean[k][0], clean[k][1], clean[k + 1][0], clean[k + 1][1], r);
        while e_idx < n_seg && seg_is_wet[e_idx] {
            span_m += haversine_meters(clean[e_idx][0], clean[e_idx][1], clean[e_idx + 1][0], clean[e_idx + 1][1], r);
            e_idx += 1;
        }
        if span_m <= max_bridge_span_m {
            bridge_spans.push([s_idx as u32, e_idx as u32]);
        } else {
            ferry_spans.push([s_idx as u32, e_idx as u32]);
        }
        k = e_idx;
    }
    (bridge_spans, ferry_spans)
}

/// Returns true if any deflected chord still runs longitudinally along a curving meander.
pub(super) fn needs_longitudinal_refinement(
    idx: &RiverCrossingIndex,
    clean: &[Point2D],
    min_bridge_w: f64,
    r: f64,
    m_per_deg: f64,
) -> bool {
    let mut run_m = 0.0;
    let mut run_max_w = 0.0f64;
    let mut run_par_w = 0.0;
    for w in clean.windows(2) {
        let len_m = haversine_meters(w[0][0], w[0][1], w[1][0], w[1][1], r);
        let mid = [(w[0][0] + w[1][0]) * 0.5, (w[0][1] + w[1][1]) * 0.5];
        if let Some(h) = idx.query_river_water(mid[0], mid[1], 0.0, min_bridge_w) {
            let cos_lat = det_cos(mid[1] * DEG_TO_RAD).max(0.15);
            let sdx = (w[1][0] - w[0][0]) * m_per_deg * cos_lat;
            let sdy = (w[1][1] - w[0][1]) * m_per_deg;
            let sl = (sdx * sdx + sdy * sdy).sqrt().max(1e-6);
            let par = ((sdx / sl) * h.tangent[0] + (sdy / sl) * h.tangent[1]).abs();
            run_m += len_m;
            run_par_w += par * len_m;
            run_max_w = run_max_w.max(h.width_m);
            if (run_m > (run_max_w * 1.45).max(220.0) && (run_par_w / run_m) > 0.45)
                || run_m > (run_max_w * 3.0).max(500.0)
            {
                return true;
            }
            continue;
        }
        run_m = 0.0;
        run_max_w = 0.0;
        run_par_w = 0.0;
    }
    false
}
