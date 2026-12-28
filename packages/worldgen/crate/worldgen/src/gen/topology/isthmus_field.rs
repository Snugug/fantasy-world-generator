//! Resolution-independent domain-warped continental & land-bridge heightfield for `isthmus` (#61).
//!
//! Evaluates each Voronoi cell in isotropic metric space `[0, span_x] × [0, span_y]`, smoothly
//! combining the two multi-sublobe continental landmasses, the flanking oceanic gulf basins that
//! prevent Pangea-like merging, and the narrow asymmetric sinuous land bridge.

use super::get_blob_power::clamp;
use super::heightmap_generator::HeightmapGenerator;
use super::isthmus_layout::{
    AnisoBlob, BridgeReliefStyle, EdgeSegment, GulfBasin, IsthmusLayout, LobeSpec, SPINE_SAMPLES,
};

#[inline]
pub fn smoothstep(e0: f64, e1: f64, x: f64) -> f64 {
    let t = clamp((x - e0) / (e1 - e0), 0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

#[inline]
fn smax(a: f64, b: f64, k: f64) -> f64 {
    let h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
    a * (1.0 - h) + b * h + k * h * (1.0 - h)
}

/// Closest projection of `(x, y)` onto the sampled bridge spine polyline.
#[derive(Clone, Copy)]
pub struct SpineProjection {
    pub t: f64,
    pub dist: f64,
    pub signed_side: f64,
}

pub fn project_onto_spine(x: f64, y: f64, layout: &IsthmusLayout) -> SpineProjection {
    let pts = &layout.spine_pts;
    let segs = SPINE_SAMPLES - 1;
    let mut best_d2 = f64::INFINITY;
    let mut best_t = 0.0;
    let mut best_cross = 0.0;

    for i in 0..segs {
        let a = pts[i];
        let b = pts[i + 1];
        let abx = b[0] - a[0];
        let aby = b[1] - a[1];
        let ab2 = (abx * abx + aby * aby).max(1e-12);
        let apx = x - a[0];
        let apy = y - a[1];
        let u = clamp((apx * abx + apy * aby) / ab2, 0.0, 1.0);
        let px = a[0] + abx * u;
        let py = a[1] + aby * u;
        let dx = x - px;
        let dy = y - py;
        let d2 = dx * dx + dy * dy;
        if d2 < best_d2 {
            best_d2 = d2;
            best_t = (i as f64 + u) / segs as f64;
            best_cross = abx * dy - aby * dx;
        }
    }
    SpineProjection {
        t: best_t,
        dist: best_d2.sqrt(),
        signed_side: if best_cross >= 0.0 { 1.0 } else { -1.0 },
    }
}

/// Normalized signed margin of an anisotropic ellipse (`> 0` inside, `0` on boundary).
#[inline]
fn eval_blob_margin(x: f64, y: f64, b: &AnisoBlob, norm_scale: f64) -> f64 {
    let dx = x - b.cx;
    let dy = y - b.cy;
    let lx = dx * b.cos_a + dy * b.sin_a;
    let ly = -dx * b.sin_a + dy * b.cos_a;
    let r = crate::math::len2(lx / b.rx, ly / b.ry);
    let avg_r = 0.5 * (b.rx + b.ry);
    (1.0 - r) * (avg_r / norm_scale) * b.weight
}

/// Signed margin for an open-boundary continental edge anchor segment.
fn eval_edge_anchor(x: f64, y: f64, seg: &EdgeSegment, sx: f64, sy: f64, norm_scale: f64) -> f64 {
    let (along, d_edge) = match seg.edge {
        0 => (y, x),
        1 => (y, sx - x),
        2 => (x, y),
        _ => (x, sy - y),
    };
    let d_along = if along < seg.lo {
        seg.lo - along
    } else if along > seg.hi {
        along - seg.hi
    } else {
        0.0
    };
    let d_out = crate::math::len2(d_along, (d_edge - seg.depth).max(0.0));
    let margin = if d_along == 0.0 && d_edge < seg.depth {
        seg.depth - d_edge
    } else {
        -d_out
    };
    margin / norm_scale
}

/// Evaluates the organic multi-sublobe continental potential of one landmass, trimmed by its
/// coves, its axial waist boundary, and the two flanking oceanic gulfs.
fn eval_lobe_margin(
    wx: f64,
    wy: f64,
    proj: SpineProjection,
    lobe: &LobeSpec,
    is_lobe_a: bool,
    layout: &IsthmusLayout,
    coast_fbm: f64,
) -> f64 {
    let norm = 0.14 * layout.min_span;
    let mut phi = -6.0;
    for b in &lobe.sublobes {
        phi = smax(phi, eval_blob_margin(wx, wy, b, norm), 0.28);
    }
    for seg in &lobe.edge_anchors {
        phi = smax(phi, eval_edge_anchor(wx, wy, seg, layout.span_x, layout.span_y, norm), 0.24);
    }
    // Protect each lobe's outer continental border anchor from gulf/cove erosion
    let border_protect = if is_lobe_a {
        smoothstep(0.10, 0.24, proj.t)
    } else {
        smoothstep(0.90, 0.76, proj.t)
    };
    for cove in &lobe.coves {
        let cm = eval_blob_margin(wx, wy, cove, norm);
        if cm > -0.25 {
            phi -= smoothstep(-0.25, 0.55, cm) * 0.85 * border_protect;
        }
    }
    phi += coast_fbm * 0.26;

    // Taper cleanly back before the narrow neck using a smooth metric transition so lobes
    // funnel organically into the shoulders without flat perpendicular 90° walls.
    let trim_span = (0.16 * layout.min_span / layout.spine_len).clamp(0.09, 0.18);
    let waist_trim = if is_lobe_a {
        smoothstep(layout.lobe_a_max_t - trim_span * 0.45, layout.lobe_a_max_t + trim_span, proj.t)
    } else {
        smoothstep(layout.lobe_b_min_t + trim_span * 0.45, layout.lobe_b_min_t - trim_span, proj.t)
    };
    phi -= waist_trim * 2.25;

    // Carve both flanking gulfs cleanly out of the lobes' inner shoulders (never punching the outer edge)
    let gulf_cut = eval_gulf_suppression(wx, wy, &layout.gulf_pos) + eval_gulf_suppression(wx, wy, &layout.gulf_neg);
    phi -= gulf_cut * 1.65 * border_protect;
    phi
}

fn eval_gulf_suppression(wx: f64, wy: f64, g: &GulfBasin) -> f64 {
    let dx = wx - g.center[0];
    let dy = wy - g.center[1];
    let lx = dx * g.cos_a + dy * g.sin_a;
    let ly = -dx * g.sin_a + dy * g.cos_a;
    let r = crate::math::len2(lx / g.rx, ly / g.ry);
    (1.0 - smoothstep(0.45, 1.25, r)) * g.strength
}

/// Evaluates the narrow sinuous land bridge potential with metric-arc-length shoulder flaring,
/// independent asymmetric `+`/`-` coastal modulation, and secondary bridge headlands so long
/// bridges organically funnel into both landmasses rather than reading as constant-width tubes.
fn eval_bridge_margin(
    wx: f64,
    wy: f64,
    proj: SpineProjection,
    layout: &IsthmusLayout,
    gen: &HeightmapGenerator<'_>,
    cell_spacing: f64,
) -> f64 {
    let min_s = layout.min_span;
    let w_min = layout.neck_half_w.max(1.85 * cell_spacing);
    let s_from_neck = (proj.t - layout.neck_t).abs() * layout.spine_len;
    let u_metric = (s_from_neck / (0.34 * min_s)).min(1.45);
    let flare = if proj.signed_side >= 0.0 { layout.flare_pos } else { layout.flare_neg };
    let w_base = w_min * (1.0 + flare * u_metric.powf(1.65));

    let seed = if proj.signed_side >= 0.0 { layout.side_seed_pos } else { layout.side_seed_neg };
    let s_norm = (proj.t * layout.spine_len) / min_s;
    let pinch_damp = smoothstep(0.08 * min_s, 0.22 * min_s, s_from_neck);
    let macro_swell = 0.40 * pinch_damp * gen.warp_noise.fbm(s_norm * 2.5 + seed[0], seed[1], 2);
    let meso_bays = (0.16 + 0.14 * pinch_damp) * gen.warp_noise.fbm(s_norm * 5.8 - seed[1], seed[0], 3);
    let side_mod = clamp(1.0 + macro_swell + meso_bays, 0.78 - 0.08 * pinch_damp, 1.56);
    let w_side = (w_base * side_mod).max(1.65 * cell_spacing);

    let norm = 0.14 * min_s;
    let mut phi = (w_side - proj.dist) / norm;
    for hl in &layout.bridge_headlands {
        phi = smax(phi, eval_blob_margin(wx, wy, hl, norm), 0.34);
    }
    phi
}

/// Maps combined signed land margin `phi` to FMG 0..100 base height with realistic shelves and
/// gentle rolling lowlands before mountain ranges and coastal detail are added.
fn margin_to_height(
    phi: f64,
    phi_bridge: f64,
    proj: SpineProjection,
    layout: &IsthmusLayout,
    rolling: f64,
) -> f64 {
    if phi >= 0.0 {
        let inland = 1.0 - (-phi * 1.45).exp();
        let relief_bias = match layout.relief_style {
            BridgeReliefStyle::CordilleranSpine => {
                if phi_bridge > 0.0 { 4.2 * smoothstep(0.0, 0.45, phi_bridge) } else { 0.0 }
            }
            BridgeReliefStyle::LowlandSaddle => {
                let neck_bell = (-(proj.t - layout.neck_t).powi(2) / 0.045).exp();
                -2.2 * neck_bell * smoothstep(0.0, 0.35, phi)
            }
            BridgeReliefStyle::AsymmetricHighland => {
                3.2 * (1.0 - smoothstep(0.28, 0.72, proj.t)) * smoothstep(0.0, 0.40, phi)
            }
        };
        let land_h = 20.4 + inland * 13.8 + relief_bias + rolling * (1.4 + 2.8 * inland);
        clamp(land_h, 20.2, 42.0)
    } else {
        let d = -phi;
        if d <= 0.48 {
            let t = smoothstep(0.0, 0.48, d);
            clamp(19.4 - t * 8.2 + rolling * 1.0, 9.5, 19.6)
        } else {
            let t = smoothstep(0.48, 2.20, d);
            clamp(11.2 - t * 7.2 + rolling * 1.3, 2.5, 11.8)
        }
    }
}

/// Evaluates the full base heightmap for `isthmus`, returning per-cell warped spine projections
/// so downstream relief, island placement, and continuity guards track the actual sinuous coast.
pub fn evaluate_isthmus_base_field(
    gen: &mut HeightmapGenerator<'_>,
    layout: &IsthmusLayout,
) -> Vec<SpineProjection> {
    let n = gen.mesh.cell_count as usize;
    let (sx, sy, min_s) = (layout.span_x, layout.span_y, layout.min_span);
    let cell_spacing = ((sx * sy) / (n as f64).max(100.0)).sqrt();
    let mut warped_projs = Vec::with_capacity(n);

    for c in 0..n {
        let x = gen.cell_nx(c) * sx;
        let y = gen.cell_ny(c) * sy;

        let f_mac = 2.05 / min_s;
        let f_mes = 5.10 / min_s;
        let wx = x
            + 0.056 * min_s * gen.warp_noise.fbm(x * f_mac + layout.warp_off_a[0], y * f_mac + layout.warp_off_a[1], 3)
            + 0.015 * min_s * gen.warp_noise.fbm(x * f_mes - layout.warp_off_b[0], y * f_mes + layout.warp_off_b[1], 2);
        let wy = y
            + 0.056 * min_s * gen.warp_noise.fbm(x * f_mac + layout.warp_off_b[0], y * f_mac - layout.warp_off_b[1], 3)
            + 0.015 * min_s * gen.warp_noise.fbm(x * f_mes + layout.warp_off_a[1], y * f_mes - layout.warp_off_a[0], 2);

        let proj_w = project_onto_spine(wx, wy, layout);
        warped_projs.push(proj_w);
        let coast_fbm = gen.warp_noise.fbm(wx * (4.2 / min_s) + 3.1, wy * (4.2 / min_s) - 2.7, 3);
        let rolling = gen.warp_noise.fbm(x * (3.6 / min_s) - 1.9, y * (3.6 / min_s) + 4.3, 3);

        let phi_a = eval_lobe_margin(wx, wy, proj_w, &layout.lobe_a, true, layout, coast_fbm);
        let phi_b = eval_lobe_margin(wx, wy, proj_w, &layout.lobe_b, false, layout, coast_fbm);
        let phi_bridge = eval_bridge_margin(wx, wy, proj_w, layout, gen, cell_spacing);
        let phi_lobes = smax(phi_a, phi_b, 0.22);
        let phi = smax(phi_lobes, phi_bridge, 0.38);

        gen.h[c] = margin_to_height(phi, phi_bridge, proj_w, layout, rolling) as f32;
    }
    gen.has_data = true;
    warped_projs
}
