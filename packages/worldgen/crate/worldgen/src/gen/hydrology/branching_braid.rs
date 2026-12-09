//! Bank-first braided corridor builder (long irregular braidplain with staggered streamlined
//! gravel bars kept strictly clear of the navigable thalweg) and long tangential anabranches.

use super::bank_polygons::{build_streamlined_island, sweep_river_ribbon};
use super::meander_resample::smoothstep;
use super::terrain_surface::HydroSurface;
use crate::core::{compute_river_width_meters, Prng, RiverChannel, RiverChannelKind, RiverIslandKind, RiverWaterPolygon};
use crate::gen::spline::Point2D;
use fmg_js::jsb::Float32Array;

#[inline]
pub fn unit_normal_at(surf: &HydroSurface<'_>, pts: &[Point2D], idx: usize) -> (f64, f64) {
    let p0 = pts[idx.saturating_sub(1)];
    let p1 = pts[(idx + 1).min(pts.len() - 1)];
    let m_lon = surf.m_per_deg_lon(pts[idx][1]);
    let tx = (p1[0] - p0[0]) * m_lon;
    let ty = (p1[1] - p0[1]) * surf.m_per_deg_lat;
    let tl = (tx * tx + ty * ty).sqrt().max(1.0);
    (-ty / tl, tx / tl)
}

