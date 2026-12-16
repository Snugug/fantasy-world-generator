//! Ocean-safe visibility shortcutting, self-intersection alpha-loop pruning, and offshore
//! hairpin elimination (`> 88°`) for maritime sea lanes and river-to-sea estuary connectors.

use super::land_clearance_at::DEG_TO_RAD;
use super::sea_smooth::turn_angle_deg;
use super::segment_stays_ocean::segment_stays_ocean;
use crate::core::WorldState;
use crate::gen::spline::Point2D;

/// Exact 2D proper segment intersection returning `(t, intersection_point)` on `a -> b`.
fn seg_intersect_pt(a: Point2D, b: Point2D, c: Point2D, d: Point2D) -> Option<Point2D> {
    let rx = b[0] - a[0];
    let ry = b[1] - a[1];
    let sx = d[0] - c[0];
    let sy = d[1] - c[1];
    let denom = rx * sy - ry * sx;
    if denom.abs() <= 1e-13 {
        return None;
    }
    let qpx = c[0] - a[0];
    let qpy = c[1] - a[1];
    let t = (qpx * sy - qpy * sx) / denom;
    let u = (qpx * ry - qpy * rx) / denom;
    if t > 1e-6 && t < 1.0 - 1e-6 && u > 1e-6 && u < 1.0 - 1e-6 {
        Some([((a[0] + rx * t) as f32 as f64), ((a[1] + ry * t) as f32 as f64)])
    } else {
        None
    }
}

