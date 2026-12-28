//! Resolution-independent domain-warped heightfield evaluation for `taklamakan` (#28).
//!
//! Evaluates each Voronoi cell in isotropic metric space `[0, span_x] × [0, span_y]`:
//! 1. Sculpted continental steppe & dissected upland plateau base (valleys, hills, escarpments).
//! 2. Smooth-minimum warped interior basin depressions + lowest endorheic playa sink.
//! 3. Broad, rugged, branching two-sided orogenic mountain belts carved by multi-octave ridged
//!    multifractal noise (arêtes, transverse valleys, foothills, and syntaxis knots).

use super::get_blob_power::clamp;
use super::heightmap_generator::HeightmapGenerator;
use super::taklamakan_layout::{BasinDepression, OrogenicArc, TaklamakanLayout};

#[inline]
fn smoothstep(e0: f64, e1: f64, x: f64) -> f64 {
    let t = clamp((x - e0) / (e1 - e0), 0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

#[inline]
fn smax(a: f64, b: f64, k: f64) -> f64 {
    let h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
    a * (1.0 - h) + b * h + k * h * (1.0 - h)
}

/// Closest projection of `(x, y)` onto a polyline: `(dist, t ∈ [0, 1], signed_side)`.
fn project_polyline(x: f64, y: f64, pts: &[[f64; 2]]) -> (f64, f64, f64) {
    let segs = pts.len().saturating_sub(1);
    if segs == 0 {
        return (f64::INFINITY, 0.0, 1.0);
    }
    let mut best_d2 = f64::INFINITY;
    let mut best_t = 0.0;
    let mut best_cross = 0.0;
    for i in 0..segs {
        let [ax, ay] = pts[i];
        let [bx, by] = pts[i + 1];
        let abx = bx - ax;
        let aby = by - ay;
        let ab2 = (abx * abx + aby * aby).max(1e-12);
        let u = clamp(((x - ax) * abx + (y - ay) * aby) / ab2, 0.0, 1.0);
        let dx = x - (ax + abx * u);
        let dy = y - (ay + aby * u);
        let d2 = dx * dx + dy * dy;
        if d2 < best_d2 {
            best_d2 = d2;
            best_t = (i as f64 + u) / segs as f64;
            best_cross = abx * dy - aby * dx;
        }
    }
    (best_d2.sqrt(), best_t, if best_cross >= 0.0 { 1.0 } else { -1.0 })
}

/// Evaluates how deeply `(wx, wy)` sits inside one warped elliptical depression (`0..1`).
#[inline]
fn eval_depression_weight(wx: f64, wy: f64, d: &BasinDepression) -> f64 {
    let dx = wx - d.cx;
    let dy = wy - d.cy;
    let lx = (dx * d.cos_a + dy * d.sin_a) / d.rx.max(1e-6);
    let ly = (-dx * d.sin_a + dy * d.cos_a) / d.ry.max(1e-6);
    let r = crate::math::len2(lx, ly);
    1.0 - smoothstep(1.0 - d.rim_softness, 1.0 + d.rim_softness * 0.85, r)
}

/// Evaluates the carved basin height from `plateau_base` using smooth-union of all depressions
/// plus the deepest playa sink, keeping boundary steppes uncarved so endorheic drainage holds.
fn eval_basin_surface(
    wx: f64,
    wy: f64,
    x: f64,
    y: f64,
    plateau_base: f64,
    layout: &TaklamakanLayout,
    floor_grain: f64,
) -> (f64, f64, f64) {
    let d_edge = x.min(layout.span_x - x).min(y).min(layout.span_y - y);
    let edge_guard = smoothstep(0.055 * layout.min_span, 0.16 * layout.min_span, d_edge);

    let mut carved = plateau_base;
    let mut basin_depth_w = 0.0_f64;
    for dep in &layout.depressions {
        let w = eval_depression_weight(wx, wy, dep) * edge_guard;
        if w > 1e-4 {
            let target = dep.floor_h + floor_grain * 2.4;
            let cand = plateau_base * (1.0 - w) + target * w;
            if cand < carved {
                carved = cand;
            }
            basin_depth_w = basin_depth_w.max(w);
        }
    }
    let wp = eval_depression_weight(wx, wy, &layout.playa_sink) * edge_guard;
    if wp > 1e-4 {
        let target = layout.playa_sink.floor_h + floor_grain * 1.1;
        let cand = carved * (1.0 - wp) + target * wp;
        carved = carved.min(cand);
        basin_depth_w = basin_depth_w.max(wp);
    }
    (carved, basin_depth_w, wp)
}

/// Evaluates one rugged, jagged, branching two-sided orogenic belt's ridge boost & footprint.
fn eval_arc_contribution(
    wx: f64,
    wy: f64,
    arc: &OrogenicArc,
    min_s: f64,
    gen: &HeightmapGenerator<'_>,
) -> (f64, f64) {
    let (dist, t, side) = project_polyline(wx, wy, &arc.pts);
    let base_hw = if side >= 0.0 { arc.half_w_pos } else { arc.half_w_neg };
    // Strong along-range width variation so belts swell into wide massifs & pinch into gorges
    let width_mod = clamp(
        1.0 + 0.52 * gen.warp_noise.fbm(wx * (2.9 / min_s) + arc.salt, wy * (2.9 / min_s) - arc.salt * 0.7, 3),
        0.52,
        1.62,
    );
    let eff_hw = base_hw * width_mod;
    let outer_reach = eff_hw * 1.65;
    if dist >= outer_reach {
        return (0.0, 0.0);
    }

    let mut end_taper = 1.0;
    if arc.taper_start {
        end_taper *= smoothstep(0.0, 0.24, t);
    }
    if arc.taper_end {
        end_taper *= smoothstep(1.0, 0.76, t);
    }

    let mut pass_mult = 1.0;
    for p in &arc.passes {
        let dt = (t - p.t) / p.width_t.max(0.02);
        pass_mult *= 1.0 - p.depth * (-dt * dt).exp();
    }

    let norm_d = dist / eff_hw.max(1e-6);
    let apron = 1.0 - smoothstep(0.0, 1.65, norm_d);
    let core = (1.0 - smoothstep(0.0, 1.05, norm_d)).powf(1.35);

    // Multi-scale ridged multifractal alpine carving breaks smooth ribbons into jagged massifs,
    // dendritic branching ridges, transverse river gorges, and uneven rocky foothill ribs!
    let rx = wx * (4.6 / min_s) + arc.salt * 2.3;
    let ry = wy * (4.6 / min_s) - arc.salt * 1.9;
    let r_macro = gen.warp_noise.ridge(rx, ry, 3);
    let r_meso = gen.warp_noise.ridge(rx * 2.15 - 4.3, ry * 2.15 + 3.7, 3);
    let r_fine = gen.warp_noise.ridge(rx * 4.3 + 2.1, ry * 4.3 - 5.4, 2);
    let dendritic = smoothstep(0.14, 0.86, 0.52 * r_macro + 0.34 * r_meso + 0.14 * r_fine);
    // Longitudinal massif modulation creates staggered peaks & saddle lows along the chain
    let massif_swell = 0.72 + 0.48 * gen.warp_noise.fbm(rx * 0.55 - 1.3, ry * 0.55 + 2.9, 2);

    // Core stays coherent along the alpine axis while outer flanks fracture into dendritic ribs
    let carved_core = core * (0.34 + 0.84 * dendritic);
    let carved_flanks = apron * (0.12 + 0.62 * dendritic * r_macro);
    let profile = (0.68 * carved_core + 0.32 * carved_flanks) * massif_swell;

    let effective_pass = pass_mult * (0.40 + 0.60 * core) + (1.0 - core) * 0.60 * (1.0 - pass_mult);
    let boost = arc.crest_boost * profile * end_taper * effective_pass;
    (boost, apron * end_taper)
}

/// Evaluates the full resolution-independent `taklamakan` heightfield across all Voronoi cells.
pub fn evaluate_taklamakan_field(gen: &mut HeightmapGenerator<'_>, layout: &TaklamakanLayout) {
    let n = gen.mesh.cell_count as usize;
    let (sx, sy, min_s) = (layout.span_x, layout.span_y, layout.min_span);
    let f_mac = 1.85 / min_s;
    let f_mes = 4.90 / min_s;
    let f_fin = 10.5 / min_s;

    for c in 0..n {
        let u = gen.cell_nx(c);
        let v = gen.cell_ny(c);
        let x = u * sx;
        let y = v * sy;

        // 3-scale FBM domain warping so mountain chains & basins bend with zero geometric stiffness
        let wx = x
            + 0.095 * min_s * gen.warp_noise.fbm(x * f_mac + layout.warp_off_a[0], y * f_mac + layout.warp_off_a[1], 3)
            + 0.032 * min_s * gen.warp_noise.fbm(x * f_mes - layout.warp_off_b[0], y * f_mes + layout.warp_off_b[1], 2)
            + 0.010 * min_s * gen.warp_noise.fbm(x * f_fin + 3.1, y * f_fin - 2.7, 2);
        let wy = y
            + 0.095 * min_s * gen.warp_noise.fbm(x * f_mac + layout.warp_off_b[0], y * f_mac - layout.warp_off_b[1], 3)
            + 0.032 * min_s * gen.warp_noise.fbm(x * f_mes + layout.warp_off_a[1], y * f_mes - layout.warp_off_a[0], 2)
            + 0.010 * min_s * gen.warp_noise.fbm(x * f_fin - 4.7, y * f_fin + 1.9, 2);

        // Richly dissected outer continental plateau: rolling hills, upland valleys, and steppe mesas
        // (varies organically from ~380 m steppe valleys up to ~1,300 m dissected highland ridges)
        let tilt = (u - 0.5) * layout.tilt_vec[0] + (v - 0.5) * layout.tilt_vec[1];
        let macro_roll = gen.warp_noise.fbm(wx * (2.2 / min_s) - 1.7, wy * (2.2 / min_s) + 3.4, 3);
        let upland_ridge = gen.warp_noise.ridge(wx * (3.8 / min_s) + 5.1, wy * (3.8 / min_s) - 2.9, 3);
        let meso_hill = gen.warp_noise.fbm(wx * (6.8 / min_s) - 3.3, wy * (6.8 / min_s) + 4.7, 2);
        let plateau_base = layout.plateau_h + tilt + macro_roll * 9.5 + (upland_ridge - 0.45) * 7.5 + meso_hill * 3.0;

        // Carve interior basin depressions + lowest endorheic playa sink
        let (basin_h, basin_w, playa_w) = eval_basin_surface(wx, wy, x, y, plateau_base, layout, meso_hill);

        // Accumulate broad, rugged orogenic belts with Pamir-style syntaxis uplift at junctions
        let mut best_boost = 0.0_f64;
        let mut second_boost = 0.0_f64;
        let mut max_apron = 0.0_f64;
        for arc in &layout.arcs {
            let (b, ap) = eval_arc_contribution(wx, wy, arc, min_s, gen);
            max_apron = max_apron.max(ap);
            if b > best_boost {
                second_boost = best_boost;
                best_boost = b;
            } else if b > second_boost {
                second_boost = b;
            }
        }
        // Keep the terminal playa depression clear of encroaching spurs/horsts so every seed
        // preserves an open low endorheic floor where basin rivers converge.
        let playa_clear = 1.0 - 0.90 * smoothstep(0.28, 0.78, playa_w);
        let combined_boost = (best_boost + 0.30 * second_boost) * playa_clear;

        let ridge_h = (layout.plateau_h + tilt * 0.45 + macro_roll * 3.5) + combined_boost;
        let mtn_blend = smoothstep(0.12, 0.46, max_apron * playa_clear);
        let blended = basin_h * (1.0 - mtn_blend) + smax(basin_h, ridge_h, 5.0) * mtn_blend;

        // Rocky foothill & badlands micro-relief (damped cleanly on alluvial basin floor)
        let foothill_ridge = (gen.warp_noise.ridge(wx * (9.2 / min_s) + 1.1, wy * (9.2 / min_s) - 2.3, 2) - 0.42)
            * 4.4
            * (1.0 - 0.78 * basin_w);

        let mut h = blended + foothill_ridge;

        // Keep open map-frame valleys safely above the deep playa sink (so endorheic drainage
        // never leaks through a random noise dip) without ever creating a mountain border wall.
        if gen.mesh.cell_boundary_flags[c] == 1 && h < 49.5 {
            h = 49.5 + (h - 49.5) * 0.12;
        }

        gen.h[c] = clamp(h, 22.5, 98.5) as f32;
    }
    gen.has_data = true;
}