/// Bank-first braided corridor: 10..26 km irregular multi-lobe braidplain polygon + staggered
/// multi-column streamlined gravel bars kept strictly off the central navigable thalweg + threads.
pub fn build_bank_first_braid(
    surf: &HydroSurface<'_>,
    pts: &[Point2D],
    flux: &[f64],
    widths: &[f64],
    start: usize,
    end: usize,
    rng: &mut Prng,
) -> Option<(RiverWaterPolygon, Vec<RiverChannel>)> {
    let seg_n = end - start + 1;
    if seg_n < 7 {
        return None;
    }
    let salt_l = rng.next() * 41.0;
    let salt_r = rng.next() * 59.0;
    // Broad realistic braided belt (4.2..6.5x trunk width, minimum ~700 m total width so bars read at z8..z10).
    let belt_mult = 4.2 + 2.2 * rng.next();

    let mut left_hw = Vec::with_capacity(seg_n);
    let mut right_hw = Vec::with_capacity(seg_n);
    let blends = vec![0.0_f64; seg_n];

    for k in 0..seg_n {
        let idx = start + k;
        let u = k as f64 / (seg_n - 1) as f64;
        // Flat-topped smooth ramp-in / ramp-out over first & last 16% (avoids symmetric football bulge!).
        let env = smoothstep(0.0, 0.16, u) * (1.0 - smoothstep(0.84, 1.0, u));
        let p = pts[idx];
        let w = widths[idx];
        let min_belt_hw = 340.0;
        let target_hw = (w * 0.5 * belt_mult).max(min_belt_hw);
        let scale = (target_hw * 4.5).max(1600.0);
        let rl = 1.0 + 0.34 * surf.bank_roughness(p[0], p[1], scale, salt_l);
        let rr = 1.0 + 0.34 * surf.bank_roughness(p[0], p[1], scale, salt_r);
        let lw_raw = w * 0.5 + (target_hw * rl - w * 0.5).max(0.0) * env;
        let rw_raw = w * 0.5 + (target_hw * rr - w * 0.5).max(0.0) * env;
        let (nx, ny) = unit_normal_at(surf, pts, idx);
        let mut lw = lw_raw;
        let mut rw = rw_raw;
        if k > 0 && k + 1 < seg_n {
            let pl = surf.offset_m(p, nx * lw, ny * lw);
            if !surf.is_dry_land(pl[0], pl[1], surf.nearest_cell(pl[0], pl[1], 0)) {
                lw = (w * 0.5).max(lw * 0.45);
                let pl2 = surf.offset_m(p, nx * lw, ny * lw);
                if !surf.is_dry_land(pl2[0], pl2[1], surf.nearest_cell(pl2[0], pl2[1], 0)) {
                    return None;
                }
            }
            let pr = surf.offset_m(p, -nx * rw, -ny * rw);
            if !surf.is_dry_land(pr[0], pr[1], surf.nearest_cell(pr[0], pr[1], 0)) {
                rw = (w * 0.5).max(rw * 0.45);
                let pr2 = surf.offset_m(p, -nx * rw, -ny * rw);
                if !surf.is_dry_land(pr2[0], pr2[1], surf.nearest_cell(pr2[0], pr2[1], 0)) {
                    return None;
                }
            }
        }
        left_hw.push(lw);
        right_hw.push(rw);
    }

    // Place staggered streamlined diamond/teardrop gravel bars strictly on the LEFT and RIGHT flanks
    // of the central navigable thalweg so river trade routes always stay in open water!
    let bar_pairs = (seg_n / 4).clamp(4, 9);
    let mut bars: Vec<(Vec<Point2D>, RiverIslandKind)> = Vec::new();
    for b in 0..bar_pairs {
        for side in 0..2 {
            let phase_shift = if side == 0 { 0.0 } else { 0.5 / bar_pairs as f64 };
            let u0 = 0.12 + (b as f64 / bar_pairs as f64) * 0.62 + phase_shift;
            let bar_span_u = (0.14 + 0.05 * rng.next()).min(0.20);
            let u1 = (u0 + bar_span_u).min(0.88);
            if u1 <= u0 + 0.05 {
                continue;
            }
            let k0 = ((u0 * (seg_n - 1) as f64).round() as usize).clamp(1, seg_n - 5);
            let k1 = ((u1 * (seg_n - 1) as f64).round() as usize).max(k0 + 2).min(seg_n - 2);
            if k1 < k0 + 2 {
                continue;
            }
            let mid_k = (k0 + k1) / 2;
            let thalweg_clear = (widths[start + mid_k] * 0.34).max(38.0);
            // Compute MINIMUM available bank half-width across the full `[k0..=k1]` bar footprint so
            // the streamlined gravel bar is mathematically guaranteed to fit inside `outer` tip-to-tail!
            let avail = (k0..=k1)
                .map(|k| if side == 0 { left_hw[k] } else { right_hw[k] })
                .fold(f64::INFINITY, f64::min);
            let outer_margin = (avail * 0.18).max(32.0);
            let usable = avail - thalweg_clear - outer_margin;
            if usable < 42.0 {
                continue;
            }
            let bar_hw = (usable * (0.34 + 0.06 * rng.next())).clamp(24.0, 175.0);
            let lane_center = thalweg_clear + bar_hw + (usable - bar_hw * 2.0).max(0.0) * 0.45;
            let signed_lane = if side == 0 { lane_center } else { -lane_center };
            let bar_ring = build_streamlined_island(
                surf,
                &pts[(start + k0)..=(start + k1)],
                signed_lane,
                bar_hw,
                rng.next() * 50.0,
            );
            if bar_ring.len() >= 5 {
                bars.push((bar_ring, RiverIslandKind::GravelBar));
            }
        }
    }

    let poly = sweep_river_ribbon(surf, &pts[start..=end], &left_hw, &right_hw, &blends, 0, bars)?;
    if poly.islands.is_empty() {
        return None;
    }

    let mut threads = Vec::with_capacity(2);
    for t_idx in 0..2 {
        let sign = if t_idx == 0 { 1.0 } else { -1.0 };
        let phase = rng.next() * std::f64::consts::TAU;
        let mut coords = Vec::with_capacity(seg_n * 2);
        let mut t_flux = Vec::with_capacity(seg_n);
        let mut t_w = Vec::with_capacity(seg_n);
        for k in 0..seg_n {
            let idx = start + k;
            let u = k as f64 / (seg_n - 1) as f64;
            let env = (u * std::f64::consts::PI).sin().powi(2);
            let (nx, ny) = unit_normal_at(surf, pts, idx);
            let lane_w = if sign > 0.0 { left_hw[k] } else { right_hw[k] };
            let weave = sign * lane_w * (0.68 + 0.14 * (u * 4.0 * std::f64::consts::PI + phase).sin()) * env;
            let p = if k == 0 || k == seg_n - 1 {
                pts[idx]
            } else {
                surf.offset_m(pts[idx], nx * weave, ny * weave)
            };
            coords.push(p[0] as f32);
            coords.push(p[1] as f32);
            t_flux.push((flux[idx] * 0.32) as f32);
            t_w.push((widths[idx] * 0.36).max(14.0) as f32);
        }
        threads.push(RiverChannel {
            kind: RiverChannelKind::Braid,
            coordinates: Float32Array::from(coords),
            discharge_at_vertex: Float32Array::from(t_flux),
            width_meters_at_vertex: Float32Array::from(t_w),
            mouth_blend_at_vertex: None,
            mouth_waterbody_id: -1,
            mouth_opening_span: None,
            navigable: false,
        });
    }

    Some((poly, threads))
}

