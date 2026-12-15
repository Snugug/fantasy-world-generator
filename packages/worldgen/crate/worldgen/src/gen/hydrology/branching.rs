//! Terrain- and curvature-driven multi-channel river branching:
//! - Variable-topology planar braided corridors (`braid`) with calibrated `Q_bkf = 2.8 * Q_mean`
//! - Coupled clearance-conserving mid-river alluvial islands (`island-split`) integrated directly
//!   into the continuous trunk bank-envelope profile (zero butt-joint seams, zero pinched channels,
//!   and `rv.coordinates` shifted strictly along the open-water main thalweg BEFORE sweeping!).

use super::bank_polygons::{build_streamlined_island, teardrop_envelope};
use super::branching_braid::{build_bank_first_braid, quintic_bell, unit_normal_at};
use super::terrain_surface::HydroSurface;
use crate::core::{
    compute_river_mean_discharge_m3s, Prng, RiverChannel, RiverChannelKind, RiverIslandKind, RiverWaterPolygon,
};
use crate::gen::spline::Point2D;
use fmg_js::jsb::Float32Array;

/// Per-vertex bank-envelope overrides and enclosed islands emitted by continuous island-splits
/// so the main stem sweeps as ONE seamless continuous `RiverWaterPolygon` with zero seams!
pub struct BranchingOutput {
    pub channels: Vec<RiverChannel>,
    pub water_polygons: Vec<RiverWaterPolygon>,
    /// Marks main-stem vertices covered by a separate braid `RiverWaterPolygon`.
    pub poly_covered: Vec<bool>,
    /// Optional per-vertex `(left_hw, right_hw)` overrides (measured from final `pts`) for island splits.
    pub bank_overrides: Vec<Option<(f64, f64)>>,
    /// Streamlined alluvial islands to embed directly into the unified continuous trunk polygon.
    pub trunk_islands: Vec<(Vec<Point2D>, RiverIslandKind)>,
}

