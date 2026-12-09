//! True multi-thread braided river corridors (Rakaia / Brahmaputra style) and long tangential
//! floodplain anabranches. Braids are composed of 3-4 distinct interwoven sinuous river channels
//! enclosing large dry alluvial & gravel islands (60-70% dry land/bars, never solid blue stamps!).

use super::bank_polygons::{build_streamlined_island, sweep_river_ribbon};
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

/// Builds a true multi-thread braided river reach: 2 interwoven outer/mid braided channels +
/// acute cross-braid threads weaving around large dry land & gravel-bar islands alongside the
/// navigable main stem (eliminating solid-blue capsule "stamps" completely!).
pub fn build_bank_first_braid(
    surf: &HydroSurface<'_>,
    pts: &[Point2D],
    flux: &[f64],
    widths: &[f64],
    start: usize,
    end: usize,
    rng: &mut Prng,
) -> Option<(Vec<RiverWaterPolygon>, Vec<RiverChannel>)> {
    let seg_n = end - start + 1;
    if seg_n < 8 {
        return None;
    }
    let mut span_m = 0.0;
    for k in start..end {
        span_m += surf.dist_m(pts[k], pts[k + 1]);
    }
    if span_m < 4000.0 {
        return None;
    }

    // Braidplain half-width scales organically to ~8..12% of reach length (580..1750 m wide corridor)
    // so interwoven braided channels & dry alluvial islands read unmistakably at z8..z10!
    let max_belt_hw = (span_m * (0.080 + 0.040 * rng.next())).clamp(580.0, 1750.0);
    let mut polys: Vec<RiverWaterPolygon> = Vec::new();
    let mut channels: Vec<RiverChannel> = Vec::new();
    let mut thread_paths: Vec<Vec<Point2D>> = Vec::new();

    // Build 3 staggered interwoven braided channels (left flank, right flank, and inner weaving thread)
    // that depart & rejoin tangentially (`sin²(pi*u)`) and weave around elongated dry islands!
    let specs: [(f64, f64, f64, f64); 3] = [
        (1.0, 0.72, 2.0, 0.30),  // left outer braid channel
        (-1.0, 0.78, 2.5, 0.28), // right outer braid channel
        (1.0, 0.40, 3.5, 0.22),  // inner cross-weaving braid thread
    ];

    for (ti, &(base_sign, amp_frac, wave_cycles, flux_share)) in specs.iter().enumerate() {
        let salt = rng.next() * 73.0 + ti as f64 * 17.0;
        let phase = rng.next() * std::f64::consts::TAU;
        let mut ch_pts = Vec::with_capacity(seg_n);
        let mut ch_flux = Vec::with_capacity(seg_n);
        let mut ch_w = Vec::with_capacity(seg_n);

        for k in 0..seg_n {
            let idx = start + k;
            let u = k as f64 / (seg_n - 1) as f64;
            let s_u = (u * std::f64::consts::PI).sin();
            let env = s_u * s_u; // 0-deg tangential split and rejoin!
            let p = pts[idx];
            let (nx, ny) = unit_normal_at(surf, pts, idx);
            let fbm = surf.bank_roughness(p[0], p[1], (span_m * 0.22).max(1800.0), salt);
            let weave = if ti == 2 {
                // Inner thread weaves gently back and forth across the braidplain.
                (u * wave_cycles * std::f64::consts::PI + phase).sin() * 0.75 + fbm * 0.35
            } else {
                // Outer threads stay on their flank while undulating organically in width.
                base_sign * (0.58 + 0.36 * (u * wave_cycles * std::f64::consts::PI + phase).sin() + 0.25 * fbm)
            };
            let off = max_belt_hw * amp_frac * env * weave;
            let mut cand = if k == 0 || k == seg_n - 1 {
                p
            } else {
                surf.offset_m(p, nx * off, ny * off)
            };
            if k > 0 && k + 1 < seg_n && !surf.is_dry_land(cand[0], cand[1], surf.nearest_cell(cand[0], cand[1], 0)) {
                cand = surf.offset_m(p, nx * off * 0.45, ny * off * 0.45);
                if !surf.is_dry_land(cand[0], cand[1], surf.nearest_cell(cand[0], cand[1], 0)) {
                    cand = p;
                }
            }
            ch_pts.push(cand);
            let f_loc = (flux[idx] * flux_share).max(6.0);
            ch_flux.push(f_loc);
            let w_loc = compute_river_width_meters(f_loc, surf.map_width_km)
                .clamp(22.0, (widths[idx] * 0.58).max(32.0));
            ch_w.push(w_loc);
        }
        if ch_pts.len() < 6 {
            continue;
        }
        smooth_channel_dry(surf, &mut ch_pts, 2);

        // Sweep slender water ribbon for this braid channel (with occasional sand/gravel bar shoals).
        let lhw: Vec<f64> = ch_w.iter().map(|&w| w * 0.5).collect();
        let blends = vec![0.0_f64; ch_pts.len()];
        if let Some(poly) = sweep_river_ribbon(surf, &ch_pts, &lhw, &lhw, &blends, 0, Vec::new()) {
            polys.push(poly);
        }

        let mut coords = Vec::with_capacity(ch_pts.len() * 2);
        for p in &ch_pts {
            coords.push(p[0] as f32);
            coords.push(p[1] as f32);
        }
        channels.push(RiverChannel {
            kind: RiverChannelKind::Braid,
            coordinates: Float32Array::from(coords),
            discharge_at_vertex: Float32Array::from(ch_flux.iter().map(|&v| v as f32).collect::<Vec<_>>()),
            width_meters_at_vertex: Float32Array::from(ch_w.iter().map(|&v| v as f32).collect::<Vec<_>>()),
            mouth_blend_at_vertex: None,
            mouth_waterbody_id: -1,
            mouth_opening_span: None,
            navigable: false,
        });
        thread_paths.push(ch_pts);
    }

    if channels.len() < 2 {
        return None;
    }

    // Add 2..3 acute diagonal cross-braid connecting channels linking outer threads to the main stem,
    // creating authentic multi-island braided diamond cells (just like Rakaia & Brahmaputra!).
    for ci in 0..2 {
        let Some(src_thread) = thread_paths.get(ci) else { continue };
        let k0 = ((0.24 + ci as f64 * 0.28) * (seg_n - 1) as f64).round() as usize;
        let k1 = (k0 + (seg_n / 5).max(3)).min(seg_n - 2);
        if k1 <= k0 + 2 || k1 >= src_thread.len() {
            continue;
        }
        let pa = src_thread[k0];
        let pb = pts[start + k1];
        let steps = 6usize;
        let mut tie = Vec::with_capacity(steps + 1);
        let mut ok = true;
        for s in 0..=steps {
            let t = s as f64 / steps as f64;
            let p = [pa[0] + (pb[0] - pa[0]) * t, pa[1] + (pb[1] - pa[1]) * t];
            if s > 0 && s < steps && !surf.is_dry_land(p[0], p[1], surf.nearest_cell(p[0], p[1], 0)) {
                ok = false;
                break;
            }
            tie.push(p);
        }
        if !ok {
            continue;
        }
        let tie_w = (widths[start + k0] * 0.34).clamp(18.0, 56.0);
        let lhw = vec![tie_w * 0.5; tie.len()];
        let blends = vec![0.0_f64; tie.len()];
        if let Some(poly) = sweep_river_ribbon(surf, &tie, &lhw, &lhw, &blends, 0, Vec::new()) {
            polys.push(poly);
        }
        let mut coords = Vec::with_capacity(tie.len() * 2);
        for p in &tie {
            coords.push(p[0] as f32);
            coords.push(p[1] as f32);
        }
        channels.push(RiverChannel {
            kind: RiverChannelKind::Braid,
            coordinates: Float32Array::from(coords),
            discharge_at_vertex: Float32Array::from(vec![(flux[start + k0] * 0.18) as f32; tie.len()]),
            width_meters_at_vertex: Float32Array::from(vec![tie_w as f32; tie.len()]),
            mouth_blend_at_vertex: None,
            mouth_waterbody_id: -1,
            mouth_opening_span: None,
            navigable: false,
        });
    }

    // Add a couple of subtle gravel-bar point-shoals along the widest main-stem braid bends
    // (tagged `GravelBar` so `river-bars` adds subtle alluvial shingle shading alongside the woven channels).
    let main_hw: Vec<f64> = (start..=end).map(|idx| (widths[idx] * 0.52).max(20.0)).collect();
    let blends = vec![0.0_f64; seg_n];
    let mut main_bars: Vec<(Vec<Point2D>, RiverIslandKind)> = Vec::new();
    let k_mid0 = seg_n / 3;
    let k_mid1 = (seg_n * 2) / 3;
    let min_main_hw = main_hw[k_mid0..=k_mid1].iter().copied().fold(f64::INFINITY, f64::min);
    if min_main_hw >= 55.0 {
        let bar_hw = (min_main_hw * 0.28).clamp(18.0, 48.0);
        let bar_ring = build_streamlined_island(
            surf,
            &pts[(start + k_mid0)..=(start + k_mid1)],
            min_main_hw * 0.42,
            bar_hw,
            rng.next() * 43.0,
        );
        if bar_ring.len() >= 5 {
            main_bars.push((bar_ring, RiverIslandKind::GravelBar));
        }
    }
    if let Some(main_poly) = sweep_river_ribbon(surf, &pts[start..=end], &main_hw, &main_hw, &blends, 0, main_bars) {
        polys.push(main_poly);
    }

    Some((polys, channels))
}

