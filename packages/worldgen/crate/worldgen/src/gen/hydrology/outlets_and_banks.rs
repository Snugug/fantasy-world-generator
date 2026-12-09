//! Geomorphic ocean & lake outlet classification (Savenije exponential tidal estuaries,
//! drowned-valley rias, natural simple mouths, lake mouths), exact fractal coastline alignment,
//! `mouth_opening_span` extraction, and unified `RiverWaterPolygon` bank sweeping.

use super::bank_polygons::{build_streamlined_island, sweep_river_ribbon};
use super::terrain_surface::HydroSurface;
use crate::core::{Prng, RiverIslandKind, RiverMouthKind, RiverWaterPolygon};
use crate::gen::spline::Point2D;

pub struct OutletOutput {
    pub mouth_kind: RiverMouthKind,
    pub mouth_blends: Vec<f64>,
    pub mouth_opening_span: Option<[[f64; 2]; 2]>,
    pub water_polygons: Vec<RiverWaterPolygon>,
}

/// Computes strictly dry-land coastal-plain slope over the final ~1.5 cell spacings upstream of mouth.
pub fn dry_coastal_slope(surf: &HydroSurface<'_>, pts: &[Point2D]) -> (f64, f64) {
    let n = pts.len();
    if n < 3 {
        return (0.005, 0.0);
    }
    // Find last dry-land vertex near mouth.
    let mut mouth_dry = n - 1;
    while mouth_dry > 1 && surf.sample_elev(pts[mouth_dry][0], pts[mouth_dry][1]) < 0.0 {
        mouth_dry -= 1;
    }
    let h_mouth = surf.sample_elev(pts[mouth_dry][0], pts[mouth_dry][1]).max(0.0);
    let target_dist = (surf.avg_cell_spacing_m * 1.4).max(8000.0);
    let mut acc = 0.0;
    let mut up = mouth_dry;
    while up > 0 && acc < target_dist {
        acc += surf.dist_m(pts[up], pts[up - 1]);
        up -= 1;
    }
    let h_up = surf.sample_elev(pts[up][0], pts[up][1]).max(h_mouth);
    let slope = ((h_up - h_mouth) / acc.max(1500.0)).max(0.0);
    (slope, h_mouth)
}

/// Classifies an ocean or lake outlet into its geomorphic morphology.
pub fn classify_river_mouth(
    surf: &HydroSurface<'_>,
    pts: &[Point2D],
    flux: &[f64],
    mouth_wid: i32,
) -> RiverMouthKind {
    if mouth_wid < 0 {
        return RiverMouthKind::Confluence;
    }
    let mouth_flux = *flux.last().unwrap_or(&0.0);
    let h_source = surf.sample_elev(pts[0][0], pts[0][1]);
    let (s_coast, h_mouth) = dry_coastal_slope(surf, pts);
    let relief = (h_source - h_mouth).max(0.0);

    if mouth_wid >= 1 {
        if mouth_flux >= 95.0 && relief >= 180.0 && s_coast < 0.0020 {
            return RiverMouthKind::Delta;
        }
        return RiverMouthKind::Lake;
    }

    if mouth_flux >= 75.0 && relief >= 150.0 && s_coast < 0.0022 && h_mouth <= 40.0 {
        RiverMouthKind::Delta
    } else if mouth_flux >= 52.0 && s_coast < 0.0032 {
        RiverMouthKind::Estuary
    } else if mouth_flux >= 38.0 && s_coast < 0.0090 {
        RiverMouthKind::Ria
    } else {
        RiverMouthKind::Simple
    }
}

