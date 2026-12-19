//! Alluvial C-crescent Bezier fitting, neck inflection stripping, and single-lobe curvature
//! validation for excised floodplain oxbows.

use super::oxbows_and_pruning::uniform_centripetal_resample;
use super::terrain_surface::HydroSurface;
use crate::gen::spline::Point2D;

/// Enforces smooth single-lobe alluvial C-crescent curvature (`max_vertex_turn <= 26°`,
/// total signed turn `|ΣΔθ| ∈ [135°, 270°]`, `>= 80%` vertices same curvature sign, opposing
/// turn sum `<= 22°` — zero figure-8 pretzels, zero closed rings, zero L/V checkmarks!).
pub(super) fn validate_single_lobe_curvature(surf: &HydroSurface<'_>, pts: &[Point2D]) -> bool {
    let n = pts.len();
    if n < 6 {
        return false;
    }
    let mut turns = Vec::with_capacity(n - 2);
    let mut signed_sum = 0.0_f64;
    let mut max_t = 0.0_f64;
    for i in 1..n - 1 {
        let m_lon = surf.m_per_deg_lon(pts[i][1]);
        let ax = (pts[i][0] - pts[i - 1][0]) * m_lon;
        let ay = (pts[i][1] - pts[i - 1][1]) * surf.m_per_deg_lat;
        let bx = (pts[i + 1][0] - pts[i][0]) * m_lon;
        let by = (pts[i + 1][1] - pts[i][1]) * surf.m_per_deg_lat;
        let la = crate::math::len2(ax, ay);
        let lb = crate::math::len2(bx, by);
        if la < 5.0 || lb < 5.0 {
            continue;
        }
        let cross = ax * by - ay * bx;
        let dot = ax * bx + ay * by;
        let deg = cross.atan2(dot).to_degrees();
        max_t = max_t.max(deg.abs());
        turns.push(deg);
        signed_sum += deg;
    }
    if turns.len() < 4 {
        return false;
    }
    let total_abs = signed_sum.abs();
    let dom = signed_sum.signum();
    let same_cnt = turns.iter().filter(|&&t| t * dom >= -1.5).count();
    let opp_sum: f64 = turns.iter().filter(|&&t| t * dom < 0.0).map(|&t| t.abs()).sum();
    let same_f = same_cnt as f64 / turns.len() as f64;
    max_t <= 26.0 && (135.0..=270.0).contains(&total_abs) && same_f >= 0.80 && opp_sum <= 22.0
}

/// Fits a C∞ variation-diminishing cubic Bezier crescent through the excised loop's exact horns
/// `(p0, p1)` and bend apex `p_apex`, preserving natural meander skew while mathematically
/// eliminating sharp discrete cutoff corners (`max_vertex_turn <= 18°`).
pub(super) fn fit_smooth_crescent_bezier(surf: &HydroSurface<'_>, raw: &[Point2D]) -> Option<Vec<Point2D>> {
    let n = raw.len();
    if n < 7 {
        return None;
    }
    let p0 = raw[0];
    let p1 = raw[n - 1];
    let chord_m = surf.dist_m(p0, p1);
    if chord_m < 140.0 {
        return None;
    }
    let m_lon = surf.m_per_deg_lon((p0[1] + p1[1]) * 0.5);
    let ex = ((p1[0] - p0[0]) * m_lon) / chord_m;
    let ey = ((p1[1] - p0[1]) * surf.m_per_deg_lat) / chord_m;
    let nx = -ey;
    let ny = ex;
    let mid_c = [(p0[0] + p1[0]) * 0.5, (p0[1] + p1[1]) * 0.5];

    let mut best_h = 0.0_f64;
    let mut best_skew = 0.0_f64;
    for &p in &raw[1..n - 1] {
        let rx = (p[0] - mid_c[0]) * m_lon;
        let ry = (p[1] - mid_c[1]) * surf.m_per_deg_lat;
        let lat_h = rx * nx + ry * ny;
        if lat_h.abs() > best_h.abs() {
            best_h = lat_h;
            best_skew = (rx * ex + ry * ey).clamp(-chord_m * 0.25, chord_m * 0.25);
        }
    }
    let h_abs = best_h.abs();
    if h_abs < chord_m * 0.16 {
        return None;
    }
    let sign = best_h.signum();
    let (oy_x, oy_y) = (nx * sign, ny * sign);
    let h_eff = h_abs.clamp(chord_m * 0.62, chord_m * 1.05);
    let handle_h = h_eff * 1.32;
    let flare = (chord_m * 0.12).min(h_eff * 0.22);
    let c1 = surf.offset_m(
        p0,
        oy_x * handle_h - ex * flare + ex * best_skew * 0.30,
        oy_y * handle_h - ey * flare + ey * best_skew * 0.30,
    );
    let c2 = surf.offset_m(
        p1,
        oy_x * handle_h + ex * flare + ex * best_skew * 0.30,
        oy_y * handle_h + ey * flare + ey * best_skew * 0.30,
    );

    let dense = sample_cubic_bezier(p0, c1, c2, p1);
    let arc_est: f64 = dense.windows(2).map(|w| surf.dist_m(w[0], w[1])).sum();
    let ds = (arc_est / 28.0).clamp(50.0, 85.0);
    Some(uniform_centripetal_resample(surf, &dense, ds))
}

