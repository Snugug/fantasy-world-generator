//! Post-deflection smoothing of bank runs, bridge/ferry span extraction and the check for
//! chords still running down a river.

use super::lake_dry_index::get_lake_polygon_index;
use super::river_crossing_index::RiverCrossingIndex;
use crate::core::WorldState;
use crate::core::geo::haversine_meters;
use crate::gen::polities::rendered_dry_land_index::{get_rendered_dry_land_index, RenderedDryLandIndex};
use crate::gen::spline::Point2D;

const DEG_TO_RAD: f64 = std::f64::consts::PI / 180.0;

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
                ((a[0] * 0.25 + b[0] * 0.5 + c[0] * 0.25) as f32 as f64),
                ((a[1] * 0.25 + b[1] * 0.5 + c[1] * 0.25) as f32 as f64),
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
            let cos_lat = f64::cos(mid[1] * DEG_TO_RAD).max(0.15);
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
