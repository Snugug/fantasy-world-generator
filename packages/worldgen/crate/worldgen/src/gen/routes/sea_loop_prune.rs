//! Ocean-safe visibility shortcutting and self-intersection alpha-loop pruning for maritime sea
//! lanes and river-to-sea estuary connectors.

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

/// The first pair of non-adjacent segments `(i, j)` that cross, with their intersection point.
fn find_first_self_crossing(pts: &[Point2D]) -> Option<(usize, usize, Option<Point2D>)> {
    let n = pts.len();
    for i in 0..n - 3 {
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
                return Some((i, j, ip));
            }
        }
    }
    None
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
        let Some((i, j, ip_opt)) = find_first_self_crossing(pts) else { break };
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
