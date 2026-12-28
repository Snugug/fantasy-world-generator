//! Metric-space coral-atoll heightfield evaluator (Epic #28).
//!
//! Evaluates organic multi-harmonic motu rings, navigable tidal reef passes, shallow turquoise
//! lagoon floors with submerged patch reefs/bommies, steep outer fore-reef abyssal drop-offs,
//! and optional barrier-reef central volcanic remnants or inner sandy cays.

use super::atoll_layout::{
    ring_contour_scale, wrap_angle, AtollArchetype, AtollLayout, AtollRingSpec, InnerIslandSpec,
};
use super::get_blob_power::clamp;
use super::heightmap_generator::HeightmapGenerator;
use crate::gen::noise::Noise2D;

#[inline]
pub(super) fn smoothstep(e0: f64, e1: f64, x: f64) -> f64 {
    let t = clamp((x - e0) / (e1 - e0), 0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// Local ring evaluation result used to combine single or multi-lobe atoll rings cleanly.
pub(super) struct RingSample {
    pub h: f64,
    pub r_norm: f64,
    pub in_pass: bool,
    pub in_lagoon: bool,
    pub pass_depth_h: f64,
}

/// Computes domain-warped `(wx, wy)` for one ring without collapsing its central lagoon.
#[inline]
fn ring_warped_xy(noise: &Noise2D, x: f64, y: f64, ring: &AtollRingSpec) -> (f64, f64) {
    let mean_r = 0.5 * (ring.rx + ring.ry);
    let amp = (mean_r * 0.14).min(0.048);
    let wx = x
        + amp * noise.fbm(x * 3.8 + ring.salt, y * 3.8 - ring.salt * 0.7, 3)
        + amp * 0.36 * noise.fbm(x * 9.5 - ring.salt * 1.1, y * 9.5 + ring.salt * 0.6, 2);
    let wy = y
        + amp * noise.fbm(x * 3.8 - ring.salt * 1.3, y * 3.8 + ring.salt * 0.9, 3)
        + amp * 0.36 * noise.fbm(x * 9.5 + ring.salt * 0.8, y * 9.5 - ring.salt * 1.2, 2);
    (wx, wy)
}

/// Evaluates an emergent inner island (low lagoon sand cay or Bora Bora volcanic remnant).
fn eval_inner_island(noise: &Noise2D, x: f64, y: f64, isl: &InnerIslandSpec, cell_spacing: f64) -> f64 {
    let amp = isl.rx.min(isl.ry) * 0.24;
    let wx = x + amp * noise.fbm(x * 7.5 + isl.salt, y * 7.5 - isl.salt, 2);
    let wy = y + amp * noise.fbm(x * 7.5 - isl.salt, y * 7.5 + isl.salt, 2);
    let dx = wx - isl.cx;
    let dy = wy - isl.cy;
    let lx = dx * isl.cos_a + dy * isl.sin_a;
    let ly = -dx * isl.sin_a + dy * isl.cos_a;
    let rx = isl.rx.max(1.45 * cell_spacing);
    let ry = isl.ry.max(1.30 * cell_spacing);
    let r = crate::math::len2(lx / rx, ly / ry);
    if r >= 1.35 {
        return 0.0;
    }
    if r < 1.0 {
        let ang = ly.atan2(lx);
        let spur = if isl.is_volcanic {
            0.72 + 0.36 * noise.ridge(ang.cos() * 3.2 + isl.salt, ang.sin() * 3.2 - isl.salt, 2)
        } else {
            0.85 + 0.20 * noise.fbm(x * 12.0 + isl.salt, y * 12.0 - isl.salt, 2)
        };
        let dome = (1.0 - r).powf(if isl.is_volcanic { 0.85 } else { 0.58 });
        clamp(21.2 + (isl.peak_h - 21.2) * dome * spur, 20.6, 72.0)
    } else {
        let apron = smoothstep(1.35, 1.0, r);
        18.6 + 0.9 * apron
    }
}

/// Evaluates pass cutout factor (`0..1`) and channel floor height at ring angle `theta`.
fn eval_pass_cut(ring: &AtollRingSpec, theta: f64, r_metric: f64, cell_spacing: f64) -> (f64, f64) {
    let min_half_rad = (2.15 * cell_spacing) / r_metric.max(0.05);
    let mut best_cut = 0.0_f64;
    let mut best_depth = 18.0_f64;
    for pass in &ring.passes {
        let eff_hw = pass.half_width_rad.max(min_half_rad);
        let d_ang = wrap_angle(theta - pass.angle).abs();
        let cut = smoothstep(eff_hw * 1.28, eff_hw * 0.70, d_ang);
        if cut > best_cut {
            best_cut = cut;
            best_depth = pass.depth_h;
        }
    }
    (best_cut, best_depth)
}

/// Evaluates cross-sectional coral-reef / lagoon / fore-reef height for one cell relative to `ring`.
#[allow(clippy::too_many_arguments)]
fn eval_ring_cross_section(
    noise: &Noise2D,
    ring: &AtollRingSpec,
    x: f64,
    y: f64,
    d_crest: f64,
    r_metric: f64,
    hw_out: f64,
    hw_in: f64,
    min_span: f64,
    pass_cut: f64,
    pass_depth_h: f64,
    wind_factor: f64,
    land_mask: f64,
) -> f64 {
    let abyss_h = 2.6 + 1.8 * (0.5 + 0.5 * noise.fbm(x * 3.4 + 1.7, y * 3.4 - 2.9, 2));
    if d_crest > hw_out {
        let drop_span = 0.095 * min_span + 0.16 * r_metric;
        let t_drop = smoothstep(0.0, drop_span, d_crest - hw_out).powf(0.72);
        let crest_edge = 18.8 - 1.2 * pass_cut;
        crest_edge + (abyss_h - crest_edge) * t_drop
    } else if d_crest >= -hw_in {
        let u_rim = if d_crest >= 0.0 { d_crest / hw_out } else { -d_crest / hw_in };
        let reef_flat = clamp(18.95 + 0.48 * (1.0 - u_rim) - pass_cut * (19.2 - pass_depth_h), 16.0, 19.45);
        let ms = smoothstep(0.32, 0.56, land_mask);
        let profile = (1.0 - u_rim.powf(1.65)).max(0.0).powf(0.62);
        let ridge_mod = 0.74 + 0.36 * noise.ridge(x * 11.5 + ring.salt, y * 11.5 - ring.salt, 2);
        let makatea = 5.0 * wind_factor * smoothstep(0.55, 0.90, land_mask);
        let motu_h = 21.4 + (ring.motu_peak_h - 21.4 + makatea) * profile * ridge_mod;
        let raw_h = reef_flat + (motu_h - reef_flat) * ms;
        if pass_cut > 0.32 { raw_h.min(pass_depth_h.min(18.2)) } else { raw_h }
    } else {
        let depth_in = smoothstep(0.0, (r_metric * 0.42).max(hw_in * 1.4), -d_crest - hw_in);
        let apron = 19.38 - (19.38 - ring.lagoon_floor_h) * depth_in;
        let bommie = smoothstep(0.56, 0.88, noise.ridge(x * 15.5 + ring.salt * 1.7, y * 15.5 - ring.salt * 1.3, 2));
        let shoal = 0.35 * noise.fbm(x * 6.5 - ring.salt, y * 6.5 + ring.salt, 2);
        clamp(apron + 1.05 * bommie * (0.45 + 0.55 * depth_in) + shoal, 17.2, 19.52)
    }
}

/// Evaluates one coral atoll ring's height, bathymetry, pass status, and lagoon membership at `(x, y)`.
pub(super) fn sample_atoll_ring(
    noise: &Noise2D,
    ring: &AtollRingSpec,
    x: f64,
    y: f64,
    min_span: f64,
    cell_spacing: f64,
) -> RingSample {
    let (wx, wy) = ring_warped_xy(noise, x, y, ring);
    let (dx, dy) = (wx - ring.cx, wy - ring.cy);
    let lx = dx * ring.cos_r + dy * ring.sin_r;
    let ly = -dx * ring.sin_r + dy * ring.cos_r;
    let (ux, uy) = (lx / ring.rx, ly / ring.ry);
    let theta = uy.atan2(ux);
    let r_contour = ring_contour_scale(ring, theta);
    let r_norm = crate::math::len2(ux, uy) / r_contour;
    let r_metric = crate::math::len2(ring.rx * theta.cos(), ring.ry * theta.sin()) * r_contour;
    let d_crest = (r_norm - 1.0) * r_metric;

    let (pass_cut, pass_depth_h) = eval_pass_cut(ring, theta, r_metric, cell_spacing);
    let wind_factor = 0.5 + 0.5 * (theta - ring.windward_angle).cos();
    let rim_fbm = noise.fbm(theta.cos() * 2.6 + ring.salt, theta.sin() * 2.6 - ring.salt, 3);
    let hoa_wave = 0.24 * (theta * ring.hoa_freq + ring.hoa_phase).sin();
    let motu_signal = ring.motu_coverage + 0.16 * (wind_factor - 0.5) + 0.34 * rim_fbm + hoa_wave;
    let land_mask = clamp(motu_signal, 0.0, 1.0) * (1.0 - pass_cut);

    let width_mod = 0.80 + 0.34 * wind_factor + 0.20 * clamp(rim_fbm + 0.5, 0.0, 1.0);
    let hw = (ring.rim_half_width * width_mod).max(1.28 * cell_spacing);
    let (hw_out, hw_in) = (hw * 0.88, hw * 1.12);
    let mut h = eval_ring_cross_section(
        noise, ring, x, y, d_crest, r_metric, hw_out, hw_in, min_span, pass_cut, pass_depth_h, wind_factor, land_mask,
    );

    if r_norm < 0.74 && !ring.inner_islands.is_empty() {
        let moat_guard = smoothstep(0.74, 0.58, r_norm);
        for isl in &ring.inner_islands {
            let ih = eval_inner_island(noise, x, y, isl, cell_spacing);
            if ih > h {
                h += (ih - h) * moat_guard;
            }
        }
    }

    RingSample {
        h,
        r_norm,
        in_pass: pass_cut > 0.34 && d_crest.abs() <= hw * 1.95,
        in_lagoon: d_crest < -hw_in && r_norm < 0.88 && h < 19.8,
        pass_depth_h,
    }
}

/// Evaluates the complete single- or multi-ring atoll heightfield into `gen.h`, returning per-cell
/// pass/lagoon classification flags for the post-detail continuity guard.
pub(super) fn evaluate_atoll_field(
    gen: &mut HeightmapGenerator<'_>,
    layout: &AtollLayout,
    cell_spacing: f64,
) -> (Vec<bool>, Vec<bool>) {
    gen.has_data = true;
    let n = gen.mesh.cell_count as usize;
    let mut is_pass_cell = vec![false; n];
    let mut is_lagoon_cell = vec![false; n];
    let is_twin = layout.archetype == AtollArchetype::TwinLagoon;

    for c in 0..n {
        let x = gen.cell_nx(c) * layout.span_x;
        let y = gen.cell_ny(c) * layout.span_y;
        let mut samples: Vec<RingSample> = Vec::with_capacity(layout.rings.len());
        for ring in &layout.rings {
            samples.push(sample_atoll_ring(&gen.warp_noise, ring, x, y, layout.min_span, cell_spacing));
        }

        let (mut best_h, mut pass_flag, mut lagoon_flag) = (0.0_f64, false, false);
        if is_twin && samples.len() == 2 {
            // In a figure-8 twin lagoon, neither lobe's outer rim may choke the other lobe's deep
            // lagoon center; along the shared sill we keep the connecting inter-lagoon channel open.
            let (a, b) = (&samples[0], &samples[1]);
            let a_in_b_core = b.r_norm < 0.72;
            let b_in_a_core = a.r_norm < 0.72;
            let ha = if a_in_b_core { a.h.min(b.h) } else { a.h };
            let hb = if b_in_a_core { b.h.min(a.h) } else { b.h };
            best_h = ha.max(hb);
            if a.in_pass || b.in_pass {
                best_h = best_h.min(a.pass_depth_h.min(b.pass_depth_h).min(18.4));
                pass_flag = true;
            }
            lagoon_flag = (a.in_lagoon || b.in_lagoon) && best_h < 19.7;
        } else {
            for s in &samples {
                if s.h > best_h {
                    best_h = s.h;
                }
                if s.in_pass {
                    pass_flag = true;
                }
                if s.in_lagoon {
                    lagoon_flag = true;
                }
            }
            if pass_flag {
                let min_p = samples.iter().filter(|s| s.in_pass).map(|s| s.pass_depth_h).fold(18.4, f64::min);
                best_h = best_h.min(min_p);
            }
            if lagoon_flag && best_h >= 19.8 {
                lagoon_flag = false;
            }
        }

        // Subtle deep submarine ridge linking cluster atolls (strictly abyssal <= 9.5)
        if layout.archetype == AtollArchetype::AtollCluster && layout.rings.len() >= 2 && best_h < 9.5 {
            best_h = best_h.max(eval_cluster_seamount_ridge(layout, x, y));
        }

        gen.h[c] = clamp(best_h, 1.5, 86.0) as f32;
        is_pass_cell[c] = pass_flag;
        is_lagoon_cell[c] = lagoon_flag;
    }

    (is_pass_cell, is_lagoon_cell)
}

/// Deep submerged volcanic seamount ridge (`<= 9.2`, ~-1500m) connecting sister atolls in bathymetry.
fn eval_cluster_seamount_ridge(layout: &AtollLayout, x: f64, y: f64) -> f64 {
    let mut best_d = f64::INFINITY;
    for w in layout.rings.windows(2) {
        let (ax, ay) = (w[0].cx, w[0].cy);
        let (bx, by) = (w[1].cx, w[1].cy);
        let (abx, aby) = (bx - ax, by - ay);
        let ab2 = (abx * abx + aby * aby).max(1e-9);
        let t = clamp(((x - ax) * abx + (y - ay) * aby) / ab2, 0.0, 1.0);
        let d = crate::math::len2(x - (ax + abx * t), y - (ay + aby * t));
        if d < best_d {
            best_d = d;
        }
    }
    let ridge_w = 0.14 * layout.min_span;
    let falloff = smoothstep(ridge_w, 0.0, best_d);
    2.6 + 6.4 * falloff * falloff
}