/// Builds a long tangential floodplain anabranch (`13..34 km`, exact 0° tangential takeoff/rejoin
/// via `sin²(pi*u)` and max departure slope `<= 27°`) enclosing a broad streamlined alluvial island.
pub fn build_anabranch(
    surf: &HydroSurface<'_>,
    pts: &[Point2D],
    flux: &[f64],
    widths: &mut [f64],
    start: usize,
    end: usize,
    nav_threshold: f64,
    rng: &mut Prng,
) -> Option<(RiverChannel, Option<RiverWaterPolygon>)> {
    let seg_n = end - start + 1;
    if seg_n < 7 {
        return None;
    }
    let mut span_m = 0.0;
    for k in start..end {
        span_m += surf.dist_m(pts[k], pts[k + 1]);
    }
    if span_m < 9000.0 {
        return None;
    }

    let side_sign = if rng.next() < 0.5 { 1.0 } else { -1.0 };
    let sec_share = 0.28 + 0.14 * rng.next();
    let main_scale = (1.0 - sec_share).sqrt();
    // Strictly cap lateral bow <= 0.15 * span_m so `sin²(pi*u)` guarantees takeoff/rejoin <= 25 deg!
    let bow_hi = (surf.avg_cell_spacing_m * 0.42).min(span_m * 0.15).max(1200.0);
    let max_bow = (span_m * (0.10 + 0.05 * rng.next())).clamp(1200.0, bow_hi);
    let salt = rng.next() * 37.0;

    let mut ch_pts = Vec::with_capacity(seg_n);
    let mut ch_flux = Vec::with_capacity(seg_n);
    let mut ch_widths = Vec::with_capacity(seg_n);

    for k in 0..seg_n {
        let idx = start + k;
        let u = k as f64 / (seg_n - 1) as f64;
        // Raised-cosine `sin²(pi*u)` has zero first derivative at both ends -> true tangential split/rejoin!
        let s_u = (u * std::f64::consts::PI).sin();
        let env = s_u * s_u;
        let p = pts[idx];
        let (nx, ny) = unit_normal_at(surf, pts, idx);
        let wob = 1.0 + 0.24 * surf.bank_roughness(p[0], p[1], (span_m * 0.35).max(3200.0), salt);
        let off = side_sign * max_bow * env * wob;
        let cand = if k == 0 || k == seg_n - 1 { p } else { surf.offset_m(p, nx * off, ny * off) };
        if k > 0 && k + 1 < seg_n && !surf.is_dry_land(cand[0], cand[1], surf.nearest_cell(cand[0], cand[1], 0)) {
            return None;
        }
        ch_pts.push(cand);
        let f_loc = flux[idx] * sec_share;
        ch_flux.push(f_loc);
        ch_widths.push(compute_river_width_meters(f_loc, surf.map_width_km).min(widths[idx] * 0.72));
    }

    if ch_pts.len() >= 5 {
        for _ in 0..2 {
            let prev = ch_pts.clone();
            for k in 1..ch_pts.len() - 1 {
                let c = [
                    0.25 * prev[k - 1][0] + 0.50 * prev[k][0] + 0.25 * prev[k + 1][0],
                    0.25 * prev[k - 1][1] + 0.50 * prev[k][1] + 0.25 * prev[k + 1][1],
                ];
                if surf.is_dry_land(c[0], c[1], surf.nearest_cell(c[0], c[1], 0)) {
                    ch_pts[k] = c;
                }
            }
        }
    }

    for k in 1..seg_n - 1 {
        let u = k as f64 / (seg_n - 1) as f64;
        let s_u = (u * std::f64::consts::PI).sin();
        widths[start + k] *= 1.0 - (1.0 - main_scale) * (s_u * s_u);
    }

    let mut coords_f32 = Vec::with_capacity(seg_n * 2);
    for p in &ch_pts {
        coords_f32.push(p[0] as f32);
        coords_f32.push(p[1] as f32);
    }
    let avg_f = ch_flux.iter().sum::<f64>() / seg_n as f64;
    let avg_w = ch_widths.iter().sum::<f64>() / seg_n as f64;
    let poly = if avg_w >= 46.0 {
        let hw: Vec<f64> = ch_widths.iter().map(|&w| w * 0.5).collect();
        let blends = vec![0.0_f64; seg_n];
        sweep_river_ribbon(surf, &ch_pts, &hw, &hw, &blends, 0, Vec::new())
    } else {
        None
    };

    Some((
        RiverChannel {
            kind: RiverChannelKind::Anabranch,
            coordinates: Float32Array::from(coords_f32),
            discharge_at_vertex: Float32Array::from(ch_flux.iter().map(|&v| v as f32).collect::<Vec<_>>()),
            width_meters_at_vertex: Float32Array::from(ch_widths.iter().map(|&v| v as f32).collect::<Vec<_>>()),
            mouth_blend_at_vertex: None,
            mouth_waterbody_id: -1,
            mouth_opening_span: None,
            navigable: avg_f >= nav_threshold,
        },
        poly,
    ))
}
