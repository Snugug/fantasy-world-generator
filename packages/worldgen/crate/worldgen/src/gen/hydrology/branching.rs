//! Terrain-driven multi-channel river branching:
//! - Streamlined mid-river islands (`island-split`) with unequal channel widths
//! - Floodplain anabranches (`anabranch`) spanning 1..2.5 meander wavelengths
//! - Bank-first Leopold–Wolman braided corridors (`braid`) with strictly disjoint gravel bars.

use super::bank_polygons::{build_streamlined_island, sweep_river_ribbon};
use super::branching_braid::{build_anabranch, build_bank_first_braid, unit_normal_at};
use super::terrain_surface::HydroSurface;
use crate::core::{Prng, RiverChannel, RiverChannelKind, RiverIslandKind, RiverWaterPolygon};
use crate::gen::spline::Point2D;
use fmg_js::jsb::Float32Array;

pub struct BranchingOutput {
    pub channels: Vec<RiverChannel>,
    pub water_polygons: Vec<RiverWaterPolygon>,
    /// Marks main-stem vertices already covered by a branching `RiverWaterPolygon` (braid/island).
    pub poly_covered: Vec<bool>,
}

/// Generates non-overlapping `island-split`, `anabranch`, and bank-first `braid` formations
/// along a river's main stem, adjusting `widths` in place to conserve split discharge.
pub fn generate_river_branching(
    surf: &HydroSurface<'_>,
    pts: &[Point2D],
    flux: &[f64],
    widths: &mut [f64],
    slopes: &[f64],
    waterfall_verts: &[usize],
    river_nav_threshold: f64,
    rng: &mut Prng,
) -> BranchingOutput {
    let n = pts.len();
    let mut channels = Vec::new();
    let mut water_polygons = Vec::new();
    let mut occupied = vec![false; n];
    let mut poly_covered = vec![false; n];

    if n < 18 {
        return BranchingOutput { channels, water_polygons, poly_covered };
    }

    // Reserve ends (source/mouth/delta apex) and immediate waterfall zones.
    let head_guard = (n / 10).max(4).min(n);
    let tail_guard = (n / 8).max(6).min(n);
    for i in 0..head_guard {
        occupied[i] = true;
    }
    for i in n.saturating_sub(tail_guard)..n {
        occupied[i] = true;
    }
    for &wv in waterfall_verts {
        let lo = wv.saturating_sub(4);
        let hi = (wv + 5).min(n);
        for k in lo..hi {
            occupied[k] = true;
        }
    }

    let mut cum_s = vec![0.0_f64; n];
    for i in 1..n {
        cum_s[i] = cum_s[i - 1] + surf.dist_m(pts[i - 1], pts[i]);
    }

    // 1. Bank-first braided corridors (calibrated Leopold & Wolman piedmont/outwash regime).
    let mut i = head_guard;
    let mut braid_count = 0usize;
    while i + 10 < n - tail_guard && braid_count < 2 {
        if occupied[i] {
            i += 1;
            continue;
        }
        let f = flux[i];
        let s = slopes[i];
        let q_bkf = (f * 22.0).max(1.0);
        // Mesh-calibrated Leopold-Wolman piedmont/outwash threshold (~0.0016..0.0048 on 13.4 km cells).
        let s_crit = (0.0135 * q_bkf.powf(-0.24)).clamp(0.0016, 0.0050);
        if f >= 28.0 && s >= s_crit && s <= 0.018 {
            let start = i;
            let mut end = i + 5;
            let max_braid_len = (widths[start] * 64.0).clamp(11_000.0, 24_000.0);
            // Once triggered on the piedmont slope break, a gravel-outwash braidplain extends
            // naturally across the lower piedmont apron (`slopes >= s_crit * 0.14`).
            while end + 2 < n - tail_guard
                && !occupied[end]
                && cum_s[end] - cum_s[start] < max_braid_len
                && slopes[end] >= s_crit * 0.14
                && slopes[end] <= 0.018
            {
                end += 1;
            }
            let span_m = cum_s[end] - cum_s[start];
            if end >= start + 8 && span_m >= (widths[start] * 14.0).max(4500.0) {
                if let Some((poly, threads)) =
                    build_bank_first_braid(surf, pts, flux, widths, start, end, rng)
                {
                    water_polygons.push(poly);
                    channels.extend(threads);
                    for k in start..=end {
                        occupied[k] = true;
                        poly_covered[k] = true;
                    }
                    // Conserve main-stem visual stroke width across braid reach
                    for k in (start + 1)..end {
                        widths[k] *= 0.62;
                    }
                    braid_count += 1;
                    i = end + 6;
                    continue;
                }
            }
        }
        i += 2;
    }

    // 2. Floodplain anabranches on flat major lowlands.
    let mut anabranch_count = 0usize;
    let mut i = head_guard;
    while i + 16 < n - tail_guard && anabranch_count < 2 {
        if occupied[i] || flux[i] < 72.0 || slopes[i] > 0.0019 {
            i += 3;
            continue;
        }
        if rng.next() > 0.38 {
            i += 10;
            continue;
        }
        let target_len = (widths[i] * 68.0).clamp(13_500.0, 34_000.0);
        let mut end = i + 12;
        while end + 2 < n - tail_guard && !occupied[end] && cum_s[end] - cum_s[i] < target_len {
            end += 1;
        }
        if end >= i + 14 && !occupied[end] && cum_s[end] - cum_s[i] >= 10_500.0 {
            if let Some((ch, poly)) = build_anabranch(surf, pts, flux, widths, i, end, river_nav_threshold, rng) {
                channels.push(ch);
                if let Some(p) = poly {
                    water_polygons.push(p);
                }
                for k in i..=end {
                    occupied[k] = true;
                }
                anabranch_count += 1;
                i = end + 10;
                continue;
            }
        }
        i += 6;
    }

    // 3. Streamlined mid-river islands (asymmetric split + explicit CW alluvial island hole).
    let mut island_count = 0usize;
    let mut i = head_guard;
    while i + 8 < n - tail_guard && island_count < 4 {
        if occupied[i] || flux[i] < 45.0 || slopes[i] > 0.0036 {
            i += 2;
            continue;
        }
        if rng.next() > 0.42 {
            i += 7;
            continue;
        }
        let w_trunk = widths[i];
        let island_w = (w_trunk * (1.45 + 0.95 * rng.next())).max(190.0);
        let target_len = (island_w * (3.4 + 1.5 * rng.next())).clamp(1200.0, 9500.0);
        let mut end = i + 4;
        while end + 1 < n - tail_guard && !occupied[end] && cum_s[end] - cum_s[i] < target_len {
            end += 1;
        }
        let span_m = cum_s[end] - cum_s[i];
        if end >= i + 5 && !occupied[end] && span_m >= island_w * 2.8 {
            if let Some((poly, side_ch)) =
                build_island_split(surf, pts, flux, widths, i, end, island_w, river_nav_threshold, rng)
            {
                water_polygons.push(poly);
                channels.push(side_ch);
                for k in i..=end {
                    occupied[k] = true;
                    poly_covered[k] = true;
                }
                island_count += 1;
                i = end + 8;
                continue;
            }
        }
        i += 4;
    }

    BranchingOutput { channels, water_polygons, poly_covered }
}

