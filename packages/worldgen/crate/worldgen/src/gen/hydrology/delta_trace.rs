//! Tangential non-crossing sinuous delta distributary tracing (Nile / Mississippi style).
//! Every child arm starts strictly tangent to its parent's end heading and curves smoothly into
//! its fan direction — eliminating all 90-degree perpendicular delta spurs and X-crossings.

use super::terrain_surface::HydroSurface;
use crate::gen::spline::Point2D;

/// Traces a single organically curving delta distributary starting strictly along `start_heading`
/// and bending gradually toward `target_angle`, avoiding X-intersections with `existing_arms`.
#[allow(clippy::too_many_arguments)]
pub fn trace_sinuous_distributary(
    surf: &HydroSurface<'_>,
    start: Point2D,
    start_heading: f64,
    target_angle: f64,
    ang_min: f64,
    ang_max: f64,
    max_len_m: f64,
    mouth_wid: i32,
    seek_shore: bool,
    existing_arms: &[Vec<Point2D>],
    salt: f64,
) -> (Vec<Point2D>, bool, Option<Point2D>, f64) {
    let step_m = (max_len_m / 26.0).clamp(240.0, 700.0);
    let max_steps = ((max_len_m * 3.20 / step_m).ceil() as usize).clamp(24, 150);
    let mut pts = Vec::with_capacity(max_steps + 3);
    pts.push(start);
    let mut cur = start;

    let soft_lo = ang_min.min(ang_max) - 0.36;
    let soft_hi = ang_min.max(ang_max) + 0.36;
    // Start STRICTLY tangent to `start_heading` (no instant 60-90 deg kink at bifurcations!)
    let mut heading = start_heading;
    let mut turn_rate = 0.0_f64;
    let mut reached_water = false;
    let mut shore_pt: Option<Point2D> = None;

    for s in 0..max_steps {
        let u = (s as f64 / max_steps as f64).clamp(0.0, 1.0);
        let rough = surf.bank_roughness(cur[0], cur[1], (max_len_m * 0.52).max(2600.0), salt);
        // Smoothly steer from parent tangent toward `target_angle` with organic fBm curvature drift.
        let desired_turn = angle_diff(target_angle, heading) * (if seek_shore { 0.14 + 0.10 * u } else { 0.16 });
        let fbm_turn = rough * 0.14;
        turn_rate = (turn_rate * 0.65 + (desired_turn + fbm_turn) * 0.35).clamp(-0.15, 0.15);
        heading += turn_rate;
        // Gently bias back inside the wide soft sector only after the initial tangential departure.
        if s >= 3 {
            if heading < soft_lo {
                heading += (soft_lo - heading) * 0.35;
            } else if heading > soft_hi {
                heading -= (heading - soft_hi) * 0.35;
            }
        }

        let mut cand = surf.offset_m(cur, heading.cos() * step_m, heading.sin() * step_m);
        if s >= 2 && crosses_existing(cur, cand, start, existing_arms) {
            let mut dodged = false;
            for delta in [0.18, -0.18, 0.34, -0.34] {
                let try_h = heading + delta;
                let try_p = surf.offset_m(cur, try_h.cos() * step_m, try_h.sin() * step_m);
                if !crosses_existing(cur, try_p, start, existing_arms) {
                    heading = try_h;
                    cand = try_p;
                    dodged = true;
                    break;
                }
            }
            if !dodged {
                break;
            }
        }

        let c_cell = surf.nearest_cell(cand[0], cand[1], 0);
        let wb = surf.state.cells.waterbody_id[c_cell];
        if wb == mouth_wid || (mouth_wid == 0 && (surf.state.cells.elevation_meters[c_cell] as f64) < 0.0) {
            if let Some((shore, _, _)) = surf.find_coastline_crossing(cur, cand, mouth_wid) {
                pts.push(shore);
                pts.push(surf.offset_m(shore, heading.cos() * 260.0, heading.sin() * 260.0));
                shore_pt = Some(shore);
            } else {
                pts.push(cand);
                shore_pt = Some(cand);
            }
            reached_water = true;
            break;
        }
        if !surf.is_dry_land(cand[0], cand[1], c_cell) {
            break;
        }
        pts.push(cand);
        cur = cand;
        if !seek_shore && (s + 1) as f64 * step_m >= max_len_m {
            break;
        }
    }

    let smooth_end = if reached_water { pts.len().saturating_sub(2) } else { pts.len().saturating_sub(1) };
    if smooth_end >= 3 {
        for _ in 0..2 {
            let prev = pts.clone();
            for i in 1..smooth_end {
                let c = [
                    0.25 * prev[i - 1][0] + 0.50 * prev[i][0] + 0.25 * prev[i + 1][0],
                    0.25 * prev[i - 1][1] + 0.50 * prev[i][1] + 0.25 * prev[i + 1][1],
                ];
                if surf.is_dry_land(c[0], c[1], surf.nearest_cell(c[0], c[1], 0)) {
                    pts[i] = c;
                }
            }
        }
    }
    (pts, reached_water, shore_pt, heading)
}

fn crosses_existing(a: Point2D, b: Point2D, shared_start: Point2D, existing_arms: &[Vec<Point2D>]) -> bool {
    for arm in existing_arms {
        for w in arm.windows(2) {
            let c = w[0];
            let d = w[1];
            if (c[0] - shared_start[0]).abs() + (c[1] - shared_start[1]).abs() < 1e-6
                || (d[0] - shared_start[0]).abs() + (d[1] - shared_start[1]).abs() < 1e-6
            {
                continue;
            }
            if segs_intersect(a, b, c, d) {
                return true;
            }
        }
    }
    false
}

#[inline]
fn segs_intersect(a: Point2D, b: Point2D, c: Point2D, d: Point2D) -> bool {
    let ccw = |p: Point2D, q: Point2D, r: Point2D| (r[1] - p[1]) * (q[0] - p[0]) > (q[1] - p[1]) * (r[0] - p[0]);
    ccw(a, c, d) != ccw(b, c, d) && ccw(a, b, c) != ccw(a, b, d)
}

#[inline]
fn angle_diff(target: f64, current: f64) -> f64 {
    let mut d = target - current;
    while d > std::f64::consts::PI {
        d -= std::f64::consts::TAU;
    }
    while d < -std::f64::consts::PI {
        d += std::f64::consts::TAU;
    }
    d
}