fn smooth_channel_dry(surf: &HydroSurface<'_>, pts: &mut [Point2D], passes: usize) {
    if pts.len() < 5 {
        return;
    }
    for _ in 0..passes {
        let prev = pts.to_vec();
        for k in 1..pts.len() - 1 {
            let c = [
                0.25 * prev[k - 1][0] + 0.50 * prev[k][0] + 0.25 * prev[k + 1][0],
                0.25 * prev[k - 1][1] + 0.50 * prev[k][1] + 0.25 * prev[k + 1][1],
            ];
            if surf.is_dry_land(c[0], c[1], surf.nearest_cell(c[0], c[1], 0)) {
                pts[k] = c;
            }
        }
    }
}

/// Builds a long tangential floodplain anabranch (`13..34 km`, exact 0° tangential takeoff/rejoin
/// via `sin²(pi*u)` and max departure slope `<= 25°`) enclosing a broad streamlined alluvial island.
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
    let mut span_m = 0.0;
    for k in start..end {
        span_m += surf.dist_m(pts[k], pts[k + 1]);
    }
    if span_m < 9500.0 {
        return None;
    }

    let side_sign = if rng.next() < 0.5 { 1.0 } else { -1.0 };
    let sec_share = 0.28 + 0.14 * rng.next();
    let main_scale = (1.0 - sec_share).sqrt();
    let bow_hi = (surf.avg_cell_spacing_m * 0.42).min(span_m * 0.15).max(1200.0);
    let max_bow = (span_m * (0.10 + 0.05 * rng.next())).clamp(1200.0, bow_hi);
    let salt = rng.next() * 37.0;

    let mut ch_pts = Vec::with_capacity(seg_n);
    let mut ch_flux = Vec::with_capacity(seg_n);
    let mut ch_widths = Vec::with_capacity(seg_n);

    for k in 0..seg_n {
        let idx = start + k;
        let u = k as f64 / (seg_n - 1) as f64;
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

    smooth_channel_dry(surf, &mut ch_pts, 2);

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
