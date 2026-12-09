//! True multi-thread braided river corridors (Rakaia / Brahmaputra style):
//! deflects the main stem itself sinuously across the braidplain alongside 2–3 interwoven
//! secondary threads and acute cross-braid ties wrapping dry alluvial & gravel islands.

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

/// Builds a true multi-thread braided river reach, organically weaving the main stem (`pts[start..=end]`)
/// itself through the braidplain alongside 2–3 interwoven secondary channels and acute cross-ties.
pub fn build_bank_first_braid(
    surf: &HydroSurface<'_>,
    pts: &mut [Point2D],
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

    let orig_spine: Vec<Point2D> = pts[start..=end].to_vec();
    let max_belt_hw = (span_m * (0.070 + 0.045 * rng.next())).clamp(520.0, 1650.0);

    // 1. Weave the main stem ITSELF organically inside the braidplain (never a rigid straight ruler!).
    let main_salt = rng.next() * 41.0;
    let main_phase = rng.next() * std::f64::consts::TAU;
    let mut main_woven = orig_spine.clone();
    for k in 1..seg_n - 1 {
        let u = k as f64 / (seg_n - 1) as f64;
        let s_u = (u * std::f64::consts::PI).sin();
        let env = s_u * s_u;
        let p = orig_spine[k];
        let (nx, ny) = unit_normal_at(surf, &orig_spine, k);
        let fbm = surf.bank_roughness(p[0], p[1], (span_m * 0.28).max(1800.0), main_salt);
        let weave = (u * 2.0 * std::f64::consts::PI + main_phase).sin() * 0.30 + fbm * 0.35;
        let off = max_belt_hw * 0.42 * env * weave;
        let cand = surf.offset_m(p, nx * off, ny * off);
        if surf.is_dry_land(cand[0], cand[1], surf.nearest_cell(cand[0], cand[1], 0)) {
            main_woven[k] = cand;
        }
    }
    smooth_channel_dry(surf, &mut main_woven, 2);
    pts[start..=end].copy_from_slice(&main_woven);

    let mut polys: Vec<RiverWaterPolygon> = Vec::new();
    let mut channels: Vec<RiverChannel> = Vec::new();
    let mut thread_paths: Vec<Vec<Point2D>> = Vec::new();

    // 2. Build 3 varied interwoven braided channels around the woven main stem.
    let specs: [(f64, f64, f64, f64); 3] = [
        (1.0, 0.70 + 0.16 * rng.next(), 1.8 + 0.7 * rng.next(), 0.30),
        (-1.0, 0.68 + 0.18 * rng.next(), 2.1 + 0.8 * rng.next(), 0.28),
        (1.0, 0.42 + 0.12 * rng.next(), 3.0 + 0.9 * rng.next(), 0.22),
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
            let env = s_u * s_u;
            let p = orig_spine[k];
            let (nx, ny) = unit_normal_at(surf, &orig_spine, k);
            let fbm = surf.bank_roughness(p[0], p[1], (span_m * 0.22).max(1800.0), salt);
            let weave = if ti == 2 {
                (u * wave_cycles * std::f64::consts::PI + phase).sin() * 0.75 + fbm * 0.42
            } else {
                base_sign * (0.56 + 0.36 * (u * wave_cycles * std::f64::consts::PI + phase).sin() + 0.28 * fbm)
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
                .clamp(22.0, (widths[idx] * 0.56).max(32.0));
            ch_w.push(w_loc);
        }
        if ch_pts.len() < 6 {
            continue;
        }
        smooth_channel_dry(surf, &mut ch_pts, 2);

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

    // 3. Acute diagonal cross-braid ties linking outer threads to the woven main stem.
    for ci in 0..2 {
        let Some(src_thread) = thread_paths.get(ci) else { continue };
        let k0 = ((0.22 + ci as f64 * 0.30 + rng.next() * 0.08) * (seg_n - 1) as f64).round() as usize;
        let k1 = (k0 + (seg_n / 5).max(3)).min(seg_n - 2);
        if k1 <= k0 + 2 || k1 >= src_thread.len() {
            continue;
        }
        let pa = src_thread[k0];
        let pb = main_woven[k1];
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
        let tie_w = (widths[start + k0] * 0.34).clamp(18.0, 52.0);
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

    // 4. Sweep woven main channel ribbon (with subtle gravel-bar point shoals where wide enough).
    let main_hw: Vec<f64> = (start..=end).map(|idx| (widths[idx] * 0.42).max(18.0)).collect();
    let blends = vec![0.0_f64; seg_n];
    let mut main_bars: Vec<(Vec<Point2D>, RiverIslandKind)> = Vec::new();
    let k_mid0 = seg_n / 3;
    let k_mid1 = (seg_n * 2) / 3;
    let min_main_hw = main_hw[k_mid0..=k_mid1].iter().copied().fold(f64::INFINITY, f64::min);
    if min_main_hw >= 55.0 {
        let bar_hw = (min_main_hw * 0.28).clamp(18.0, 44.0);
        let bar_ring = build_streamlined_island(
            surf,
            &main_woven[k_mid0..=k_mid1],
            min_main_hw * 0.42,
            bar_hw,
            rng.next() * 43.0,
        );
        if bar_ring.len() >= 5 {
            main_bars.push((bar_ring, RiverIslandKind::GravelBar));
        }
    }
    if let Some(main_poly) = sweep_river_ribbon(surf, &main_woven, &main_hw, &main_hw, &blends, 0, main_bars) {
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