/// Aligns a non-delta ocean/lake outlet to the exact fractal coastline, computes exponential
/// Savenije estuary/ria widening & `mouth_blend`, records `mouth_opening_span`, and sweeps
/// unified `RiverWaterPolygon` ribbons for all wide reaches (`width >= 46 m`).
pub fn build_outlets_and_trunk_polygons(
    surf: &HydroSurface<'_>,
    pts: &mut Vec<Point2D>,
    flux: &mut Vec<f64>,
    widths: &mut Vec<f64>,
    poly_covered: &[bool],
    mouth_wid: i32,
    mouth_kind: RiverMouthKind,
    rng: &mut Prng,
) -> OutletOutput {
    let mut n = pts.len();
    let mut mouth_opening_span = None;
    let mouth_target = if mouth_wid >= 1 { 1u8 } else { 0u8 };

    // 1. Align terminal vertex to exact fractal coastline intersection + 340 m water overlap.
    if mouth_wid >= 0 && n >= 2 && mouth_kind != RiverMouthKind::Delta {
        let p_in = pts[n - 2];
        let p_out = pts[n - 1];
        if let Some((shore_pt, _, _)) = surf.find_coastline_crossing(p_in, p_out, mouth_wid) {
            // If shore_pt fell behind p_in along the penultimate segment, trim back one vertex first.
            if n >= 3 {
                let p_prev2 = pts[n - 3];
                let ux = p_in[0] - p_prev2[0];
                let uy = p_in[1] - p_prev2[1];
                let vx = shore_pt[0] - p_in[0];
                let vy = shore_pt[1] - p_in[1];
                if ux * vx + uy * vy < 0.0 {
                    pts.pop();
                    flux.pop();
                    widths.pop();
                    n = pts.len();
                }
            }
            let p_ref = pts[n - 2];
            let m_lon = surf.m_per_deg_lon(shore_pt[1]);
            let dx = (shore_pt[0] - p_ref[0]) * m_lon;
            let dy = (shore_pt[1] - p_ref[1]) * surf.m_per_deg_lat;
            let dl = (dx * dx + dy * dy).sqrt().max(1.0);
            let ux = dx / dl;
            let uy = dy / dl;
            pts[n - 1] = shore_pt;
            let ext_pt = surf.offset_m(shore_pt, ux * 340.0, uy * 340.0);
            pts.push(ext_pt);
            flux.push(*flux.last().unwrap_or(&0.6));
            widths.push(*widths.last().unwrap_or(&16.0));
            n = pts.len();
        }
    }

    // 1b. Gently relax the final estuarine valley reach so wide tidal funnels sweep gracefully
    // instead of kinking at sharp angles before meeting the coast.
    if (mouth_kind == RiverMouthKind::Estuary || mouth_kind == RiverMouthKind::Ria) && n >= 8 {
        let est_tail = (n / 3).clamp(6, 48).min(n - 2);
        let lo = n - 1 - est_tail;
        for _ in 0..4 {
            let prev = pts.clone();
            for i in lo.max(1)..n.saturating_sub(2) {
                let cand = [
                    0.25 * prev[i - 1][0] + 0.50 * prev[i][0] + 0.25 * prev[i + 1][0],
                    0.25 * prev[i - 1][1] + 0.50 * prev[i][1] + 0.25 * prev[i + 1][1],
                ];
                if surf.is_dry_land(cand[0], cand[1], surf.nearest_cell(cand[0], cand[1], 0)) {
                    pts[i] = cand;
                }
            }
        }
    }

    // 2. Compute distance upstream from mouth for exponential Savenije convergence & mouthBlend.
    let mut dist_from_mouth = vec![0.0_f64; n];
    for i in (0..n.saturating_sub(1)).rev() {
        dist_from_mouth[i] = dist_from_mouth[i + 1] + surf.dist_m(pts[i], pts[i + 1]);
    }

    let mouth_flux = *flux.last().unwrap_or(&0.0);
    let mut mouth_blends = vec![0.0_f64; n];
    let mut left_hw: Vec<f64> = widths.iter().map(|&w| w * 0.5).collect();
    let mut right_hw: Vec<f64> = widths.iter().map(|&w| w * 0.5).collect();
    let mut shoal_islands: Vec<(Vec<Point2D>, RiverIslandKind)> = Vec::new();

    match mouth_kind {
        RiverMouthKind::Estuary => {
            // Savenije exponential convergence: W(x) = W_fluv + (B0 - W_fluv) * exp(-x / L_b)
            let lb = (surf.avg_cell_spacing_m * (1.45 + (mouth_flux / 190.0).clamp(0.0, 2.6)))
                .clamp(18_000.0, 56_000.0);
            let w_fluv = *widths.last().unwrap_or(&220.0);
            let flare_mult = if mouth_flux >= 120.0 {
                4.8 + 2.6 * rng.next()
            } else {
                3.6 + 2.4 * rng.next()
            };
            let b0 = (w_fluv * flare_mult).clamp(1050.0, 6400.0);
            let salt_l = rng.next() * 47.0;
            let salt_r = rng.next() * 73.0;

            for i in 0..n {
                let x = (dist_from_mouth[i] - 340.0).max(0.0);
                let exp_w = (-x / lb).exp();
                let target_w = w_fluv + (b0 - w_fluv) * exp_w;
                if exp_w > 0.04 {
                    // Asymmetric bank sculpting: steeper terrain side stays tighter, flat marsh embays wider.
                    let (nx, ny) = normal_at(surf, pts, i);
                    let probe = (target_w * 0.85).clamp(400.0, 2200.0);
                    let pl = surf.offset_m(pts[i], nx * probe, ny * probe);
                    let pr = surf.offset_m(pts[i], -nx * probe, -ny * probe);
                    let hl = surf.sample_elev(pl[0], pl[1]).max(0.0);
                    let hr = surf.sample_elev(pr[0], pr[1]).max(0.0);
                    let asym = ((hr - hl) / (hl + hr + 12.0)).clamp(-0.32, 0.32);
                    let rl = 1.0 + 0.28 * surf.bank_roughness(pts[i][0], pts[i][1], (target_w * 2.2).max(900.0), salt_l);
                    let rr = 1.0 + 0.28 * surf.bank_roughness(pts[i][0], pts[i][1], (target_w * 2.2).max(900.0), salt_r);
                    let lw = (target_w * 0.5 * (1.0 + asym * exp_w) * rl).max(widths[i] * 0.5);
                    let rw = (target_w * 0.5 * (1.0 - asym * exp_w) * rr).max(widths[i] * 0.5);
                    left_hw[i] = lw;
                    right_hw[i] = rw;
                    widths[i] = lw + rw;
                }
                mouth_blends[i] = (-x / (lb * 0.85)).exp().clamp(0.0, 1.0);
            }

            // Add 1 elongated tidal shoal island cleanly offset from the central navigable thalweg.
            let est_start = dist_from_mouth.iter().position(|&d| d < lb * 0.72).unwrap_or(n);
            if n.saturating_sub(est_start) >= 7 && b0 >= 1050.0 {
                let s0 = est_start + 1;
                let s1 = (n - 2).min(s0 + (n - est_start) / 2);
                if s1 >= s0 + 3 {
                    let mid = (s0 + s1) / 2;
                    let isl_hw = (widths[mid] * 0.14).clamp(55.0, 230.0);
                    let off = (if rng.next() < 0.5 { 1.0 } else { -1.0 }) * (widths[mid] * 0.24).max(isl_hw + 65.0);
                    let ring = build_streamlined_island(surf, &pts[s0..=s1], off, isl_hw, rng.next() * 91.0);
                    if ring.len() >= 5 {
                        shoal_islands.push((ring, RiverIslandKind::Alluvial));
                    }
                }
            }
        }
        RiverMouthKind::Ria => {
            // Winding drowned-valley ria: narrower exponential widening + irregular flooded side-coves.
            let lb = (surf.avg_cell_spacing_m * (0.9 + (mouth_flux / 260.0).clamp(0.0, 1.5)))
                .clamp(9000.0, 32_000.0);
            let w_fluv = *widths.last().unwrap_or(&160.0);
            let b0 = (w_fluv * (2.0 + 1.6 * rng.next())).clamp(300.0, 1700.0);
            let salt_l = rng.next() * 61.0;
            let salt_r = rng.next() * 89.0;
            for i in 0..n {
                let x = (dist_from_mouth[i] - 340.0).max(0.0);
                let exp_w = (-x / lb).exp();
                let target_w = w_fluv + (b0 - w_fluv) * exp_w;
                if exp_w > 0.05 {
                    let cove_l = 1.0 + 0.42 * surf.bank_roughness(pts[i][0], pts[i][1], 1400.0, salt_l).max(-0.2);
                    let cove_r = 1.0 + 0.42 * surf.bank_roughness(pts[i][0], pts[i][1], 1400.0, salt_r).max(-0.2);
                    let lw = (target_w * 0.5 * cove_l).max(widths[i] * 0.5);
                    let rw = (target_w * 0.5 * cove_r).max(widths[i] * 0.5);
                    left_hw[i] = lw;
                    right_hw[i] = rw;
                    widths[i] = lw + rw;
                }
                mouth_blends[i] = (-x / (lb * 0.80)).exp().clamp(0.0, 1.0);
            }
        }
        RiverMouthKind::Simple | RiverMouthKind::Lake => {
            // Natural narrow mouth: NO artificial cone, only smooth short color blend into ocean/lake.
            let blend_len = (widths.last().copied().unwrap_or(60.0) * 18.0).clamp(2500.0, 11_000.0);
            for i in 0..n {
                let x = (dist_from_mouth[i] - 340.0).max(0.0);
                mouth_blends[i] = (-x / blend_len).exp().clamp(0.0, 1.0);
            }
        }
        RiverMouthKind::Confluence | RiverMouthKind::Delta => {}
    }

    // 3. Record exact mouthOpeningSpan at coastline intersection for coastline mouth clipping.
    if mouth_wid >= 0 && n >= 2 && widths[n - 1] >= 75.0 {
        let shore_idx = if n >= 3 && mouth_kind != RiverMouthKind::Delta { n - 2 } else { n - 1 };
        let (nx, ny) = normal_at(surf, pts, shore_idx);
        let p = pts[shore_idx];
        mouth_opening_span = Some([
            surf.offset_m(p, nx * left_hw[shore_idx] * 1.28, ny * left_hw[shore_idx] * 1.28),
            surf.offset_m(p, -nx * right_hw[shore_idx] * 1.28, -ny * right_hw[shore_idx] * 1.28),
        ]);
    }

    // 4. Sweep unified RiverWaterPolygon ribbons for all contiguous reaches with width >= 46 m
    //    overlapping adjacent braid/island spans by 1 full segment so polygons weld seamlessly.
    let mut water_polygons = Vec::new();
    let mut i = 0usize;
    while i + 1 < n {
        let covered = poly_covered.get(i).copied().unwrap_or(false);
        if covered || widths[i] < 46.0 {
            i += 1;
            continue;
        }
        let start = i.saturating_sub(1);
        let mut end = i + 1;
        while end + 1 < n
            && !poly_covered.get(end).copied().unwrap_or(false)
            && widths[end] >= 40.0
        {
            end += 1;
        }
        let span_end = (end + 1).min(n - 1);
        if span_end >= start + 2 {
            let is_mouth_span = span_end + 2 >= n;
            let isl = if is_mouth_span { std::mem::take(&mut shoal_islands) } else { Vec::new() };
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

    OutletOutput {
        mouth_kind,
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
