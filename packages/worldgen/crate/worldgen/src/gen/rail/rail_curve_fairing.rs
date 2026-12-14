//! Dry-preserving curvature fairing for macro rail polylines after hydrographic deflection,
//! eliminating sharp bank-projection elbows, backtrack spikes, tunnel-portal kinks, and coastal
//! zigzags via arc-length quadratic Bézier rounding (`R >= 180 m`).

use super::rail_bridge_spans::seg_has_any_water;
use super::rail_hydro_deflect::{push_pt_tun, DEG_TO_RAD, RAIL_MIN_BRIDGE_W_M};
use crate::gen::det_geo::haversine_meters;
use crate::gen::det_math::det_cos;
use crate::gen::polities::rendered_dry_land_index::RenderedDryLandIndex;
use crate::gen::road_graph::lake_dry_index::LakePolygonIndex;
use crate::gen::road_graph::river_crossing_index::RiverCrossingIndex;
use crate::gen::spline::Point2D;
use fmg_js::fround;

fn turn_deg_geo(a: Point2D, b: Point2D, c: Point2D) -> f64 {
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
    ((v1x * v2x + v1y * v2y) / (l1 * l2)).clamp(-1.0, 1.0).acos().to_degrees()
}

fn seg_ocean_or_lake(
    dry_idx: &RenderedDryLandIndex,
    lake_idx: &LakePolygonIndex,
    a: Point2D,
    b: Point2D,
    r: f64,
) -> bool {
    if !dry_idx.bbox_may_have_water(a, b) {
        return false;
    }
    let has_lake = lake_idx.bbox_hits_any_lake(a, b);
    let len_m = haversine_meters(a[0], a[1], b[0], b[1], r);
    let steps = ((len_m / 20.0).ceil() as usize).clamp(2, 48);
    for s in 0..=steps {
        let t = s as f64 / steps as f64;
        let px = a[0] + (b[0] - a[0]) * t;
        let py = a[1] + (b[1] - a[1]) * t;
        if !dry_idx.is_land_not_ocean_or_lake(px, py) || (has_lake && lake_idx.point_in_any_lake(px, py)) {
            return true;
        }
    }
    false
}

fn seg_river_wet_m(idx: &RiverCrossingIndex, a: Point2D, b: Point2D, r: f64) -> f64 {
    if !idx.seg_bbox_hits_hydro(a, b, 0.0, RAIL_MIN_BRIDGE_W_M) {
        return 0.0;
    }
    let len_m = haversine_meters(a[0], a[1], b[0], b[1], r);
    let steps = ((len_m / 18.0).ceil() as usize).clamp(2, 64);
    let mut wet = 0usize;
    for s in 0..=steps {
        let t = s as f64 / steps as f64;
        if idx.query_river_water(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, 0.0, RAIL_MIN_BRIDGE_W_M).is_some() {
            wet += 1;
        }
    }
    len_m * (wet as f64 / (steps + 1) as f64)
}

fn chord_fair_ok(
    idx: &RiverCrossingIndex,
    dry_idx: &RenderedDryLandIndex,
    lake_idx: &LakePolygonIndex,
    a: Point2D,
    b: Point2D,
    allow_bridge: bool,
    r: f64,
) -> bool {
    if seg_ocean_or_lake(dry_idx, lake_idx, a, b, r) {
        return false;
    }
    if !allow_bridge {
        return !seg_has_any_water(idx, dry_idx, lake_idx, a, b, r);
    }
    seg_river_wet_m(idx, a, b, r) <= 135.0
}

fn cum_geo_m(pts: &[Point2D], r: f64) -> Vec<f64> {
    let mut cum = Vec::with_capacity(pts.len());
    cum.push(0.0);
    for w in pts.windows(2) {
        cum.push(cum.last().copied().unwrap_or(0.0) + haversine_meters(w[0][0], w[0][1], w[1][0], w[1][1], r));
    }
    cum
}

