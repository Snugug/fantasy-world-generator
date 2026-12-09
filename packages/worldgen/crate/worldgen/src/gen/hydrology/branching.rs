//! Terrain- and curvature-driven multi-channel river branching:
//! - True multi-thread braided corridors (`braid`) that deflect the main stem itself through
//!   interwoven channels and dry alluvial/gravel islands
//! - Rare, organically asymmetric mid-river alluvial islands (`island-split`) sculpted by fBm
//!   bank deflection — zero fixed-shape stamped loops or alternating pairs.

use super::bank_polygons::{build_streamlined_island, sweep_river_ribbon};
use super::branching_braid::{build_bank_first_braid, unit_normal_at};
use super::terrain_surface::HydroSurface;
use crate::core::{Prng, RiverChannel, RiverChannelKind, RiverIslandKind, RiverWaterPolygon};
use crate::gen::spline::Point2D;
use fmg_js::jsb::Float32Array;

pub struct BranchingOutput {
    pub channels: Vec<RiverChannel>,
    pub water_polygons: Vec<RiverWaterPolygon>,
    /// Marks main-stem vertices already covered by a branching `RiverWaterPolygon`.
    pub poly_covered: Vec<bool>,
}

/// Generates non-overlapping `braid` and asymmetric `island-split` formations along a river's
/// main stem, deforming `pts` and conserving `widths` in place as genuine channel geometry.
#[allow(clippy::too_many_arguments)]
pub fn generate_river_branching(
    surf: &HydroSurface<'_>,
    pts: &mut [Point2D],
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

    let head_guard = (n / 10).max(4).min(n);
    let tail_guard = (n / 7).max(8).min(n);
    for k in 0..head_guard {
        occupied[k] = true;
    }
    for k in n.saturating_sub(tail_guard)..n {
        occupied[k] = true;
    }
    for &wv in waterfall_verts {
        let lo = wv.saturating_sub(5);
        let hi = (wv + 6).min(n);
        for k in lo..hi {
            occupied[k] = true;
        }
    }

    let mut cum_s = vec![0.0_f64; n];
    for i in 1..n {
        cum_s[i] = cum_s[i - 1] + surf.dist_m(pts[i - 1], pts[i]);
    }

    // 1. True multi-thread braided corridors on piedmont/outwash reaches (main stem itself weaves!).
    let mut i = head_guard;
    let mut braid_count = 0usize;
    while i + 12 < n - tail_guard && braid_count < 2 {
        if occupied[i] {
            i += 1;
            continue;
        }
        let f = flux[i];
        let s = slopes[i];
        let q_bkf = (f * 22.0).max(1.0);
        let s_crit = (0.0110 * q_bkf.powf(-0.24)).clamp(0.0011, 0.0042);
        if f >= 24.0 && s >= s_crit && s <= 0.018 {
            let start = i;
            let mut end = i + 6;
            let max_braid_len = (widths[start] * 85.0).clamp(11_000.0, 26_000.0);
            while end + 2 < n - tail_guard
                && !occupied[end]
                && cum_s[end] - cum_s[start] < max_braid_len
                && slopes[end] >= s_crit * 0.08
                && slopes[end] <= 0.018
            {
                end += 1;
            }
            let span_m = cum_s[end] - cum_s[start];
            if end >= start + 8 && span_m >= 4200.0 {
                if let Some((b_polys, threads)) =
                    build_bank_first_braid(surf, pts, flux, widths, start, end, rng)
                {
                    water_polygons.extend(b_polys);
                    channels.extend(threads);
                    for k in start..=end {
                        occupied[k] = true;
                        poly_covered[k] = true;
                    }
                    for k in (start + 1)..end {
                        widths[k] *= 0.64;
                    }
                    braid_count += 1;
                    i = end + 12;
                    continue;
                }
            }
        }
        i += 2;
    }

    // 2. Organic asymmetric mid-river alluvial islands on wide lowland reaches (varied count 0..3,
    //    varied length & fBm-sculpted asymmetry — NEVER fixed paired bows on a straight trunk).
    let max_islands = match (rng.next() * 4.0).floor() as usize {
        0 => 0,
        1 => 1,
        2 => 2,
        _ => 3,
    };
    let mut island_count = 0usize;
    let mut i = head_guard;
    while i + 12 < n - tail_guard && island_count < max_islands {
        if occupied[i] || flux[i] < 85.0 || widths[i] < 110.0 || slopes[i] > 0.0022 {
            i += 5;
            continue;
        }
        if rng.next() > 0.22 {
            i += 18;
            continue;
        }
        let w_trunk = widths[i];
        let island_w = (w_trunk * (0.85 + 1.15 * rng.next())).clamp(140.0, 620.0);
        let target_len = (island_w * (4.0 + 3.2 * rng.next())).clamp(2200.0, 8200.0);
        let mut end = i + 6;
        while end + 1 < n - tail_guard && !occupied[end] && cum_s[end] - cum_s[i] < target_len {
            end += 1;
        }
        let span_m = cum_s[end] - cum_s[i];
        if end >= i + 8 && !occupied[end] && span_m >= island_w * 3.8 {
            if let Some((poly, side_ch)) =
                build_asymmetric_island_split(surf, pts, flux, widths, i, end, island_w, river_nav_threshold, rng)
            {
                water_polygons.push(poly);
                channels.push(side_ch);
                for k in i..=end {
                    occupied[k] = true;
                    poly_covered[k] = true;
                }
                island_count += 1;
                let min_gap_m = 22_000.0 + rng.next() * 34_000.0;
                let mut skip = end + 10;
                while skip + 1 < n && cum_s[skip] - cum_s[end] < min_gap_m {
                    skip += 1;
                }
                i = skip;
                continue;
            }
        }
        i += 9;
    }

    BranchingOutput { channels, water_polygons, poly_covered }
}