#[inline]
fn segs_cross_f32(a: Point2D, b: Point2D, c: Point2D, d: Point2D) -> bool {
    let qa = [a[0] as f32 as f64, a[1] as f32 as f64];
    let qb = [b[0] as f32 as f64, b[1] as f32 as f64];
    let qc = [c[0] as f32 as f64, c[1] as f32 as f64];
    let qd = [d[0] as f32 as f64, d[1] as f32 as f64];
    let o = |p: Point2D, q: Point2D, r: Point2D| (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    let o1 = o(qa, qb, qc);
    let o2 = o(qa, qb, qd);
    let o3 = o(qc, qd, qa);
    let o4 = o(qc, qd, qb);
    ((o1 > 0.0 && o2 < 0.0) || (o1 < 0.0 && o2 > 0.0)) && ((o3 > 0.0 && o4 < 0.0) || (o3 < 0.0 && o4 > 0.0))
}

/// Collapses redundant Voronoi detour loops & sharp zigzag anchors via ocean-safe visibility shortcuts.
pub(super) fn shortcut_ocean_anchors(state: &WorldState, pts: &mut Vec<Point2D>, hints: &mut Vec<usize>) {
    if pts.len() < 4 {
        return;
    }
    let mut out_pts: Vec<Point2D> = Vec::with_capacity(pts.len());
    let mut out_hints: Vec<usize> = Vec::with_capacity(hints.len());
    let mut i = 0usize;
    let n = pts.len();
    out_pts.push(pts[0]);
    out_hints.push(hints[0]);

    while i + 1 < n {
        let mut best_j = i + 1;
        let max_j = (i + 8).min(n - 1);
        for j in (i + 2..=max_j).rev() {
            // Only shortcut when the intermediate span has a sharp > 68 deg kink or > 20% detour!
            let mut has_kink = false;
            let mut arc = 0.0_f64;
            for k in i..j {
                arc += crate::math::len2(pts[k + 1][0] - pts[k][0], pts[k + 1][1] - pts[k][1]);
                if k > i && turn_angle_deg(pts[k - 1], pts[k], pts[k + 1]) > 68.0 {
                    has_kink = true;
                }
            }
            let chord = crate::math::len2(pts[j][0] - pts[i][0], pts[j][1] - pts[i][1]);
            if !has_kink && chord >= arc * 0.82 {
                continue;
            }
            if segment_stays_ocean(state, pts[i], pts[j], hints[i]) {
                best_j = j;
                break;
            }
        }
        out_pts.push(pts[best_j]);
        out_hints.push(hints[best_j]);
        i = best_j;
    }
    *pts = out_pts;
    *hints = out_hints;
}

/// Removes ALL segment-segment self-intersections (offshore alpha-loops) on a sea polyline while
/// verifying every replacement segment stays in drawn ocean.
pub(super) fn prune_sea_self_crossings(state: &WorldState, pts: &mut Vec<Point2D>, hints: &mut Vec<usize>) -> bool {
    let mut any_pruned = false;
    for _guard in 0..24 {
        let n = pts.len();
        if n < 4 {
            break;
        }
        let mut found: Option<(usize, usize, Option<Point2D>)> = None;
        'outer: for i in 0..n - 3 {
            let ax0 = pts[i][0].min(pts[i + 1][0]);
            let ax1 = pts[i][0].max(pts[i + 1][0]);
            let ay0 = pts[i][1].min(pts[i + 1][1]);
            let ay1 = pts[i][1].max(pts[i + 1][1]);
            for j in (i + 2)..n - 1 {
                if pts[j][0].max(pts[j + 1][0]) < ax0
                    || pts[j][0].min(pts[j + 1][0]) > ax1
                    || pts[j][1].max(pts[j + 1][1]) < ay0
                    || pts[j][1].min(pts[j + 1][1]) > ay1
                {
                    continue;
                }
                if segs_cross_f32(pts[i], pts[i + 1], pts[j], pts[j + 1]) {
                    let ip = seg_intersect_pt(pts[i], pts[i + 1], pts[j], pts[j + 1]);
                    found = Some((i, j, ip));
                    break 'outer;
                }
            }
        }
        let Some((i, j, ip_opt)) = found else { break };
        any_pruned = true;
        if let Some(ip) = ip_opt {
            if segment_stays_ocean(state, pts[i], ip, hints[i])
                && segment_stays_ocean(state, ip, pts[j + 1], hints[j + 1])
            {
                let h = hints[i];
                pts.splice((i + 1)..=j, [ip]);
                hints.splice((i + 1)..=j, [h]);
                continue;
            }
        }
        if segment_stays_ocean(state, pts[i], pts[j + 1], hints[i]) {
            pts.drain((i + 1)..=j);
            hints.drain((i + 1)..=j);
            continue;
        }
        // Fallback: excise loop directly between `i` and `j+1` (or step ±1 outward if ocean-safe).
        let mut bridged = false;
        for (lo, hi) in [
            (i.saturating_sub(1), (j + 1).min(n - 1)),
            (i, (j + 2).min(n - 1)),
            (i.saturating_sub(1), (j + 2).min(n - 1)),
        ] {
            if hi > lo + 1 && segment_stays_ocean(state, pts[lo], pts[hi], hints[lo]) {
                pts.drain((lo + 1)..hi);
                hints.drain((lo + 1)..hi);
                bridged = true;
                break;
            }
        }
        if !bridged {
            pts.drain((i + 1)..=j);
            hints.drain((i + 1)..=j);
        }
    }
    any_pruned
}