fn sample_geo_at(pts: &[Point2D], cum: &[f64], s: f64) -> (Point2D, usize) {
    let target = s.clamp(0.0, *cum.last().unwrap_or(&0.0));
    let mut seg = 0usize;
    while seg + 1 < cum.len() - 1 && cum[seg + 1] < target {
        seg += 1;
    }
    let s0 = cum[seg];
    let s1 = cum[seg + 1];
    let t = if s1 > s0 + 1e-9 { ((target - s0) / (s1 - s0)).clamp(0.0, 1.0) } else { 0.0 };
    let a = pts[seg];
    let b = pts[seg + 1];
    ([fround(a[0] + (b[0] - a[0]) * t), fround(a[1] + (b[1] - a[1]) * t)], seg)
}

fn max_turn_30m_geo(pts: &[Point2D], r: f64) -> f64 {
    let n = pts.len();
    if n < 3 {
        return 0.0;
    }
    let cum = cum_geo_m(pts, r);
    let total = *cum.last().unwrap_or(&0.0);
    let mut best = 0.0f64;
    for i in 1..n - 1 {
        best = best.max(turn_deg_geo(pts[i - 1], pts[i], pts[i + 1]));
        if cum[i] > 30.0 && total - cum[i] > 30.0 {
            let (pb, _) = sample_geo_at(pts, &cum, cum[i] - 30.0);
            let (pf, _) = sample_geo_at(pts, &cum, cum[i] + 30.0);
            best = best.max(turn_deg_geo(pb, pts[i], pf));
        }
    }
    best
}

