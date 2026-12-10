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
            if let Some((shore, ring_idx, seg_idx)) = surf.find_coastline_crossing(cur, cand, mouth_wid) {
                pts.push(shore);
                // Orient short seaward overlap strictly outward along coast normal + heading, and ONLY
                // extend into open water (never slicing back into an adjacent land headland!).
                let mut ex = heading.cos();
                let mut ey = heading.sin();
                let rings: Option<&[Vec<[f64; 2]>]> = if mouth_wid == 0 {
                    Some(&surf.state.landmass_polygons)
                } else {
                    surf.state.waterbodies.iter().find(|w| w.id as i32 == mouth_wid).map(|w| w.polygon_rings.as_slice())
                };
                if let Some(ring) = rings.and_then(|rs| rs.get(ring_idx)) {
                    if ring.len() >= 3 {
                        let a = ring[seg_idx % ring.len()];
                        let b = ring[(seg_idx + 1) % ring.len()];
                        let m_lon = surf.m_per_deg_lon(shore[1]);
                        let cx = (b[0] - a[0]) * m_lon;
                        let cy = (b[1] - a[1]) * surf.m_per_deg_lat;
                        let cl = (cx * cx + cy * cy).sqrt().max(1.0);
                        let mut cnx = -cy / cl;
                        let mut cny = cx / cl;
                        if cnx * ex + cny * ey < 0.0 {
                            cnx = -cnx;
                            cny = -cny;
                        }
                        let bx = ex * 0.55 + cnx * 0.45;
                        let by = ey * 0.55 + cny * 0.45;
                        let bl = (bx * bx + by * by).sqrt().max(1e-6);
                        ex = bx / bl;
                        ey = by / bl;
                    }
                }
                let sea_ext = surf.offset_m(shore, ex * 240.0, ey * 240.0);
                let ext_cell = surf.nearest_cell(sea_ext[0], sea_ext[1], c_cell);
                if surf.state.cells.waterbody_id[ext_cell] == mouth_wid {
                    pts.push(sea_ext);
                }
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

/// Computes the exact shoreline mouth opening span for coastline clipping on a coastal delta arm.
pub fn compute_delta_opening_span(
    surf: &HydroSurface<'_>,
    arm_pts: &[Point2D],
    widths: &[f64],
    exact_shore: Option<Point2D>,
) -> Option<[[f64; 2]; 2]> {
    let len_pts = arm_pts.len();
    if len_pts < 2 {
        return None;
    }
    let shore_idx = len_pts - 2;
    let p_shore = exact_shore.unwrap_or(arm_pts[shore_idx]);
    let p_prev = arm_pts[shore_idx.saturating_sub(1)];
    let p_next = arm_pts[len_pts - 1];
    let dx = (p_next[0] - p_prev[0]) * surf.m_per_deg_lon(p_shore[1]);
    let dy = (p_next[1] - p_prev[1]) * surf.m_per_deg_lat;
    let dl = (dx * dx + dy * dy).sqrt().max(1.0);
    let nx = -dy / dl;
    let ny = dx / dl;
    let hw = (widths[shore_idx] * 1.18).max(95.0);
    Some([surf.offset_m(p_shore, nx * hw, ny * hw), surf.offset_m(p_shore, -nx * hw, -ny * hw)])
}

/// Embeds a substantial mouth-bar island inside wide outer delta arms (never thin needle scratches).
pub fn build_delta_mouth_bars(
    surf: &HydroSurface<'_>,
    arm_pts: &[Point2D],
    widths: &[f64],
    reaches_water: bool,
    rng: &mut crate::core::Prng,
) -> Vec<(Vec<Point2D>, crate::core::RiverIslandKind)> {
    let mut islands = Vec::new();
    if !reaches_water || arm_pts.len() < 10 || *widths.last().unwrap_or(&0.0) < 380.0 {
        return islands;
    }
    let mid0 = (arm_pts.len() * 3) / 5;
    let mid1 = ((arm_pts.len() * 4) / 5).min(arm_pts.len() - 2);
    if mid1 >= mid0 + 3 {
        let bar_hw = (widths[mid1] * 0.22).clamp(55.0, 160.0);
        let span_m = surf.dist_m(arm_pts[mid0], arm_pts[mid1]);
        if span_m <= bar_hw * 9.5 && span_m >= bar_hw * 3.0 {
            let off = (if rng.next() < 0.5 { 1.0 } else { -1.0 }) * widths[mid1] * 0.08;
            let isl = super::bank_polygons::build_streamlined_island(
                surf,
                &arm_pts[mid0..=mid1],
                off,
                bar_hw,
                rng.next() * 71.0,
            );
            if isl.len() >= 5 {
                islands.push((isl, crate::core::RiverIslandKind::DeltaLobe));
            }
        }
    }
    islands
}

/// Extends a child distributary ribbon back inside its parent channel by `~0.65x` start width
/// so every delta Y-bifurcation welds seamlessly without butt-joint steps.
pub fn weld_delta_arm_to_parent(
    surf: &HydroSurface<'_>,
    pts: &[Point2D],
    widths: &[f64],
    blends: &[f64],
    has_parent: bool,
) -> (Vec<Point2D>, Vec<f64>, Vec<f64>) {
    let mut sweep_pts = pts.to_vec();
    let mut lhw: Vec<f64> = widths.iter().map(|&w| w * 0.5).collect();
    let mut sweep_blends = blends.to_vec();
    if has_parent && sweep_pts.len() >= 2 {
        let p0 = sweep_pts[0];
        let p1 = sweep_pts[1];
        let m_lon = surf.m_per_deg_lon(p0[1]);
        let dx = (p1[0] - p0[0]) * m_lon;
        let dy = (p1[1] - p0[1]) * surf.m_per_deg_lat;
        let dl = (dx * dx + dy * dy).sqrt().max(1.0);
        let back_m = (widths[0] * 0.65).clamp(40.0, 180.0);
        let back_pt = surf.offset_m(p0, -(dx / dl) * back_m, -(dy / dl) * back_m);
        if surf.is_dry_land(back_pt[0], back_pt[1], surf.nearest_cell(back_pt[0], back_pt[1], 0)) {
            sweep_pts.insert(0, back_pt);
            lhw.insert(0, lhw[0]);
            sweep_blends.insert(0, sweep_blends[0]);
        }
    }
    (sweep_pts, lhw, sweep_blends)
}

/// Computes smoothly tapered channel widths and ocean/lake mouth color blends along a delta arm.
pub fn compute_delta_arm_profile(
    len_pts: usize,
    w_base: f64,
    parent_end_w: f64,
    depth: u8,
    reached_water: bool,
) -> (Vec<f64>, Vec<f64>) {
    let w_start = (parent_end_w * 0.86).clamp(w_base * 0.9, w_base * 1.25);
    let mut widths = Vec::with_capacity(len_pts);
    let mut blends = Vec::with_capacity(len_pts);
    for k in 0..len_pts {
        let u = k as f64 / (len_pts - 1).max(1) as f64;
        let smooth_w = w_start + (w_base - w_start) * (u * 2.5).clamp(0.0, 1.0);
        // Gentle realistic Nile/Mississippi distributary widening (1.0 -> 1.48x, never giant square blocks).
        let flare = if reached_water { 1.0 + 0.48 * u.powf(2.4) } else { 1.0 - 0.05 * u };
        widths.push((smooth_w * flare).clamp(36.0, 520.0));
        // Keep delta arms rich river blue inland, then blend smoothly to full ocean color (1.0)
        // over the final ~2 km approaching the coastline (reaching 1.0 right before the stencil edge).
        let b = if reached_water {
            let u_shore = ((len_pts.saturating_sub(2) as f64) / (len_pts - 1).max(1) as f64).clamp(0.76, 0.94);
            let u_start = (u_shore - 0.28).max(0.45);
            ((u - u_start) / (u_shore - u_start).max(0.10)).clamp(0.0, 1.0).powf(1.2)
        } else {
            (depth as f64 * 0.04 + u * 0.04).clamp(0.0, 0.14)
        };
        blends.push(b);
    }
    (widths, blends)
}
