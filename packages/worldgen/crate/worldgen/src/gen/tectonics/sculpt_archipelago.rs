//! Resolution-independent island-envelope sculptor, SDF bisector sea-strait separator,
//! submarine ridge bathymetry, rim guard, and volcanic-summit scorer for `archipelago` (#58).
//!
//! Each island is evaluated as a domain-warped signed coastal distance `sd` (`< 0` dry land,
//! `> 0` offshore sea). Across distinct islands, an exact Lipschitz-1 SDF bisector intersection
//! (`best_sd.max(half_strait - 0.5 * (second_sd - best_sd))`) guarantees organic navigable sea
//! straits between close chain islands without artificial uniform-width trenches or blob fusion.

use super::archipelago_plan::build_archipelago_plan;
use super::archipelago_shapes::{point_seg_dist_t, IslandSpec};
use super::build_warp_grid::{clamp, smoothstep};
use super::find_nearest_cell::TectonicTopologyFindNearestCell;

struct IslandSample {
    sd: f64,
    r_eff: f64,
    peak_h: f64,
    sharpness: f64,
    salt: f64,
}

/// Evaluates one island's domain-warped signed coastal distance (`sd < 0` on land) at `(cx, cy)`.
fn sample_island_sdf(
    ctx: &TectonicTopologyFindNearestCell<'_, '_>,
    isl: &IslandSpec,
    cx: f64,
    cy: f64,
    s: f64,
) -> Option<IslandSample> {
    let pad = isl.max_r * 2.2 + 0.03 * s;
    if cx < isl.min_x - pad || cx > isl.max_x + pad || cy < isl.min_y - pad || cy > isl.max_y + pad {
        return None;
    }

    let salt = isl.warp_salt;
    let warp_amp = (isl.max_r * 0.56).min(0.036 * s);
    let mut wx = warp_amp * ctx.noise.fbm(cx * 3.4 + salt, cy * 3.4 - salt * 0.7, 3)
        + warp_amp * 0.44 * ctx.detail_noise.fbm(cx * 8.2 - salt, cy * 8.2 + salt, 3);
    let mut wy = warp_amp * ctx.noise.fbm(cx * 3.4 - salt * 1.3, cy * 3.4 + salt * 0.9, 3)
        + warp_amp * 0.44 * ctx.detail_noise.fbm(cx * 8.2 + salt, cy * 8.2 - salt, 3);
    let max_warp = isl.max_r * 0.46 + 0.010 * s;
    let w_len = crate::math::len2(wx, wy);
    if w_len > max_warp && w_len > 1e-9 {
        let k = max_warp / w_len;
        wx *= k;
        wy *= k;
    }

    let qx = cx + wx;
    let qy = cy + wy;
    // Scale deep bay carving with island size so major/medium islands get dramatic gulfs & capes
    // while small volcanic islets keep jagged angular shorelines without being erased.
    let bay_scale = smoothstep(0.016 * s, 0.036 * s, isl.max_r);
    let macro_bay = ctx.noise.fbm(cx * isl.bay_freq + salt * 1.7, cy * isl.bay_freq - salt * 1.1, 3);
    let med_cove = ctx.detail_noise.fbm(cx * (isl.bay_freq * 1.9) - salt * 1.3, cy * (isl.bay_freq * 1.9) + salt * 0.9, 3);
    let fine_jag = ctx.detail_noise.fbm(cx * 16.5 + salt * 0.7, cy * 16.5 - salt * 1.5, 2);
    let amp_m = 0.16 + 0.28 * bay_scale;
    let amp_c = 0.12 + 0.14 * bay_scale;
    let bay_mod = clamp(1.18 + amp_m * macro_bay + amp_c * med_cove + 0.10 * fine_jag, 0.80 - 0.32 * bay_scale, 1.36 + 0.20 * bay_scale);

    let mut best_sd = f64::INFINITY;
    let mut best_r = isl.max_r;
    for &seg in &isl.segs {
        let (dist, u) = point_seg_dist_t(qx, qy, seg);
        let r_eff = ((seg.ra + (seg.rb - seg.ra) * u) * bay_mod).max(1e-5);
        let sd = dist - r_eff;
        if sd < best_sd {
            best_sd = sd;
            best_r = r_eff;
        }
    }

    Some(IslandSample {
        sd: best_sd,
        r_eff: best_r,
        peak_h: isl.peak_h,
        sharpness: isl.ridge_sharpness,
        salt,
    })
}

/// Converts the winning island's bisector-guarded signed distance into an FMG heightmap value.
fn sdf_to_height(
    ctx: &TectonicTopologyFindNearestCell<'_, '_>,
    best: &IslandSample,
    second_sd: f64,
    cx: f64,
    cy: f64,
    s: f64,
) -> f64 {
    let strait_noise = 1.0 + 0.42 * ctx.noise.fbm(cx * 4.4 + 3.1, cy * 4.4 - 2.7, 2);
    let half_strait = 0.0145 * s * clamp(strait_noise, 0.72, 1.45);
    let eff_sd = best.sd.max(half_strait - 0.5 * (second_sd - best.sd));
    let eff_t = 1.0 + eff_sd / best.r_eff;

    if eff_t >= 1.55 {
        return 0.0;
    }
    if eff_t < 1.0 {
        let dome = (1.0 - eff_t).powf(best.sharpness);
        let ridge = 0.60 + 0.40 * ctx.detail_noise.ridge(cx * 5.6 + best.salt, cy * 5.6 - best.salt * 0.6, 2);
        let valley = ctx.noise.fbm(cx * 3.6 - best.salt * 0.8, cy * 3.6 + best.salt * 1.1, 2) * 5.2 * (1.0 - eff_t);
        clamp(22.2 + (best.peak_h - 22.2) * dome * ridge + valley, 21.5, 90.0)
    } else {
        let shelf = smoothstep(1.55, 1.0, eff_t).powf(1.45);
        3.4 + 13.6 * shelf
    }
}