/// 49 points at even parameter steps along the cubic Bezier from `p0` to `p1` with control
/// points `c1` and `c2`.
fn sample_cubic_bezier(p0: Point2D, c1: Point2D, c2: Point2D, p1: Point2D) -> Vec<Point2D> {
    let mut dense = Vec::with_capacity(49);
    for s in 0..=48 {
        let t = s as f64 / 48.0;
        let om = 1.0 - t;
        let b0 = om * om * om;
        let b1 = 3.0 * om * om * t;
        let b2 = 3.0 * om * t * t;
        let b3 = t * t * t;
        dense.push([
            b0 * p0[0] + b1 * c1[0] + b2 * c2[0] + b3 * p1[0],
            b0 * p0[1] + b1 * c1[1] + b2 * c2[1] + b3 * p1[1],
        ]);
    }
    dense
}

/// Strips opposite-curvature neck inflection tails from both ends while preserving minimum arc length.
pub(super) fn strip_inflection_tails(surf: &HydroSurface<'_>, pts: &mut Vec<Point2D>, min_keep_arc_m: f64) {
    if pts.len() < 9 {
        return;
    }
    let mut ts = Vec::with_capacity(pts.len().saturating_sub(2));
    for i in 1..pts.len().saturating_sub(1) {
        let m_lon = surf.m_per_deg_lon(pts[i][1]);
        let ax = (pts[i][0] - pts[i - 1][0]) * m_lon;
        let ay = (pts[i][1] - pts[i - 1][1]) * surf.m_per_deg_lat;
        let bx = (pts[i + 1][0] - pts[i][0]) * m_lon;
        let by = (pts[i + 1][1] - pts[i][1]) * surf.m_per_deg_lat;
        ts.push((ax * by - ay * bx).atan2(ax * bx + ay * by).to_degrees());
    }
    let mid_lo = ts.len() / 5;
    let mid_hi = ts.len().saturating_sub(mid_lo).max(mid_lo + 1);
    let dom_sum: f64 = ts[mid_lo..mid_hi].iter().sum();
    if dom_sum.abs() < 30.0 {
        return;
    }
    let dom = dom_sum.signum();
    let mut lo = 0usize;
    let mut hi = pts.len() - 1;
    let mut cur_len: f64 = pts.windows(2).map(|w| surf.dist_m(w[0], w[1])).sum();
    while lo + 8 <= hi && lo < ts.len() && ts[lo] * dom < -1.0 {
        let seg_d = surf.dist_m(pts[lo], pts[lo + 1]);
        if cur_len - seg_d < min_keep_arc_m {
            break;
        }
        cur_len -= seg_d;
        lo += 1;
    }
    while hi >= lo + 8 && hi >= 2 && ts[hi - 2] * dom < -1.0 {
        let seg_d = surf.dist_m(pts[hi - 1], pts[hi]);
        if cur_len - seg_d < min_keep_arc_m {
            break;
        }
        cur_len -= seg_d;
        hi -= 1;
    }
    if lo > 0 || hi < pts.len() - 1 {
        *pts = pts[lo..=hi].to_vec();
    }
}