/// Sculpted mid-river alluvial island where BOTH channels deform organically with skewed fBm
/// profiles (varied peak position `0.34..0.66`, varied discharge split, zero symmetric stamps).
#[allow(clippy::too_many_arguments)]
fn build_asymmetric_island_split(
    surf: &HydroSurface<'_>,
    pts: &mut [Point2D],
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
    let sec_share = 0.28 + 0.18 * rng.next();
    let main_share = 1.0 - sec_share;
    let main_scale = main_share.sqrt();
    let sec_scale = sec_share.sqrt();
    // Skew the island bulge organically upstream or downstream so no two islands look identical.
    let skew_exp = 0.65 + 0.70 * rng.next();
    let salt_a = rng.next() * 61.0;
    let salt_b = rng.next() * 97.0;

    let orig_spine: Vec<Point2D> = pts[start..=end].to_vec();
    let mut main_shifted = Vec::with_capacity(seg_n);
    let mut side_pts = Vec::with_capacity(seg_n);
    let mut side_flux = Vec::with_capacity(seg_n);
    let mut side_widths = Vec::with_capacity(seg_n);
    let mut left_hw = Vec::with_capacity(seg_n);
    let mut right_hw = Vec::with_capacity(seg_n);
    let blends = vec![0.0_f64; seg_n];

    for k in 0..seg_n {
        let idx = start + k;
        let u = k as f64 / (seg_n - 1) as f64;
        let u_skew = u.powf(skew_exp);
        let s_u = (u_skew * std::f64::consts::PI).sin();
        let env = s_u * s_u;
        let p = orig_spine[k];
        let (nx, ny) = unit_normal_at(surf, &orig_spine, k);
        let w_orig = widths[idx];
        let w_main = (w_orig * (1.0 - (1.0 - main_scale) * env)).max(16.0);
        let w_sec = (w_orig * sec_scale * (0.42 + 0.58 * env)).max(14.0);

        let rough_a = 1.0 + 0.22 * surf.bank_roughness(p[0], p[1], (island_w_m * 4.0).max(900.0), salt_a);
        let rough_b = 1.0 + 0.26 * surf.bank_roughness(p[0], p[1], (island_w_m * 4.0).max(900.0), salt_b);
        let main_off = -side_sign * (0.46 * island_w_m * rough_a + 0.45 * w_main) * env;
        let sec_off = side_sign * (0.54 * island_w_m * rough_b + 0.45 * w_sec) * env;
        let p_main = if k == 0 || k + 1 == seg_n { p } else { surf.offset_m(p, nx * main_off, ny * main_off) };
        let p_sec = if k == 0 || k + 1 == seg_n { p } else { surf.offset_m(p, nx * sec_off, ny * sec_off) };
        if k > 0 && k + 1 < seg_n {
            if !surf.is_dry_land(p_main[0], p_main[1], surf.nearest_cell(p_main[0], p_main[1], 0))
                || !surf.is_dry_land(p_sec[0], p_sec[1], surf.nearest_cell(p_sec[0], p_sec[1], 0))
            {
                return None;
            }
        }
        main_shifted.push(p_main);
        side_pts.push(p_sec);
        side_flux.push(flux[idx] * sec_share);
        side_widths.push(w_sec);

        let outer_a = (0.46 * island_w_m * rough_a + w_main) * env + 0.5 * w_orig * (1.0 - env);
        let outer_b = (0.54 * island_w_m * rough_b + w_sec) * env + 0.5 * w_orig * (1.0 - env);
        if side_sign > 0.0 {
            left_hw.push(outer_b);
            right_hw.push(outer_a);
        } else {
            left_hw.push(outer_a);
            right_hw.push(outer_b);
        }
    }

    let island_center_off = side_sign * (0.04 * island_w_m);
    let island_ring = build_streamlined_island(
        surf,
        &orig_spine[1..seg_n - 1],
        island_center_off,
        island_w_m * 0.44,
        rng.next() * 29.0,
    );
    if island_ring.len() < 5 {
        return None;
    }

    let poly = sweep_river_ribbon(
        surf,
        &orig_spine,
        &left_hw,
        &right_hw,
        &blends,
        0,
        vec![(island_ring, RiverIslandKind::Alluvial)],
    )?;
    if poly.islands.is_empty() {
        return None;
    }

    for k in 1..seg_n - 1 {
        let u = k as f64 / (seg_n - 1) as f64;
        let s_u = (u.powf(skew_exp) * std::f64::consts::PI).sin();
        pts[start + k] = main_shifted[k];
        widths[start + k] *= 1.0 - (1.0 - main_scale) * (s_u * s_u);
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