/// Eliminates any interior offshore hairpin (`turn_angle_deg > max_deg`, e.g. `88°`) via ocean-safe
/// multi-step shortcutting, vertex removal, inward pull, or angle-reducing corner beveling,
/// strictly capping vertex count to prevent exponential growth, then re-checks for zero self-crossings.
pub(super) fn eliminate_offshore_hairpins(
    state: &WorldState,
    pts: &mut Vec<Point2D>,
    hints: &mut Vec<usize>,
    max_deg: f64,
) -> bool {
    let mut changed_any = false;
    let max_pts = (pts.len() * 2 + 32).min(480);
    for _pass in 0..8 {
        if pts.len() < 3 {
            break;
        }
        let mut changed = false;
        let mut i = 1usize;
        while i + 1 < pts.len() {
            let a = pts[i - 1];
            let b = pts[i];
            let c = pts[i + 1];
            let ang = turn_angle_deg(a, b, c);
            if ang <= max_deg {
                i += 1;
                continue;
            }
            // 1. Direct deletion if `a -> c` stays in ocean.
            if segment_stays_ocean(state, a, c, hints[i - 1]) {
                pts.remove(i);
                hints.remove(i);
                changed = true;
                changed_any = true;
                if i > 1 {
                    i -= 1;
                }
                continue;
            }
            // 1b. Collapse 2- or 3-vertex offshore bounce/detour around `i` when ocean-safe.
            let mut collapsed = false;
            let n_cur = pts.len();
            for (lo, hi) in [
                (i.saturating_sub(2), i + 1),
                (i - 1, (i + 2).min(n_cur - 1)),
                (i.saturating_sub(2), (i + 2).min(n_cur - 1)),
                (i.saturating_sub(3), (i + 3).min(n_cur - 1)),
            ] {
                if hi > lo + 1 && segment_stays_ocean(state, pts[lo], pts[hi], hints[lo]) {
                    pts.drain((lo + 1)..hi);
                    hints.drain((lo + 1)..hi);
                    changed = true;
                    changed_any = true;
                    i = lo.max(1);
                    collapsed = true;
                    break;
                }
            }
            if collapsed {
                continue;
            }
            // 2. Pull `b` toward chord midpoint `0.5*(a + c)`.
            let mid = [0.5 * (a[0] + c[0]), 0.5 * (a[1] + c[1])];
            let mut fixed = false;
            for &w in &[0.85_f64, 0.65, 0.45, 0.25] {
                let cand = [((b[0] * (1.0 - w) + mid[0] * w) as f32 as f64), ((b[1] * (1.0 - w) + mid[1] * w) as f32 as f64)];
                if turn_angle_deg(a, cand, c) < ang - 5.0
                    && segment_stays_ocean(state, a, cand, hints[i - 1])
                    && segment_stays_ocean(state, cand, c, hints[i + 1])
                {
                    pts[i] = cand;
                    changed = true;
                    changed_any = true;
                    fixed = true;
                    break;
                }
            }
            if fixed {
                i += 1;
                continue;
            }
            // 3. Isosceles equal-length bevel `(q, r)` ONLY when it strictly reduces BOTH turn angles.
            if pts.len() < max_pts {
                let cos_lat = f64::cos(b[1] * DEG_TO_RAD).max(0.15);
                let la = crate::math::len2((a[0] - b[0]) * cos_lat, a[1] - b[1]);
                let lb = crate::math::len2((c[0] - b[0]) * cos_lat, c[1] - b[1]);
                let min_l = la.min(lb);
                if min_l > 1e-6 {
                    for &frac in &[0.40_f64, 0.28, 0.16] {
                        let fa = (min_l * frac / la).min(0.45);
                        let fb = (min_l * frac / lb).min(0.45);
                        let q = [((b[0] + (a[0] - b[0]) * fa) as f32 as f64), ((b[1] + (a[1] - b[1]) * fa) as f32 as f64)];
                        let r = [((b[0] + (c[0] - b[0]) * fb) as f32 as f64), ((b[1] + (c[1] - b[1]) * fb) as f32 as f64)];
                        if crate::math::len2(q[0] - r[0], q[1] - r[1]) < 1e-6 {
                            continue;
                        }
                        let ang_q = turn_angle_deg(a, q, r);
                        let ang_r = turn_angle_deg(q, r, c);
                        if ang_q < ang - 6.0
                            && ang_r < ang - 6.0
                            && segment_stays_ocean(state, a, q, hints[i - 1])
                            && segment_stays_ocean(state, q, r, hints[i])
                            && segment_stays_ocean(state, r, c, hints[i + 1])
                        {
                            let h = hints[i];
                            pts[i] = q;
                            pts.insert(i + 1, r);
                            hints.insert(i + 1, h);
                            changed = true;
                            changed_any = true;
                            i += 1;
                            break;
                        }
                    }
                }
            }
            i += 1;
        }
        if prune_sea_self_crossings(state, pts, hints) {
            changed = true;
            changed_any = true;
        }
        if !changed {
            break;
        }
    }
    changed_any
}