/// Replaces sharp corners (`> 13.5°` per-vertex or over `30 m`, i.e., `R < 127 m`) using
/// constant-curvature circular-arc cubic Bézier fillets (`R >= 220 m`), skipping any cliff-blocked
/// corner so every other sharp bend along the entire macro route still gets faired cleanly.
fn bezier_round_sharp_corners(
    idx: &RiverCrossingIndex,
    dry_idx: &RenderedDryLandIndex,
    lake_idx: &LakePolygonIndex,
    mut pts: Vec<Point2D>,
    mut seg_tun: Vec<bool>,
    r: f64,
) -> (Vec<Point2D>, Vec<bool>) {
    let mut skipped: Vec<Point2D> = Vec::new();
    for _pass in 0..160 {
        let n = pts.len();
        if n < 3 {
            break;
        }
        let cum = cum_geo_m(&pts, r);
        let total = *cum.last().unwrap_or(&0.0);
        let mut worst: Option<(usize, f64)> = None;
        for i in 1..n - 1 {
            if skipped.iter().any(|sp| (sp[0] - pts[i][0]).abs() < 1e-5 && (sp[1] - pts[i][1]).abs() < 1e-5) {
                continue;
            }
            let mut ang = turn_deg_geo(pts[i - 1], pts[i], pts[i + 1]);
            if cum[i] > 30.0 && total - cum[i] > 30.0 {
                let (pb, _) = sample_geo_at(&pts, &cum, cum[i] - 30.0);
                let (pf, _) = sample_geo_at(&pts, &cum, cum[i] + 30.0);
                ang = ang.max(turn_deg_geo(pb, pts[i], pf));
            }
            if ang > 13.5 && worst.is_none_or(|(_, wa)| ang > wa) {
                worst = Some((i, ang));
            }
        }
        let Some((ci, ang)) = worst else { break };
        let s_center = cum[ci];
        let max_cut = (s_center * 0.88).min((total - s_center) * 0.88);
        let half = (ang.to_radians() * 0.5).clamp(0.05, 1.48);
        let ideal_cut = (250.0 * half.tan()).clamp(150.0, 560.0);
        let handle_frac = ((4.0 / 3.0) * (half * 0.5).tan() / half.tan()).clamp(0.24, 0.68);
        let cuts = [ideal_cut, ideal_cut * 0.72, ideal_cut * 0.50, 120.0, 75.0, 45.0];
        let mut replaced = false;
        'cuts: for &want_cut in &cuts {
            let cut = want_cut.min(max_cut);
            if cut < 18.0 {
                continue;
            }
            let s_lo = s_center - cut;
            let s_hi = s_center + cut;
            let (p_lo, lo_seg) = sample_geo_at(&pts, &cum, s_lo);
            let (p_hi, hi_seg) = sample_geo_at(&pts, &cum, s_hi);
            let all_tun = (lo_seg..=hi_seg.min(seg_tun.len().saturating_sub(1))).all(|k| seg_tun[k]);
            let any_wet = (lo_seg..=hi_seg.min(seg_tun.len().saturating_sub(1)))
                .any(|k| seg_has_any_water(idx, dry_idx, lake_idx, pts[k], pts[k + 1], r));
            let allow_br = any_wet || ang > 30.0;
            let arc_steps = ((cut * 2.0 / 26.0).ceil() as usize).clamp(6, 22);
            let mid_chord = [(p_lo[0] + p_hi[0]) * 0.5, (p_lo[1] + p_hi[1]) * 0.5];
            for &apex_scale in &[1.0_f64, 0.55, 0.25, 1.30] {
                let ctrl = [
                    mid_chord[0] + (pts[ci][0] - mid_chord[0]) * apex_scale,
                    mid_chord[1] + (pts[ci][1] - mid_chord[1]) * apex_scale,
                ];
                let c1 = [p_lo[0] + (ctrl[0] - p_lo[0]) * handle_frac, p_lo[1] + (ctrl[1] - p_lo[1]) * handle_frac];
                let c2 = [p_hi[0] + (ctrl[0] - p_hi[0]) * handle_frac, p_hi[1] + (ctrl[1] - p_hi[1]) * handle_frac];
                let mut arc: Vec<Point2D> = Vec::with_capacity(arc_steps + 1);
                for k in 0..=arc_steps {
                    let t = k as f64 / arc_steps as f64;
                    let omt = 1.0 - t;
                    let x = fround(
                        omt * omt * omt * p_lo[0]
                            + 3.0 * omt * omt * t * c1[0]
                            + 3.0 * omt * t * t * c2[0]
                            + t * t * t * p_hi[0],
                    );
                    let y = fround(
                        omt * omt * omt * p_lo[1]
                            + 3.0 * omt * omt * t * c1[1]
                            + 3.0 * omt * t * t * c2[1]
                            + t * t * t * p_hi[1],
                    );
                    arc.push([x, y]);
                }
                let ok = all_tun
                    || arc.windows(2).all(|w| chord_fair_ok(idx, dry_idx, lake_idx, w[0], w[1], allow_br, r));
                if !ok {
                    continue;
                }
                // Verify the replacement actually reduces peak curvature (prevents re-smoothing loops).
                let mut check_arc = Vec::with_capacity(arc.len() + 2);
                if lo_seg < pts.len() {
                    check_arc.push(pts[lo_seg]);
                }
                check_arc.extend_from_slice(&arc);
                if hi_seg + 1 < pts.len() {
                    check_arc.push(pts[hi_seg + 1]);
                }
                let after_ang = max_turn_30m_geo(&check_arc, r);
                if after_ang >= ang - 1.5 {
                    continue;
                }
                let mut next_pts: Vec<Point2D> = Vec::with_capacity(n + arc.len());
                let mut next_tun: Vec<bool> = Vec::with_capacity(seg_tun.len() + arc.len());
                for k in 0..=lo_seg {
                    push_pt_tun(&mut next_pts, &mut next_tun, pts[k], if k > 0 { seg_tun[k - 1] } else { false });
                }
                let t_lo = seg_tun[lo_seg];
                let t_hi = seg_tun[hi_seg.min(seg_tun.len() - 1)];
                push_pt_tun(&mut next_pts, &mut next_tun, arc[0], t_lo);
                for (ai, &ap) in arc.iter().enumerate().skip(1) {
                    let seg_is_tun = if all_tun {
                        true
                    } else if t_lo != t_hi {
                        if ai * 2 <= arc.len() { t_lo } else { t_hi }
                    } else {
                        false
                    };
                    push_pt_tun(&mut next_pts, &mut next_tun, ap, seg_is_tun);
                }
                for k in (hi_seg + 1)..n {
                    push_pt_tun(&mut next_pts, &mut next_tun, pts[k], seg_tun[k - 1]);
                }
                pts = next_pts;
                seg_tun = next_tun;
                if after_ang > 13.5 {
                    // Constrained by water to a smaller cut; mark arc midpoint skipped so other corners get faired.
                    skipped.push(arc[arc.len() / 2]);
                }
                replaced = true;
                break 'cuts;
            }
        }
        if !replaced {
            skipped.push(pts[ci]);
        }
    }
    (pts, seg_tun)
}

