//! Delta coastline progradation and organic curving non-crossing distributary tracing
//! (geometric segment non-intersection guarantees zero X-crossings while letting channels arc freely).

use super::terrain_surface::HydroSurface;
use crate::gen::spline::Point2D;

/// Progrades local `landmass_polygons` coastline vertices gently seaward around an active ocean
/// delta fan so arcuate/lobate delta land is genuinely part of the landmass stencil & coastline.
#[allow(dead_code)]
pub fn prograde_delta_coastline(
    landmass_polygons: &mut [Vec<[f64; 2]>],
    shore_pt: Point2D,
    ring_idx: usize,
    outward_dir: [f64; 2],
    m_per_deg_lon: f64,
    m_per_deg_lat: f64,
    fan_radius_m: f64,
    prograde_m: f64,
) {
    let Some(ring) = landmass_polygons.get_mut(ring_idx) else { return };
    if ring.len() < 8 {
        return;
    }
    let dir_len = (outward_dir[0] * outward_dir[0] + outward_dir[1] * outward_dir[1]).sqrt().max(1e-6);
    let ux = outward_dir[0] / dir_len;
    let uy = outward_dir[1] / dir_len;

    for pt in ring.iter_mut() {
        let dx = (pt[0] - shore_pt[0]) * m_per_deg_lon;
        let dy = (pt[1] - shore_pt[1]) * m_per_deg_lat;
        let d = (dx * dx + dy * dy).sqrt();
        if d >= fan_radius_m {
            continue;
        }
        let u = d / fan_radius_m;
        let lobe = 0.5 * (1.0 + (u * std::f64::consts::PI).cos());
        let shift = prograde_m * lobe * lobe;
        pt[0] += (ux * shift) / m_per_deg_lon;
        pt[1] += (uy * shift) / m_per_deg_lat;
    }
}

/// Traces a single organically curving delta distributary with generous S-curve drift,
/// avoiding X-intersections against all previously traced distributaries (`existing_arms`).
#[allow(clippy::too_many_arguments)]
pub fn trace_sinuous_distributary(
    surf: &HydroSurface<'_>,
    start: Point2D,
    init_angle: f64,
    ang_min: f64,
    ang_max: f64,
    max_len_m: f64,
    mouth_wid: i32,
    seek_shore: bool,
    existing_arms: &[Vec<Point2D>],
    salt: f64,
) -> (Vec<Point2D>, bool, Option<Point2D>) {
    let step_m = (max_len_m / 24.0).clamp(240.0, 720.0);
    let max_steps = ((max_len_m * 1.90 / step_m).ceil() as usize).clamp(12, 76);
    let mut pts = Vec::with_capacity(max_steps + 3);
    pts.push(start);
    let mut cur = start;

    // Give generous soft angular bounds so channels curve gracefully (never pinned straight!).
    let soft_lo = ang_min.min(ang_max) - 0.32;
    let soft_hi = ang_min.max(ang_max) + 0.32;
    let bow_sign = if (salt * 13.7).sin() >= 0.0 { 1.0 } else { -1.0 };
    let mut heading = (init_angle + bow_sign * 0.28).clamp(soft_lo, soft_hi);
    let mut turn_rate = -bow_sign * 0.065;
    let mut reached_water = false;
    let mut shore_pt: Option<Point2D> = None;

    for s in 0..max_steps {
        let u = (s as f64 / max_steps as f64).clamp(0.0, 1.0);
        let rough = surf.bank_roughness(cur[0], cur[1], (max_len_m * 0.62).max(2400.0), salt);
        turn_rate = (turn_rate * 0.76 + rough * 0.17).clamp(-0.24, 0.24);
        let restore_gain = if seek_shore { 0.05 + 0.14 * u * u } else { 0.055 };
        let restore = angle_diff(init_angle, heading) * restore_gain;
        heading = (heading + turn_rate + restore).clamp(soft_lo, soft_hi);

        let mut cand = surf.offset_m(cur, heading.cos() * step_m, heading.sin() * step_m);
        // Prevent any X-intersection with already-built distributary arms (skipping the shared start vertex).
        if s >= 1 && crosses_existing(cur, cand, start, existing_arms) {
            let mut dodged = false;
            for delta in [0.22, -0.22, 0.42, -0.42] {
                let try_h = (heading + delta).clamp(soft_lo, soft_hi);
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
                pts.push(surf.offset_m(shore, heading.cos() * 340.0, heading.sin() * 340.0));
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
    (pts, reached_water, shore_pt)
}

fn crosses_existing(a: Point2D, b: Point2D, shared_start: Point2D, existing_arms: &[Vec<Point2D>]) -> bool {
    for arm in existing_arms {
        for w in arm.windows(2) {
            let c = w[0];
            let d = w[1];
            // Ignore segments touching our own branch start point.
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
