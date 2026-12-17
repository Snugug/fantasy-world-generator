//! World-grid-aware, aperiodic Nile / Mississippi delta distributary tracing. Each arm leaves its
//! fork along the heading `delta_fork` gives it, then turns toward its target with a cubic shoulder
//! peel, broad aperiodic multi-octave 2D spatial fBm + Ornstein-Uhlenbeck curvature integration
//! (zero periodic sine waves, zero straight CAD rays!), and smooth coastline-normal steering
//! (`incidence >= 40°`).

use super::delta_clearance::{violates_arm_clearance, ExistingDeltaArm};
use super::delta_fan::angle_diff;
use super::delta_profile::align_delta_mouth_incidence;
use super::river_grid::RiverSpatialGrid;
use super::terrain_surface::HydroSurface;
use crate::gen::spline::Point2D;

/// Traces a single organically curving delta distributary leaving its fork along
/// `start_heading`, avoiding both sibling delta arms and ALL other rivers in `world_grid`.
#[allow(clippy::too_many_arguments)]
pub fn trace_sinuous_distributary(
    surf: &HydroSurface<'_>,
    world_grid: &RiverSpatialGrid,
    self_river_idx: usize,
    start: Point2D,
    start_heading: f64,
    target_angle: f64,
    ang_min: f64,
    ang_max: f64,
    expected_len_m: f64,
    arm_w_m: f64,
    mouth_wid: i32,
    seek_shore: bool,
    calm_factor: f64,
    existing_arms: &[ExistingDeltaArm<'_>],
    salt: f64,
) -> (Vec<Point2D>, bool, Option<Point2D>, f64) {
    let eff_len = expected_len_m.max(2_600.0);
    let step_m = (arm_w_m * 1.45).clamp(210.0, 320.0);
    let step_budget = if seek_shore { eff_len * 2.85 } else { eff_len * 1.45 };
    let max_steps = ((step_budget / step_m).ceil() as usize).clamp(28, 240);
    let mut pts = Vec::with_capacity(max_steps + 3);
    pts.push(start);
    let mut cur = start;

    // Unwrap heading relative to `target_angle` so west-facing (`±PI`) deltas never hit a branch cut!
    let sector_mid = 0.5 * (ang_min + ang_max);
    let sector_half = 0.5 * (ang_max - ang_min).abs();
    let soft_half = (sector_half + 0.65).min(1.48);
    let mut heading = target_angle + angle_diff(start_heading, target_angle);
    let mut turn_rate = 0.0_f64;
    let mut ou_drift = 0.0_f64;
    let mut arc_m = 0.0_f64;
    let mut reached_water = false;
    let mut shore_pt: Option<Point2D> = None;

    let min_world_sep = (arm_w_m * 1.9).clamp(260.0, 780.0);
    let mut cell_hint = surf.nearest_cell(start[0], start[1], 0);
    let start_elev = surf.sample_elev(start[0], start[1]).max(0.0);
    let max_elev_soft = (start_elev + 22.0).max(38.0);

    // Macro/meso aperiodic 2D spatial fBm scales (`7.0..16.0 km`) + Ornstein-Uhlenbeck curvature
    // correlation length (`4.2..8.2 km`) so distributaries carve broad irregular alluvial sweeps,
    // NEVER short-wavelength periodic corrugated sine waves!
    let macro_scale = (eff_len * 0.78).clamp(7_000.0, 16_000.0);
    let meso_scale = (macro_scale * 0.56).clamp(4_400.0, 9_000.0);
    let ou_corr_m = (eff_len * 0.40).clamp(4_200.0, 8_200.0);
    let ou_decay = (-step_m / ou_corr_m).exp();
    let ou_gain = 1.0 - ou_decay;

    // Peel flanking arms outward into their own angular sector around wide alluvial delta islands.
    let peel_diff = angle_diff(target_angle, start_heading);
    let sweep_sign = if peel_diff.abs() > 0.05 {
        peel_diff.signum()
    } else if ((salt * 13.7).floor() as i64) % 2 == 0 {
        1.0
    } else {
        -1.0
    };
    let s1 = (salt * 0.371).fract().abs();
    let s2 = (salt * 0.713).fract().abs();
    let u_mid = 0.42 + 0.18 * s1;
    let calm = calm_factor.clamp(0.80, 1.0);
    let sweep_amp = (if seek_shore { 0.80 + 0.14 * s2 } else { 0.78 + 0.12 * s2 }) * calm;
    // Cap the initial fan-peel arc span at realistic alluvial-lobe scale (`<= 16 km`) so ultra-long
    // `25..45 km` arms never drift 10+ km sideways into valley walls; beyond `peel_span`, calibrated
    // aperiodic 2D spatial fBm + OU curvature takes over seamlessly at `9..15 km` macro scale!
    let peel_span = eff_len.clamp(4_500.0, 16_000.0);
    let sweep_len = peel_span * (if seek_shore { 1.08 } else { 1.04 });
    let base_ou_w = ((eff_len - 5_000.0) / 12_000.0).clamp(0.18, 0.44) * calm;

    for s in 0..max_steps {
        // Cubic shoulder peel over first ~3.2 steps: strictly 0° at vertex 0 while opening past
        // sibling ribbon half-widths cleanly before leaving the fork collar!
        let s_dep = ((s as f64) / 3.2).clamp(0.0, 1.0);
        let s_curve = s_dep * s_dep * (3.0 - 2.0 * s_dep);
        let m_dep = (((s as f64) - 0.5) / 3.0).clamp(0.0, 1.0);
        let m_curve = m_dep * m_dep * (3.0 - 2.0 * m_dep);

        let u_arc = (arc_m / sweep_len).clamp(0.0, 1.0);
        let centered = if u_arc <= u_mid {
            (u_mid - u_arc) / u_mid.max(0.1)
        } else {
            -((u_arc - u_mid) / (1.0 - u_mid).max(0.1))
        };
        // Smooth broad-shouldered alluvial arc profile (`powf(0.65)` raises RMS curvature without
        // adding a single extra inflection point!).
        let bow = centered.signum() * centered.abs().powf(0.65);
        let over_fade = (1.0 - ((arc_m - sweep_len).max(0.0) / (peel_span * 0.40).max(2000.0))).clamp(0.0, 1.0);
        let end_calm = if !seek_shore {
            let t_end = (((arc_m / eff_len) - 0.78) / 0.22).clamp(0.0, 1.0);
            1.0 - 0.18 * (t_end * t_end * (3.0 - 2.0 * t_end))
        } else {
            1.0
        };

        // Calibrated aperiodic 2D spatial fBm forcing (`Noise2D::fbm` RMS ~ 0.26 -> *2.4)
        // integrated through the long-correlation Ornstein-Uhlenbeck curvature filter.
        let fbm_macro = surf.bank_roughness(cur[0], cur[1], macro_scale, salt);
        let fbm_meso = surf.bank_roughness(cur[0], cur[1], meso_scale, salt + 17.3);
        let fbm_norm = ((0.75 * fbm_macro + 0.25 * fbm_meso) * 2.4).clamp(-1.0, 1.0);
        ou_drift = ou_drift * ou_decay + (fbm_norm * 0.70) * ou_gain;

        let ou_w = base_ou_w * over_fade + (0.92 * calm) * (1.0 - over_fade);
        let sweep_off = sweep_sign * sweep_amp * bow * over_fade * m_curve * end_calm;
        let mut meander_off = (sweep_off + ou_drift * ou_w * m_curve * end_calm).clamp(-0.90, 0.90);

        // Smoothly steer toward the local outward coastline normal in the final ~1.7 km.
        let mut desired_heading = target_angle + meander_off;
        let mut coast_weight = 0.0_f64;
        if seek_shore && s >= 6 && arc_m >= eff_len * 0.45 && (mouth_wid != 0 || surf.is_near_ocean_cell(cell_hint)) {
            let approach_r = 1650.0;
            if let Some((_, _, _, wn, d_shore)) =
                surf.water_boundary.nearest_ring_point_and_normal(surf.state, cur, approach_r, mouth_wid)
            {
                let coast_ang = wn[1].atan2(wn[0]);
                if angle_diff(coast_ang, target_angle).abs() < 1.25 {
                    coast_weight = ((approach_r - d_shore) / approach_r).clamp(0.0, 1.0).powf(1.3);
                    meander_off *= 1.0 - coast_weight;
                    let base_h = target_angle + meander_off;
                    desired_heading = base_h + angle_diff(coast_ang, base_h) * coast_weight;
                }
            }
        }

        // Smooth 2nd-order heading tracking (`<= 12°`/step during shoulder peel, `<= 10.3°` downstream).
        let gain = (0.50 + 0.28 * coast_weight) * (0.34 + 0.66 * s_curve);
        let max_turn = if s <= 5 { 0.21 } else { 0.18 };
        let step_turn = (angle_diff(desired_heading, heading) * gain).clamp(-max_turn, max_turn);
        turn_rate = turn_rate * 0.24 + step_turn * 0.76;
        heading += turn_rate;

        if s >= 5 && coast_weight < 0.35 {
            let rel_h = angle_diff(heading, sector_mid);
            if rel_h < -soft_half {
                heading += (-soft_half - rel_h) * 0.16;
            } else if rel_h > soft_half {
                heading -= (rel_h - soft_half) * 0.16;
            }
        }

        let mut cand = surf.offset_m(cur, heading.cos() * step_m, heading.sin() * step_m);
        let blocked = |a: Point2D, b: Point2D| -> bool {
            violates_arm_clearance(surf, a, b, start, arm_w_m, existing_arms, s)
                || world_grid.crosses_any_river(a, b, Some(self_river_idx), usize::MAX)
                || (s >= 2 && world_grid.too_close_to_other_river_except(surf, b, min_world_sep, Some(self_river_idx)))
        };
        let mut c_cell = surf.nearest_cell(cand[0], cand[1], cell_hint);
        let cand_hi_elev = s >= 4 && (surf.state.cells.elevation_meters[c_cell] as f64) > max_elev_soft;
        if blocked(cur, cand) || cand_hi_elev {
            let mut dodged = false;
            for delta in [0.18, -0.18, 0.34, -0.34, 0.52, -0.52] {
                let try_h = heading + delta;
                let try_p = surf.offset_m(cur, try_h.cos() * step_m, try_h.sin() * step_m);
                let try_c = surf.nearest_cell(try_p[0], try_p[1], cell_hint);
                if !blocked(cur, try_p) && (surf.state.cells.elevation_meters[try_c] as f64) <= max_elev_soft + 8.0 {
                    heading = try_h;
                    turn_rate *= 0.25;
                    cand = try_p;
                    c_cell = try_c;
                    dodged = true;
                    break;
                }
            }
            if !dodged && blocked(cur, cand) {
                break;
            }
        }

        cell_hint = c_cell;
        let exact_cross = surf.water_boundary.exact_segment_crossing(surf.state, cur, cand, mouth_wid);
        let hits_target_water = exact_cross.is_some() || surf.is_inside_target_water(cand, mouth_wid);

        if hits_target_water {
            let dir = [heading.cos(), heading.sin()];
            let hit = exact_cross
                .map(|(_, pt, _, _, wn)| (pt, wn))
                .or_else(|| {
                    surf.water_boundary
                        .raycast_shoreline(surf.state, cur, dir, step_m * 4.0, 0.25, mouth_wid)
                        .map(|(pt, _, _, wn, _)| (pt, wn))
                })
                .or_else(|| {
                    surf.water_boundary
                        .nearest_ring_point_and_normal(surf.state, cand, step_m * 2.5, mouth_wid)
                        .map(|(pt, _, _, wn, _)| (pt, wn))
                });
            if let Some((shore, wn)) = hit {
                if world_grid.crosses_any_river(cur, shore, Some(self_river_idx), usize::MAX) {
                    break;
                }
                pts.push(shore);
                align_delta_mouth_incidence(surf, world_grid, self_river_idx, start, arm_w_m, existing_arms, &mut pts, shore, wn);
                let p_prev = pts[pts.len().saturating_sub(2)];
                let m_lon = surf.m_per_deg_lon(shore[1]);
                let fdx = (shore[0] - p_prev[0]) * m_lon;
                let fdy = (shore[1] - p_prev[1]) * surf.m_per_deg_lat;
                let fdl = crate::math::len2(fdx, fdy).max(1.0);
                let bx = (fdx / fdl) * 0.40 + wn[0] * 0.60;
                let by = (fdy / fdl) * 0.40 + wn[1] * 0.60;
                let bl = crate::math::len2(bx, by).max(1e-6);
                let sea_ext = surf.offset_m(shore, (bx / bl) * 65.0, (by / bl) * 65.0);
                if surf.is_inside_target_water(sea_ext, mouth_wid)
                    && !world_grid.crosses_any_river(shore, sea_ext, Some(self_river_idx), usize::MAX)
                {
                    pts.push(sea_ext);
                } else {
                    let norm_ext = surf.offset_m(shore, wn[0] * 65.0, wn[1] * 65.0);
                    if surf.is_inside_target_water(norm_ext, mouth_wid)
                        && !world_grid.crosses_any_river(shore, norm_ext, Some(self_river_idx), usize::MAX)
                    {
                        pts.push(norm_ext);
                    }
                }
                shore_pt = Some(shore);
                reached_water = true;
            }
            break;
        }
        if !surf.water_boundary.is_inside_landmass(surf.state, cand)
            || surf.water_boundary.containing_lake(surf.state, cand).is_some()
        {
            break;
        }
        pts.push(cand);
        arc_m += step_m;
        cur = cand;
        if !seek_shore && arc_m >= eff_len {
            break;
        }
    }

    // Light elevation-guarded smoothing (only interior dry vertices, preserving broad sweeps).
    let smooth_end = if reached_water { pts.len().saturating_sub(2) } else { pts.len().saturating_sub(1) };
    if smooth_end >= 3 {
        let prev = pts.clone();
        for i in 1..smooth_end {
            let c = [
                0.20 * prev[i - 1][0] + 0.60 * prev[i][0] + 0.20 * prev[i + 1][0],
                0.20 * prev[i - 1][1] + 0.60 * prev[i][1] + 0.20 * prev[i + 1][1],
            ];
            let h_prev = surf.sample_elev(prev[i][0], prev[i][1]);
            if surf.is_strictly_inland(c, surf.nearest_cell(c[0], c[1], 0))
                && surf.sample_elev(c[0], c[1]) <= h_prev + 0.5
                && !violates_arm_clearance(surf, pts[i - 1], c, start, arm_w_m, existing_arms, i)
                && !violates_arm_clearance(surf, c, prev[i + 1], start, arm_w_m, existing_arms, i + 1)
                && !world_grid.crosses_any_river(pts[i - 1], c, Some(self_river_idx), usize::MAX)
                && !world_grid.crosses_any_river(c, prev[i + 1], Some(self_river_idx), usize::MAX)
            {
                pts[i] = c;
            }
        }
    }
    (pts, reached_water, shore_pt, heading)
}
