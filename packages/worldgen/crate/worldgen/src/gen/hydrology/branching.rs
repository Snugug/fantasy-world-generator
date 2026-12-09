//! Terrain-driven multi-channel river branching:
//! - True multi-thread braided corridors (`braid`) weaving around dry alluvial & gravel islands
//! - Long tangential floodplain anabranches (`anabranch`) spanning 13..34 km
//! - Smooth bilateral mid-river alluvial islands (`island-split`) where BOTH channels curve
//!   gracefully around a substantial island (eliminating one-sided "stamped D-handle" loops).

use super::bank_polygons::{build_streamlined_island, sweep_river_ribbon};
use super::branching_braid::{build_anabranch, build_bank_first_braid, unit_normal_at};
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

/// Generates non-overlapping `braid`, `anabranch`, and bilateral `island-split` formations
/// along a river's main stem, adjusting `pts`/`widths` in place to conserve split discharge.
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

    // 1. True multi-thread braided corridors on piedmont/outwash reaches (14..28 km).
    let mut i = head_guard;
    let mut braid_count = 0usize;
    while i + 12 < n - tail_guard && braid_count < 2 {
        if occupied[i] {
            i += 1;
            continue;
        }
        let f = flux[i];
        let s = slopes[i];
        // 1. True multi-thread braided corridors on piedmont/outwash reaches (9..28 km).
        let q_bkf = (f * 22.0).max(1.0);
        let s_crit = (0.0115 * q_bkf.powf(-0.24)).clamp(0.0012, 0.0042);
        if f >= 24.0 && s >= s_crit && s <= 0.018 {
            let start = i;
            let mut end = i + 6;
            let max_braid_len = (widths[start] * 85.0).clamp(13_000.0, 28_000.0);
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
                    // Conserve main-stem discharge width across the braided reach.
                    for k in (start + 1)..end {
                        widths[k] *= 0.64;
                    }
                    braid_count += 1;
                    i = end + 10;
                    continue;
                }
            }
        }
        i += 2;
    }

    // 2. Long tangential floodplain anabranches on flat major lowlands (13..34 km).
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
                i = end + 12;
                continue;
            }
        }
        i += 6;
    }

    // 3. Bilateral mid-river alluvial islands (BOTH arms curve smoothly around a real island,
    //    never one-sided stamped D-handles, max 2/river spaced >= 28 km apart!).
    let mut island_count = 0usize;
    let mut i = head_guard;
    while i + 12 < n - tail_guard && island_count < 2 {
        if occupied[i] || flux[i] < 65.0 || slopes[i] > 0.0026 {
            i += 4;
            continue;
        }
        if rng.next() > 0.28 {
            i += 16;
            continue;
        }
        let w_trunk = widths[i];
        let island_w = (w_trunk * (1.8 + 1.1 * rng.next())).clamp(260.0, 950.0);
        let target_len = (island_w * (5.2 + 1.8 * rng.next())).clamp(4200.0, 11_000.0);
        let mut end = i + 8;
        while end + 1 < n - tail_guard && !occupied[end] && cum_s[end] - cum_s[i] < target_len {
            end += 1;
        }
        let span_m = cum_s[end] - cum_s[i];
        if end >= i + 10 && !occupied[end] && span_m >= island_w * 4.5 {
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
                // Enforce generous spacing (>= ~25 km) so islands never repeat like stamps.
                let mut skip = end + 10;
                while skip + 1 < n && cum_s[skip] - cum_s[end] < 25_000.0 {
                    skip += 1;
                }
                i = skip;
                continue;
            }
        }
        i += 8;
    }

    BranchingOutput { channels, water_polygons, poly_covered }
}

/// Deflects BOTH main and secondary arms bilaterally around a streamlined alluvial island using
/// `sin²(pi*u)` smooth 0-deg tangent departure & rejoin — eliminating stamped one-sided D-loops.
#[allow(clippy::too_many_arguments)]
fn build_island_split(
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
    let sec_share = 0.36 + 0.10 * rng.next();
    let main_share = 1.0 - sec_share;
    let main_scale = main_share.sqrt();
    let sec_scale = sec_share.sqrt();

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
        let s_u = (u * std::f64::consts::PI).sin();
        let env = s_u * s_u; // Tangential 0-deg split and rejoin!
        let p = orig_spine[k];
        let (nx, ny) = unit_normal_at(surf, &orig_spine, k);
        let w_orig = widths[idx];
        let w_main = (w_orig * (1.0 - (1.0 - main_scale) * env)).max(16.0);
        let w_sec = (w_orig * sec_scale * (0.40 + 0.60 * env)).max(14.0);

        // Bilateral split: main stem bends ~40% to one side, secondary bends ~60% to the other.
        let main_off = -side_sign * (0.40 * island_w_m + 0.45 * w_main) * env;
        let sec_off = side_sign * (0.60 * island_w_m + 0.45 * w_sec) * env;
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

        let outer_a = (0.40 * island_w_m + w_main) * env + 0.5 * w_orig * (1.0 - env);
        let outer_b = (0.60 * island_w_m + w_sec) * env + 0.5 * w_orig * (1.0 - env);
        if side_sign > 0.0 {
            left_hw.push(outer_b);
            right_hw.push(outer_a);
        } else {
            left_hw.push(outer_a);
            right_hw.push(outer_b);
        }
    }

    let island_center_off = side_sign * (0.10 * island_w_m);
    let island_ring = build_streamlined_island(
        surf,
        &orig_spine[1..seg_n - 1],
        island_center_off,
        island_w_m * 0.46,
        rng.next() * 20.0,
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

    // Apply bilateral main-stem deflection and discharge width conservation!
    for k in 1..seg_n - 1 {
        let u = k as f64 / (seg_n - 1) as f64;
        let s_u = (u * std::f64::consts::PI).sin();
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