/// Raises a subtle submerged submarine volcanic ridge along ocean-ocean subduction arcs
/// (strictly underwater, <= 10.2) so island arcs visibly sit on real bathymetric ridges.
fn add_submerged_arc_bathymetry(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>) {
    for c in 0..ctx.n {
        let d_arc = ctx.fields.sub_arc_field.dist[c] as f64;
        let cur = ctx.args.gen.h[c] as f64;
        if cur < 10.5 && d_arc < 0.095 {
            let i_arc = ctx.fields.sub_arc_field.intensity[c] as f64;
            let ridge = f64::exp(-((d_arc - 0.036) / 0.024).powi(2));
            let lifted = (cur + 3.6 * ridge * (0.5 + 0.5 * i_arc)).min(10.2);
            ctx.args.gen.h[c] = lifted as f32;
        }
    }
}

/// Sculpts the `archipelago` heightmap as a non-fusing SDF envelope over planned island chains.
pub fn sculpt_archipelago(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>) {
    let islands = build_archipelago_plan(ctx);
    let s = (ctx.span_x * ctx.span_y).sqrt();
    let n = ctx.n;

    for c in 0..n {
        let cx = ctx.cell_x[c] as f64;
        let cy = ctx.cell_y[c] as f64;
        let mut best: Option<IslandSample> = None;
        let mut second_sd = f64::INFINITY;

        for isl in &islands {
            let Some(sample) = sample_island_sdf(ctx, isl, cx, cy, s) else {
                continue;
            };
            match &best {
                None => best = Some(sample),
                Some(cur) if sample.sd < cur.sd => {
                    second_sd = cur.sd;
                    best = Some(sample);
                }
                Some(_) if sample.sd < second_sd => {
                    second_sd = sample.sd;
                }
                _ => {}
            }
        }

        if let Some(b) = best {
            let h = sdf_to_height(ctx, &b, second_sd, cx, cy, s);
            if h > ctx.args.gen.h[c] as f64 {
                ctx.args.gen.h[c] = h as f32;
            }
        }
    }

    add_submerged_arc_bathymetry(ctx);
}

/// Scores volcanic island peaks so `select_volcanoes` places authentic stratovolcanoes, calderas,
/// and shield volcanoes on the archipelago's volcanic arc and hotspot islands.
pub fn score_archipelago_volcanoes(
    ctx: &TectonicTopologyFindNearestCell<'_, '_>,
    volc_score: &mut [f32],
    volc_setting: &mut [u8],
) {
    let s = (ctx.span_x * ctx.span_y).sqrt();
    let hs_rad = 0.24 * s;
    for c in 0..ctx.n {
        let h = ctx.args.gen.h[c] as f64;
        if h < 31.0 || ctx.mesh.cell_boundary_flags[c] == 1 {
            continue;
        }
        let cx = ctx.cell_x[c] as f64;
        let cy = ctx.cell_y[c] as f64;
        let elev_score = clamp((h - 28.0) / 42.0, 0.0, 1.0);
        let d_arc = ctx.fields.sub_arc_field.dist[c] as f64;
        let arc_bonus = if d_arc < 0.16 { 0.35 * (1.0 - d_arc / 0.16) } else { 0.0 };
        let near_hs = ctx.hotspots.iter().any(|hs| crate::math::len2(cx - hs.x, cy - hs.y) < hs_rad);
        let sc = clamp(elev_score * 0.72 + arc_bonus + if near_hs { 0.22 } else { 0.0 }, 0.0, 1.0);
        if sc > volc_score[c] as f64 {
            volc_score[c] = sc as f32;
            volc_setting[c] = if near_hs && arc_bonus < 0.12 { 4 } else { 2 };
        }
    }
}

/// Sinks the outer map border of an `archipelago` world cleanly into open abyssal sea.
pub fn sink_archipelago_rim(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>) {
    let n = ctx.n;
    let mesh = ctx.mesh;
    for c in 0..n {
        let cu = ctx.cell_u[c] as f64;
        let cv = ctx.cell_v[c] as f64;
        let raw_edge = cu.min(1.0 - cu).min(cv).min(1.0 - cv);
        let cx = ctx.cell_x[c] as f64;
        let cy = ctx.cell_y[c] as f64;
        let edge_warp = 0.018 * ctx.noise.fbm(cx * 2.6 + 1.3, cy * 2.6 - 2.1, 2);
        let eff_edge = raw_edge + edge_warp;
        let abyss = 3.0 + 1.4 * (0.5 + 0.5 * ctx.detail_noise.fbm(cx * 3.8 - 1.1, cy * 3.8 + 2.3, 2));
        let h = &mut ctx.args.gen.h;
        if mesh.cell_boundary_flags[c] == 1 || raw_edge < 0.032 {
            h[c] = f64::min(h[c] as f64, abyss) as f32;
        } else if eff_edge < 0.068 {
            let t = smoothstep(0.032, 0.068, eff_edge);
            h[c] = f64::min(h[c] as f64, abyss + (h[c] as f64 - abyss) * t) as f32;
        }
    }
}