fn build_island_split(
    surf: &HydroSurface<'_>,
    pts: &[Point2D],
    flux: &[f64],
    widths: &mut [f64],
    start: usize,
    end: usize,
    island_w_m: f64,
    nav_threshold: f64,
    rng: &mut Prng,
) -> Option<(RiverWaterPolygon, RiverChannel)> {
    let seg_n = end - start + 1;
    let side_sign = if rng.next() < 0.5 { 1.0 } else { -1.0 };
    let sec_share = 0.30 + 0.12 * rng.next(); // 30..42% secondary arm
    let main_share = 1.0 - sec_share;
    let main_scale = main_share.sqrt();
    let sec_scale = sec_share.sqrt();

    let mut side_pts = Vec::with_capacity(seg_n);
    let mut side_flux = Vec::with_capacity(seg_n);
    let mut side_widths = Vec::with_capacity(seg_n);
    let mut left_hw = Vec::with_capacity(seg_n);
    let mut right_hw = Vec::with_capacity(seg_n);
    let blends = vec![0.0_f64; seg_n];

    let mut dry_ok = true;
    for k in 0..seg_n {
        let idx = start + k;
        let u = k as f64 / (seg_n - 1) as f64;
        let env = (u * std::f64::consts::PI).sin().powf(0.85);
        let p = pts[idx];
        let (nx, ny) = unit_normal_at(surf, pts, idx);
        let w_orig = widths[idx];
        let w_main = (w_orig * (1.0 - (1.0 - main_scale) * env)).max(12.0);
        let w_sec = (w_orig * sec_scale * (0.35 + 0.65 * env)).max(10.0);

        // Island center sits slightly toward the secondary side so main thalweg stays smoother.
        let sec_offset = side_sign * (0.5 * w_main + island_w_m + 0.5 * w_sec) * env;
        let cand = surf.offset_m(p, nx * sec_offset, ny * sec_offset);
        if k > 0 && k + 1 < seg_n && !surf.is_dry_land(cand[0], cand[1], surf.nearest_cell(cand[0], cand[1], 0)) {
            dry_ok = false;
            break;
        }
        side_pts.push(cand);
        side_flux.push(flux[idx] * sec_share);
        side_widths.push(w_sec);

        let outer_main = 0.5 * w_main;
        let outer_sec = (0.5 * w_main + island_w_m + w_sec) * env + 0.5 * w_orig * (1.0 - env);
        if side_sign > 0.0 {
            left_hw.push(outer_sec);
            right_hw.push(outer_main.max(0.5 * w_orig * (1.0 - env) + outer_main * env));
        } else {
            left_hw.push(outer_main.max(0.5 * w_orig * (1.0 - env) + outer_main * env));
            right_hw.push(outer_sec);
        }
    }
    if !dry_ok {
        return None;
    }

    // Build streamlined hydrodynamic dry island strictly inside the split envelope.
    let isl_lo = start + 1;
    let isl_hi = end - 1;
    let spine = &pts[isl_lo..=isl_hi];
    let island_center_off = side_sign * (0.5 * widths[(start + end) / 2] * main_scale + 0.5 * island_w_m);
    let island_ring = build_streamlined_island(surf, spine, island_center_off, island_w_m * 0.44, rng.next() * 20.0);
    if island_ring.len() < 5 {
        return None;
    }

    let poly = sweep_river_ribbon(
        surf,
        &pts[start..=end],
        &left_hw,
        &right_hw,
        &blends,
        0,
        vec![(island_ring, RiverIslandKind::Alluvial)],
    )?;
    if poly.islands.is_empty() {
        return None;
    }

    // Apply discharge conservation to main-stem widths over the split reach.
    for k in 1..seg_n - 1 {
        let u = k as f64 / (seg_n - 1) as f64;
        let env = (u * std::f64::consts::PI).sin().powf(0.85);
        widths[start + k] *= 1.0 - (1.0 - main_scale) * env;
    }

    let mut coords_f32 = Vec::with_capacity(seg_n * 2);
    for p in &side_pts {
        coords_f32.push(p[0] as f32);
        coords_f32.push(p[1] as f32);
    }
    let avg_sec_flux = side_flux.iter().sum::<f64>() / seg_n as f64;
    let channel = RiverChannel {
        kind: RiverChannelKind::IslandSplit,
        coordinates: Float32Array::from(coords_f32),
        discharge_at_vertex: Float32Array::from(side_flux.iter().map(|&v| v as f32).collect::<Vec<_>>()),
        width_meters_at_vertex: Float32Array::from(side_widths.iter().map(|&v| v as f32).collect::<Vec<_>>()),
        mouth_blend_at_vertex: None,
        mouth_waterbody_id: -1,
        mouth_opening_span: None,
        navigable: avg_sec_flux >= nav_threshold,
    };
    Some((poly, channel))
}