/// Fairs sharp elbows, backtrack spikes, and riverbank zigzags left by hydrographic deflection
/// while keeping ocean/lake dry and never moving endpoints or breaking tunnel flags.
pub(super) fn fair_macro_rail_curves(
    idx: &RiverCrossingIndex,
    dry_idx: &RenderedDryLandIndex,
    lake_idx: &LakePolygonIndex,
    mut pts: Vec<Point2D>,
    mut seg_tun: Vec<bool>,
    r: f64,
) -> (Vec<Point2D>, Vec<bool>) {
    if pts.len() < 4 {
        return (pts, seg_tun);
    }

    // 1. Collapse extreme backtrack spikes & sharp dry zigzags (> 26 deg) via chords.
    for _pass in 0..48 {
        let mut collapsed = false;
        let n = pts.len();
        let mut i = 1usize;
        while i + 1 < n {
            if seg_tun[i - 1] || seg_tun[i] {
                i += 1;
                continue;
            }
            let ang = turn_deg_geo(pts[i - 1], pts[i], pts[i + 1]);
            if ang <= 26.0 {
                i += 1;
                continue;
            }
            let severe = ang > 40.0;
            let mut best: Option<(usize, usize)> = None;
            'search: for span in (2..=14usize).rev() {
                for back in 1..span {
                    let fwd = span - back;
                    if i < back || i + fwd >= n {
                        continue;
                    }
                    let lo = i - back;
                    let hi = i + fwd;
                    if (lo..hi).any(|k| seg_tun[k]) {
                        continue;
                    }
                    if haversine_meters(pts[lo][0], pts[lo][1], pts[hi][0], pts[hi][1], r) > 1_400.0 {
                        continue;
                    }
                    if chord_fair_ok(idx, dry_idx, lake_idx, pts[lo], pts[hi], severe, r) {
                        best = Some((lo, hi));
                        break 'search;
                    }
                }
            }
            if let Some((lo, hi)) = best {
                let mut next_pts = Vec::with_capacity(n);
                let mut next_tun = Vec::with_capacity(seg_tun.len());
                for k in 0..=lo {
                    push_pt_tun(&mut next_pts, &mut next_tun, pts[k], if k > 0 { seg_tun[k - 1] } else { false });
                }
                push_pt_tun(&mut next_pts, &mut next_tun, pts[hi], false);
                for k in (hi + 1)..n {
                    push_pt_tun(&mut next_pts, &mut next_tun, pts[k], seg_tun[k - 1]);
                }
                pts = next_pts;
                seg_tun = next_tun;
                collapsed = true;
                break;
            }
            i += 1;
        }
        if !collapsed {
            break;
        }
    }

    // 2. Arc-length quadratic Bézier rounding (`cut = 240..45 m`) across dense vertices & portals.
    (pts, seg_tun) = bezier_round_sharp_corners(idx, dry_idx, lake_idx, pts, seg_tun, r);
    (pts, seg_tun)
}
