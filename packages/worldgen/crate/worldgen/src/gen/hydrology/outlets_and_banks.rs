//! Geomorphic ocean & lake outlet sculpting (physically scaled Savenije tidal estuaries,
//! drowned-valley dendritic rias, natural simple/lake mouths), exact `mouth_opening_span`
//! extraction for ALL widths, and continuous unified `RiverWaterPolygon` trunk sweeping.
//! NEVER mutates `pts`! All endpoint alignment and centerline pruning run strictly beforehand.

use super::bank_polygons::{build_streamlined_island, sweep_river_ribbon};
pub use super::delta_prograde::{classify_river_mouth, dry_coastal_slope};
use super::ria_morphology::build_ria_drowned_coves;
use super::terrain_surface::HydroSurface;
use super::water_boundary_index::mouth_target_for_waterbody;
use crate::core::{Prng, RiverIslandKind, RiverMouthKind, RiverWaterPolygon};
use crate::gen::spline::Point2D;

pub struct OutletOutput {
    pub mouth_blends: Vec<f64>,
    pub mouth_opening_span: Option<[[f64; 2]; 2]>,
    pub water_polygons: Vec<RiverWaterPolygon>,
}

/// Computes physically scaled Savenije estuary / ria / simple mouth widths & `mouth_blends`
/// (`pts.len() == mouth_blends.len()` ALWAYS!), emits `mouth_opening_span` for ALL ocean/lake
/// mouths, and sweeps continuous unified `RiverWaterPolygon` ribbons (starting trunk sweep at
/// `i = out_end` when `prepended_lake_start == true` to prevent lake-collar overpaint!).
#[allow(clippy::too_many_arguments)]
pub fn build_outlets_and_trunk_polygons(
    surf: &HydroSurface<'_>,
    pts: &[Point2D],
    flux: &[f64],
    widths: &mut [f64],
    poly_covered: &[bool],
    bank_overrides: &[Option<(f64, f64)>],
    trunk_islands: Vec<(Vec<Point2D>, RiverIslandKind)>,
    prepended_lake_start: bool,
    source_lake_wid: Option<i32>,
    mouth_wid: i32,
    mouth_kind: RiverMouthKind,
    shore_outward_normal: Option<[f64; 2]>,
    rng: &mut Prng,
) -> OutletOutput {
    let n = pts.len();
    let mut mouth_opening_span = None;
    let mouth_target = mouth_target_for_waterbody(&surf.state.waterbodies, mouth_wid);
    let source_target = source_lake_wid
        .map(|lwid| mouth_target_for_waterbody(&surf.state.waterbodies, lwid))
        .unwrap_or(1);

    let mut dist_from_mouth = vec![0.0_f64; n];
    for i in (0..n.saturating_sub(1)).rev() {
        dist_from_mouth[i] = dist_from_mouth[i + 1] + surf.dist_m(pts[i], pts[i + 1]);
    }
    let total_river_len = dist_from_mouth.first().copied().unwrap_or(0.0).max(1000.0);
    // Shoreline index: for non-delta mouths with submarine overlap `pts[n-1]`, shore is `n - 2`.
    let shore_idx = if n >= 3 && mouth_wid >= 0 && mouth_kind != RiverMouthKind::Delta {
        n - 2
    } else {
        n.saturating_sub(1)
    };
    let shore_dist_offset = dist_from_mouth.get(shore_idx).copied().unwrap_or(0.0);

    let mouth_flux = *flux.last().unwrap_or(&0.0);
    let mut mouth_blends = vec![0.0_f64; n];
    let mut left_hw: Vec<f64> = widths.iter().map(|&w| w * 0.5).collect();
    let mut right_hw: Vec<f64> = widths.iter().map(|&w| w * 0.5).collect();
    // Apply coupled clearance-conserving island-split envelopes directly to the unified trunk!
    for i in 0..n {
        if let Some((ov_l, ov_r)) = bank_overrides.get(i).copied().flatten() {
            left_hw[i] = ov_l;
            right_hw[i] = ov_r;
        }
    }
    let mut extra_polys: Vec<RiverWaterPolygon> = Vec::new();
    let mut shoal_islands: Vec<(Vec<Point2D>, RiverIslandKind)> = Vec::new();

    match mouth_kind {
        RiverMouthKind::Estuary => {
            // Physically scaled Savenije exponential convergence (NO 1,050 m floor, capped <= 0.22 * river_len!).
            let (s_coast, _) = dry_coastal_slope(surf, pts);
            let w_fluv = widths[shore_idx].max(24.0);
            let flare_mult = (2.4 + 2.0 * (mouth_flux / 350.0).clamp(0.0, 1.0) * (0.75 + 0.5 * rng.next())).clamp(2.2, 4.4);
            let b0 = (w_fluv * flare_mult).clamp(w_fluv * 2.2, 2600.0);
            let slope_norm = (s_coast / 0.0012).clamp(0.6, 2.5);
            let lb = ((w_fluv * 42.0) / slope_norm)
                .clamp(4_500.0, 22_000.0)
                .min(total_river_len * 0.22)
                .max(1800.0);
            let salt_l = rng.next() * 47.0;
            let salt_r = rng.next() * 73.0;

            for i in 0..n {
                let x = (dist_from_mouth[i] - shore_dist_offset).max(0.0);
                // Smoothly taper estuary flare to exact 0.0 at `x = 2.8 * lb` so inland fluvial reaches
                // beyond `3 * lb` strictly satisfy calibrated Moody & Troutman fluvial width `<= 420 m`.
                let u_cut = ((2.8 - x / lb) / 0.6).clamp(0.0, 1.0);
                let cut_tap = u_cut * u_cut * (3.0 - 2.0 * u_cut);
                let exp_w = (-x / lb).exp() * cut_tap;
                let target_w = w_fluv + (b0 - w_fluv) * exp_w;
                if exp_w > 0.01 && bank_overrides.get(i).copied().flatten().is_none() {
                    let (nx, ny) = normal_at(surf, pts, i);
                    let probe = (target_w * 0.75).clamp(260.0, 1400.0);
                    let pl = surf.offset_m(pts[i], nx * probe, ny * probe);
                    let pr = surf.offset_m(pts[i], -nx * probe, -ny * probe);
                    let hl = surf.sample_elev(pl[0], pl[1]).max(0.0);
                    let hr = surf.sample_elev(pr[0], pr[1]).max(0.0);
                    let asym = ((hr - hl) / (hl + hr + 16.0)).clamp(-0.14, 0.14);
                    let rl = 1.0 + 0.08 * exp_w * surf.bank_roughness(pts[i][0], pts[i][1], (target_w * 2.6).max(1100.0), salt_l);
                    let rr = 1.0 + 0.08 * exp_w * surf.bank_roughness(pts[i][0], pts[i][1], (target_w * 2.6).max(1100.0), salt_r);
                    let lw = (target_w * 0.5 * (1.0 + asym * exp_w) * rl).max(widths[i] * 0.5);
                    let rw = (target_w * 0.5 * (1.0 - asym * exp_w) * rr).max(widths[i] * 0.5);
                    let capped_sum = (lw + rw).min(2750.0);
                    let scale = capped_sum / (lw + rw).max(1.0);
                    left_hw[i] = lw * scale;
                    right_hw[i] = rw * scale;
                    widths[i] = capped_sum;
                }
                // Decay mouth_blend cleanly right from `shore_idx` (zero 460 m inland 1.0 plateau!).
                mouth_blends[i] = (-x / (lb * 0.75)).exp().clamp(0.0, 1.0);
            }
            if n > 0 {
                mouth_blends[n - 1] = 1.0;
            }

            let est_start = dist_from_mouth.iter().position(|&d| d < lb * 0.60).unwrap_or(n);
            if n.saturating_sub(est_start) >= 8 && b0 >= 1150.0 {
                let s0 = est_start + 1;
                let s1 = (n - 3).min(s0 + (n - est_start) / 2);
                if s1 >= s0 + 3 {
                    let mid = (s0 + s1) / 2;
                    if widths[mid] >= 950.0 {
                        let isl_hw = (widths[mid] * 0.12).clamp(45.0, 150.0);
                        // Offset strictly clear of thalweg centerline!
                        let off = (if rng.next() < 0.5 { 1.0 } else { -1.0 }) * (isl_hw + widths[mid] * 0.14);
                        let ring = build_streamlined_island(surf, &pts[s0..=s1], off, isl_hw, rng.next() * 91.0);
                        if ring.len() >= 6 {
                            shoal_islands.push((ring, RiverIslandKind::Alluvial));
                        }
                    }
                }
            }
        }
        RiverMouthKind::Ria => {
            let w_fluv = widths[shore_idx].max(20.0);
            let lb = (w_fluv * 34.0).clamp(5_500.0, 16_000.0).min(total_river_len * 0.22).max(2000.0);
            let b0 = (w_fluv * (2.0 + 1.2 * rng.next())).clamp(w_fluv * 1.8, 1400.0);
            let salt_l = rng.next() * 61.0;
            let salt_r = rng.next() * 89.0;
            for i in 0..n {
                let x = (dist_from_mouth[i] - shore_dist_offset).max(0.0);
                let u_cut = ((2.8 - x / lb) / 0.6).clamp(0.0, 1.0);
                let cut_tap = u_cut * u_cut * (3.0 - 2.0 * u_cut);
                let exp_w = (-x / lb).exp() * cut_tap;
                let target_w = w_fluv + (b0 - w_fluv) * exp_w;
                if exp_w > 0.03 && bank_overrides.get(i).copied().flatten().is_none() {
                    let cove_l = 1.0 + 0.22 * exp_w * surf.bank_roughness(pts[i][0], pts[i][1], 1200.0, salt_l).max(-0.2);
                    let cove_r = 1.0 + 0.22 * exp_w * surf.bank_roughness(pts[i][0], pts[i][1], 1200.0, salt_r).max(-0.2);
                    let lw = (target_w * 0.5 * cove_l).max(widths[i] * 0.5);
                    let rw = (target_w * 0.5 * cove_r).max(widths[i] * 0.5);
                    left_hw[i] = lw;
                    right_hw[i] = rw;
                    widths[i] = lw + rw;
                }
                mouth_blends[i] = (-x / (lb * 0.72)).exp().clamp(0.0, 1.0);
            }
            if n > 0 {
                mouth_blends[n - 1] = 1.0;
            }
            // Synthesize 2..5 drowned dendritic lateral valley coves!
            extra_polys.extend(build_ria_drowned_coves(
                surf,
                pts,
                &left_hw,
                &right_hw,
                &dist_from_mouth,
                &mouth_blends,
                lb,
                mouth_target,
                rng,
            ));
        }
        RiverMouthKind::Simple | RiverMouthKind::Lake => {
            let w_fluv = widths[shore_idx].max(10.0);
            let flare_len = (w_fluv * 16.0).clamp(900.0, 3200.0).min(total_river_len * 0.20);
            let blend_len = (w_fluv * 14.0).clamp(1200.0, 6200.0).min(total_river_len * 0.25);
            let flare_mult = 1.38 + 0.42 * rng.next();
            let salt_l = rng.next() * 53.0;
            let salt_r = rng.next() * 79.0;
            for i in 0..n {
                let x = (dist_from_mouth[i] - shore_dist_offset).max(0.0);
                let exp_f = (-x / flare_len.max(300.0)).exp();
                if exp_f > 0.04 && bank_overrides.get(i).copied().flatten().is_none() {
                    let target_w = w_fluv * (1.0 + (flare_mult - 1.0) * exp_f * exp_f);
                    let rl = 1.0 + 0.16 * surf.bank_roughness(pts[i][0], pts[i][1], 650.0, salt_l);
                    let rr = 1.0 + 0.16 * surf.bank_roughness(pts[i][0], pts[i][1], 650.0, salt_r);
                    let lw = (target_w * 0.5 * rl).max(widths[i] * 0.5);
                    let rw = (target_w * 0.5 * rr).max(widths[i] * 0.5);
                    left_hw[i] = lw;
                    right_hw[i] = rw;
                    widths[i] = lw + rw;
                }
                mouth_blends[i] = (-x / blend_len.max(400.0)).exp().clamp(0.0, 1.0);
            }
            if n > 0 {
                mouth_blends[n - 1] = 1.0;
            }
        }
        RiverMouthKind::Confluence | RiverMouthKind::Delta => {}
    }

    // 3. Record exact `mouth_opening_span` for ALL ocean/lake mouths (NO 24 m width floor!).
    if mouth_wid >= 0 && n >= 2 && mouth_kind != RiverMouthKind::Delta {
        let p = pts[shore_idx];
        let (tx, ty) = if let Some(wn) = shore_outward_normal {
            (-wn[1], wn[0])
        } else {
            normal_at(surf, pts, shore_idx)
        };
        let l_span = (left_hw[shore_idx] * 1.18).max(16.0);
        let r_span = (right_hw[shore_idx] * 1.18).max(16.0);
        mouth_opening_span = Some([
            surf.offset_m(p, tx * l_span, ty * l_span),
            surf.offset_m(p, -tx * r_span, -ty * r_span),
        ]);
    }

    // 4. Sweep lake-outlet collar (`0..=out_end`), then start main trunk loop strictly at `i = out_end`
    //    so the trunk ribbon NEVER overpaints the lake-outlet collar!
    let mut water_polygons = Vec::new();
    let mut trunk_start_i = 0usize;
    if prepended_lake_start && n >= 4 {
        let mut out_end = 2usize;
        let mut acc_d = 0.0;
        while out_end + 1 < n && acc_d < 1800.0 {
            acc_d += surf.dist_m(pts[out_end - 1], pts[out_end]);
            out_end += 1;
        }
        let mut ob = vec![0.0_f64; out_end + 1];
        let mut d0 = 0.0;
        for k in 0..=out_end {
            if k > 0 {
                d0 += surf.dist_m(pts[k - 1], pts[k]);
            }
            ob[k] = (1.0 - ((d0 - 110.0).max(0.0) / 1500.0)).clamp(0.0, 1.0);
        }
        let mut l_out = left_hw[0..=out_end].to_vec();
        let mut r_out = right_hw[0..=out_end].to_vec();
        l_out[0] = l_out[0].max(16.0) * 1.25;
        r_out[0] = r_out[0].max(16.0) * 1.25;
        if let Some(poly) = sweep_river_ribbon(surf, &pts[0..=out_end], &l_out, &r_out, &ob, source_target, Vec::new()) {
            water_polygons.push(poly);
            trunk_start_i = out_end;
        }
    }

    let mut remaining_trunk_islands = trunk_islands;
    let mut i = trunk_start_i;
    while i + 1 < n {
        let is_cov = poly_covered.get(i).copied().unwrap_or(false);
        let has_ov = bank_overrides.get(i).copied().flatten().is_some();
        if is_cov || (widths[i] < 40.0 && !has_ov) {
            i += 1;
            continue;
        }
        let start = if i > trunk_start_i { i.saturating_sub(1) } else { i };
        let mut end = i + 1;
        while end + 1 < n
            && !poly_covered.get(end).copied().unwrap_or(false)
            && (widths[end] >= 34.0 || bank_overrides.get(end).copied().flatten().is_some())
        {
            end += 1;
        }
        let span_end = (end + 1).min(n - 1);
        if span_end >= start + 2 {
            let is_mouth_span = span_end + 2 >= n;
            let mut isl = Vec::new();
            if !remaining_trunk_islands.is_empty() {
                // Attach any coupled island-split islands whose footprint sits inside this trunk span!
                let span_min_x = pts[start..=span_end].iter().map(|p| p[0]).fold(f64::INFINITY, f64::min) - 0.05;
                let span_max_x = pts[start..=span_end].iter().map(|p| p[0]).fold(f64::NEG_INFINITY, f64::max) + 0.05;
                let span_min_y = pts[start..=span_end].iter().map(|p| p[1]).fold(f64::INFINITY, f64::min) - 0.05;
                let span_max_y = pts[start..=span_end].iter().map(|p| p[1]).fold(f64::NEG_INFINITY, f64::max) + 0.05;
                let mut keep_later = Vec::new();
                for (ring, kind) in remaining_trunk_islands.drain(..) {
                    if let Some(&p0) = ring.first() {
                        if p0[0] >= span_min_x && p0[0] <= span_max_x && p0[1] >= span_min_y && p0[1] <= span_max_y {
                            isl.push((ring, kind));
                        } else {
                            keep_later.push((ring, kind));
                        }
                    }
                }
                remaining_trunk_islands = keep_later;
            }
            if is_mouth_span {
                isl.extend(std::mem::take(&mut shoal_islands));
            }
            if let Some(poly) = sweep_river_ribbon(
                surf,
                &pts[start..=span_end],
                &left_hw[start..=span_end],
                &right_hw[start..=span_end],
                &mouth_blends[start..=span_end],
                mouth_target,
                isl,
            ) {
                water_polygons.push(poly);
            }
        }
        i = end.max(i + 1);
    }
    water_polygons.extend(extra_polys);

    OutletOutput {
        mouth_blends,
        mouth_opening_span,
        water_polygons,
    }
}

#[inline]
fn normal_at(surf: &HydroSurface<'_>, pts: &[Point2D], idx: usize) -> (f64, f64) {
    let p0 = pts[idx.saturating_sub(1)];
    let p1 = pts[(idx + 1).min(pts.len() - 1)];
    let m_lon = surf.m_per_deg_lon(pts[idx][1]);
    let tx = (p1[0] - p0[0]) * m_lon;
    let ty = (p1[1] - p0[1]) * surf.m_per_deg_lat;
    let tl = (tx * tx + ty * ty).sqrt().max(1.0);
    (-ty / tl, tx / tl)
}