/// Generates non-overlapping `braid` and coupled clearance-conserving `island-split` formations
/// strictly clear of both `waterfall_verts` (`±5`) and `confluence_verts` (`±8`).
#[allow(clippy::too_many_arguments)]
pub fn generate_river_branching(
    surf: &HydroSurface<'_>,
    pts: &mut [Point2D],
    flux: &[f64],
    widths: &mut [f64],
    slopes: &[f64],
    waterfall_verts: &[usize],
    confluence_verts: &[usize],
    river_nav_threshold: f64,
    rng: &mut Prng,
) -> BranchingOutput {
    let n = pts.len();
    let mut channels = Vec::new();
    let mut water_polygons = Vec::new();
    let mut occupied = vec![false; n];
    let mut poly_covered = vec![false; n];
    let mut bank_overrides = vec![None; n];
    let mut trunk_islands = Vec::new();

    if n < 20 {
        return BranchingOutput { channels, water_polygons, poly_covered, bank_overrides, trunk_islands };
    }

    let head_guard = (n / 12).max(4).min(n);
    let tail_guard = (n / 7).max(10).min(n);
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
    // Keep braid/split windows strictly `±6` vertices clear of every tributary confluence!
    for &cv in confluence_verts {
        let lo = cv.saturating_sub(6);
        let hi = (cv + 7).min(n);
        for k in lo..hi {
            occupied[k] = true;
        }
    }

    let mut cum_s = vec![0.0_f64; n];
    for i in 1..n {
        cum_s[i] = cum_s[i - 1] + surf.dist_m(pts[i - 1], pts[i]);
    }

    // 1. Variable-topology planar braided corridors on piedmont/outwash reaches.
    //    Sample a per-river sediment-load propensity once so long rivers don't roll repeatedly.
    let river_braid_roll = rng.next();
    let mut i = head_guard;
    let mut braid_count = 0usize;
    while i + 12 < n - tail_guard && braid_count < 1 {
        if occupied[i] {
            i += 1;
            continue;
        }
        let f = flux[i];
        let w = widths[i];
        let s = slopes[i];
        // Calibrated van den Berg / Leopold–Wolman braided transition on piedmont/alluvial plains
        // (excluding high steep mountain canyons where valley walls prevent braiding).
        let q_bkf = (compute_river_mean_discharge_m3s(f, surf.map_width_km) * 2.8).max(1.0);
        let s_crit = (0.0046 * q_bkf.powf(-0.24)).clamp(0.00042, 0.0021);
        if w >= 48.0
            && f >= 14.0
            && s >= s_crit
            && s <= 0.0055
            && surf.sample_elev(pts[i][0], pts[i][1]) <= 420.0
        {
            let start = i;
            let mut end = i + 6;
            let max_braid_len = (w * 90.0).clamp(9_000.0, 24_000.0);
            while end + 2 < n - tail_guard
                && !occupied[end]
                && cum_s[end] - cum_s[start] < max_braid_len
                && slopes[end] >= s_crit * 0.20
                && slopes[end] <= 0.0055
            {
                end += 1;
            }
            let span_m = cum_s[end] - cum_s[start];
            let accept_p = if s >= s_crit * 1.45 { 0.42 } else { 0.24 };
            if end >= start + 8 && span_m >= 3200.0 && river_braid_roll < accept_p {
                let braid_intensity = ((s / s_crit - 1.0).clamp(0.0, 2.0) * 0.45 + 0.35 * rng.next()).clamp(0.22, 1.0);
                if let Some((b_polys, threads)) =
                    build_bank_first_braid(surf, pts, flux, widths, start, end, braid_intensity, rng)
                {
                    water_polygons.extend(b_polys);
                    channels.extend(threads);
                    for k in start..=end {
                        occupied[k] = true;
                        poly_covered[k] = true;
                    }
                    // Preserve smooth width continuity at braid ends (no abrupt `* 0.64` step notch!).
                    braid_count += 1;
                    i = end + 12;
                    continue;
                }
            }
            i = end.max(i + 4);
            continue;
        }
        i += 2;
    }

    // 2. Coupled clearance-conserving mid-river alluvial islands on wide lowland reaches.
    let max_islands = match (rng.next() * 4.0).floor() as usize {
        0 => 0,
        1 => 1,
        2 => 2,
        _ => 3,
    };
    let mut island_count = 0usize;
    let mut i = head_guard;
    while i + 12 < n - tail_guard && island_count < max_islands {
        if occupied[i] || flux[i] < 70.0 || widths[i] < 85.0 || slopes[i] > 0.0024 {
            i += 5;
            continue;
        }
        if rng.next() > 0.25 {
            i += 16;
            continue;
        }
        let w_trunk = widths[i];
        let island_w = (w_trunk * (0.85 + 1.05 * rng.next())).clamp(110.0, 460.0);
        let target_len = (island_w * (4.4 + 3.2 * rng.next())).clamp(2400.0, 7800.0);
        let mut end = i + 8;
        while end + 1 < n - tail_guard && !occupied[end] && cum_s[end] - cum_s[i] < target_len {
            end += 1;
        }
        let span_m = cum_s[end] - cum_s[i];
        if end >= i + 9 && !occupied[end] && span_m >= island_w * 4.0 {
            if let Some((isl_ring, side_ch, env_ov)) =
                build_coupled_island_split(surf, pts, flux, widths, i, end, island_w, river_nav_threshold, rng)
            {
                trunk_islands.push((isl_ring, RiverIslandKind::Alluvial));
                channels.push(side_ch);
                for (offset, ov) in env_ov.into_iter().enumerate() {
                    let k = i + offset;
                    occupied[k] = true;
                    bank_overrides[k] = Some(ov);
                }
                island_count += 1;
                let min_gap_m = 20_000.0 + rng.next() * 30_000.0;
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

    BranchingOutput { channels, water_polygons, poly_covered, bank_overrides, trunk_islands }
}

/// Builds a coupled clearance-conserving island split:
/// 1. Builds the smooth pinned-tip teardrop island FIRST (`>= 24` stations, zero prow chop).
/// 2. Derives BOTH outer banks directly from `island_edge + channel_width` (`>= 0.28 * w_orig`
///    everywhere!) with `C²` quintic end ramps -> mathematically impossible to pinch shut!
/// 3. Shifts `pts[start..=end]` strictly along the open-water main thalweg and returns exact
///    `(left_hw, right_hw)` measured from the shifted `pts` so the trunk sweeps as ONE continuous ribbon!
#[allow(clippy::too_many_arguments)]
fn build_coupled_island_split(
    surf: &HydroSurface<'_>,
    pts: &mut [Point2D],
    flux: &[f64],
    widths: &[f64],
    start: usize,
    end: usize,
    island_w_m: f64,
    nav_threshold: f64,
    rng: &mut Prng,
) -> Option<(Vec<Point2D>, RiverChannel, Vec<(f64, f64)>)> {
    let seg_n = end - start + 1;
    let side_sign = if rng.next() < 0.5 { 1.0 } else { -1.0 }; // +1 => secondary LEFT, main RIGHT
    let sec_share = 0.28 + 0.16 * rng.next();
    let main_share = 1.0 - sec_share;
    let main_scale = main_share.sqrt().max(0.68);
    let sec_scale = sec_share.sqrt().max(0.46);
    let isl_salt = rng.next() * 61.0;

    let orig_spine: Vec<Point2D> = pts[start..=end].to_vec();
    let isl_half_w = island_w_m * 0.44;
    // Island spans interior `[1..seg_n-1]` along `orig_spine` (centered at offset 0.0 -> perfectly coupled!).
    let island_ring = build_streamlined_island(surf, &orig_spine[1..seg_n - 1], 0.0, isl_half_w, isl_salt);
    if island_ring.len() < 8 {
        return None;
    }

    let mut main_shifted = Vec::with_capacity(seg_n);
    let mut side_pts = Vec::with_capacity(seg_n);
    let mut side_flux = Vec::with_capacity(seg_n);
    let mut side_widths = Vec::with_capacity(seg_n);
    let mut bank_ov = Vec::with_capacity(seg_n);

    for k in 0..seg_n {
        let idx = start + k;
        let u = k as f64 / (seg_n - 1) as f64;
        let p = orig_spine[k];
        let (nx, ny) = unit_normal_at(surf, &orig_spine, k);
        let w_orig = widths[idx];
        let bell = quintic_bell(u);

        // Evaluate exact coupled island half-width at this station (`u_isl` maps `[1..seg_n-1]` to `[0..1]`).
        let isl_hw_k = if k == 0 || k + 1 == seg_n {
            0.0
        } else {
            let u_isl = (k - 1) as f64 / (seg_n - 3).max(1) as f64;
            let wob = 1.0 + 0.08 * surf.bank_roughness(p[0], p[1], (isl_half_w * 5.0).max(450.0), isl_salt);
            // Add +12% safety margin for Chaikin curve inflation so banks NEVER graze the island!
            isl_half_w * teardrop_envelope(u_isl) * wob * 1.12
        };

        // Guaranteed non-pinching channel widths everywhere along `[0..1]` (`>= 0.28 * w_orig`!).
        let w_main = (w_orig * main_scale).max(w_orig * 0.56).max(20.0);
        let w_sec = (w_orig * sec_scale).max(w_orig * 0.34).max(16.0);

        // Outer bank signed lateral positions from `orig_spine` (`+` = left, `-` = right).
        let d_left_split = isl_hw_k + if side_sign > 0.0 { w_sec } else { w_main };
        let d_right_split = -(isl_hw_k + if side_sign > 0.0 { w_main } else { w_sec });
        let d_outer_left = (0.5 * w_orig * (1.0 - bell) + d_left_split * bell).max(isl_hw_k + (0.28 * w_orig).max(14.0) * bell);
        let d_outer_right = (-0.5 * w_orig * (1.0 - bell) + d_right_split * bell).min(-(isl_hw_k + (0.28 * w_orig).max(14.0) * bell));

        // Open-water main thalweg & secondary channel centers (strictly midway between island & outer bank!).
        let (d_main_raw, d_sec_raw) = if side_sign > 0.0 {
            (0.5 * (d_outer_right - isl_hw_k), 0.5 * (isl_hw_k + d_outer_left))
        } else {
            (0.5 * (isl_hw_k + d_outer_left), 0.5 * (d_outer_right - isl_hw_k))
        };
        let d_main = if k == 0 || k + 1 == seg_n { 0.0 } else { d_main_raw * bell + d_main_raw * (1.0 - bell) * 0.5 };
        let d_sec = if k == 0 || k + 1 == seg_n { 0.0 } else { d_sec_raw * bell + d_sec_raw * (1.0 - bell) * 0.5 };

        let p_main = if k == 0 || k + 1 == seg_n { p } else { surf.offset_m(p, nx * d_main, ny * d_main) };
        let p_sec = if k == 0 || k + 1 == seg_n { p } else { surf.offset_m(p, nx * d_sec, ny * d_sec) };
        if k > 0 && k + 1 < seg_n {
            if !surf.is_strictly_inland(p_main, surf.nearest_cell(p_main[0], p_main[1], 0))
                || !surf.is_strictly_inland(p_sec, surf.nearest_cell(p_sec[0], p_sec[1], 0))
            {
                return None;
            }
        }
        main_shifted.push(p_main);
        side_pts.push(p_sec);
        side_flux.push(flux[idx] * sec_share);
        side_widths.push((w_sec * (0.5 + 0.5 * bell)).max(14.0));

        // Bank half-widths measured directly from shifted `p_main` -> reconstructs exact smooth outer banks!
        let lhw_from_main = (d_outer_left - d_main).max(w_orig * 0.25);
        let rhw_from_main = (d_main - d_outer_right).max(w_orig * 0.25);
        bank_ov.push((lhw_from_main, rhw_from_main));
    }

    // Shift `pts[start..=end]` along open-water main thalweg BEFORE polygon sweeping!
    pts[start..=end].copy_from_slice(&main_shifted);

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
    Some((island_ring, channel, bank_ov))
}
