//! Spine, multi-sublobe continental mass, and flanking gulf blueprint for `isthmus` (#61).

use super::get_blob_power::clamp;
pub use super::isthmus_frames::{
    build_macro_frame, pick_archetype, pick_curve, pick_relief, sample_spine, sample_spine_at, BridgeReliefStyle,
    EdgeSegment, IsthmusArchetype, SPINE_SAMPLES,
};
use crate::core::Prng;
use std::f64::consts::PI;

#[derive(Clone, Copy, Debug)]
pub struct AnisoBlob {
    pub cx: f64,
    pub cy: f64,
    pub rx: f64,
    pub ry: f64,
    pub cos_a: f64,
    pub sin_a: f64,
    pub weight: f64,
}

#[derive(Clone, Debug)]
pub struct LobeSpec {
    pub sublobes: Vec<AnisoBlob>,
    pub coves: Vec<AnisoBlob>,
    pub edge_anchors: Vec<EdgeSegment>,
}

#[derive(Clone, Copy, Debug)]
pub struct GulfBasin {
    pub center: [f64; 2],
    pub rx: f64,
    pub ry: f64,
    pub cos_a: f64,
    pub sin_a: f64,
    pub strength: f64,
}

#[derive(Clone, Debug)]
pub struct IsthmusLayout {
    pub archetype: IsthmusArchetype,
    pub relief_style: BridgeReliefStyle,
    pub span_x: f64,
    pub span_y: f64,
    pub min_span: f64,
    pub spine_pts: Vec<[f64; 2]>,
    pub spine_len: f64,
    pub neck_t: f64,
    pub neck_half_w: f64,
    pub flare_pos: f64,
    pub flare_neg: f64,
    pub lobe_a_max_t: f64,
    pub lobe_b_min_t: f64,
    pub lobe_a: LobeSpec,
    pub lobe_b: LobeSpec,
    pub bridge_headlands: Vec<AnisoBlob>,
    pub gulf_pos: GulfBasin,
    pub gulf_neg: GulfBasin,
    pub warp_off_a: [f64; 2],
    pub warp_off_b: [f64; 2],
    pub side_seed_pos: [f64; 2],
    pub side_seed_neg: [f64; 2],
}

struct LobeBasis {
    anchor: [f64; 2],
    inward: [f64; 2],
    perp: [f64; 2],
    cross_base: f64,
    axial_base: f64,
}

fn push_lobe_capes_and_coves(
    rng: &mut Prng,
    b: &LobeBasis,
    sublobes: &mut Vec<AnisoBlob>,
    coves: &mut Vec<AnisoBlob>,
) {
    let cape_count = rng.int(1.0, 2.0) as usize;
    for k in 0..cape_count {
        let side = if k == 0 { if rng.next_unit() < 0.5 { 1.0 } else { -1.0 } } else { -1.0 };
        let lat_off = side * b.cross_base * rng.range(0.75, 1.20);
        let ax_off = b.axial_base * rng.range(0.10, 0.52);
        let ang = rng.range(0.0, PI);
        sublobes.push(AnisoBlob {
            cx: b.anchor[0] + b.perp[0] * lat_off + b.inward[0] * ax_off,
            cy: b.anchor[1] + b.perp[1] * lat_off + b.inward[1] * ax_off,
            rx: b.cross_base * rng.range(0.32, 0.52),
            ry: b.axial_base * rng.range(0.28, 0.48),
            cos_a: ang.cos(), sin_a: ang.sin(), weight: rng.range(0.78, 0.94),
        });
    }
    for side in [-1.0_f64, 1.0] {
        if rng.next_unit() < 0.72 {
            let lat_off = side * b.cross_base * rng.range(0.45, 0.92);
            let ax_off = b.axial_base * rng.range(0.45, 0.82);
            let ang = rng.range(0.0, PI);
            coves.push(AnisoBlob {
                cx: b.anchor[0] + b.perp[0] * lat_off + b.inward[0] * ax_off,
                cy: b.anchor[1] + b.perp[1] * lat_off + b.inward[1] * ax_off,
                rx: b.cross_base * rng.range(0.22, 0.36),
                ry: b.axial_base * rng.range(0.24, 0.42),
                cos_a: ang.cos(), sin_a: ang.sin(), weight: rng.range(0.55, 0.90),
            });
        }
    }
}

struct LobeMetrics<'a> {
    chord_len: f64,
    cross_span: f64,
    min_s: f64,
    spine_pts: &'a [[f64; 2]],
    spine_tangs: &'a [[f64; 2]],
    is_lobe_a: bool,
    limit_t: f64,
}

/// Adds two progressively tapering continental shoulder sublobes along the curved spine so each
/// continent funnels organically into the bridge instead of meeting it at a flat 90° T-wall.
fn push_funnel_shoulders(rng: &mut Prng, metrics: &LobeMetrics<'_>, cross_base: f64, axial_base: f64, sublobes: &mut Vec<AnisoBlob>) {
    let steps = if metrics.is_lobe_a {
        [metrics.limit_t * 0.42, metrics.limit_t * 0.80]
    } else {
        [1.0 - (1.0 - metrics.limit_t) * 0.42, 1.0 - (1.0 - metrics.limit_t) * 0.80]
    };
    let mut side = if rng.next_unit() < 0.5 { 1.0 } else { -1.0 };
    for (k, &ts) in steps.iter().enumerate() {
        let (pt, tang) = sample_spine_at(metrics.spine_pts, metrics.spine_tangs, ts);
        let norm = [-tang[1], tang[0]];
        let taper = if k == 0 { 0.70 } else { 0.46 };
        let lat_shift = side * cross_base * rng.range(0.10, 0.28) * taper;
        let ang = tang[1].atan2(tang[0]) + rng.range(-0.35, 0.35);
        sublobes.push(AnisoBlob {
            cx: pt[0] + norm[0] * lat_shift,
            cy: pt[1] + norm[1] * lat_shift,
            rx: axial_base * rng.range(0.38, 0.52) * (if k == 0 { 1.0 } else { 0.78 }),
            ry: cross_base * rng.range(0.56, 0.76) * taper,
            cos_a: ang.cos(), sin_a: ang.sin(), weight: rng.range(0.88, 1.00),
        });
        side = -side;
    }
}

/// Builds 6–7 randomized anisotropic continental sub-lobes (core + flanks + tapering spine
/// shoulders + capes) and 1–2 coastal coves around `anchor`.
fn build_lobe_spec(
    rng: &mut Prng,
    anchor: [f64; 2],
    inward: [f64; 2],
    metrics: &LobeMetrics<'_>,
    scale: f64,
    edge_anchors: Vec<EdgeSegment>,
) -> LobeSpec {
    let perp = [-inward[1], inward[0]];
    // Scale inward continental depth proportionally with `chord_len` (no artificial `0.26 * min_s`
    // cap that starved long-axis landmasses into shallow edge strips).
    let axial_base = (0.19 * metrics.chord_len).clamp(0.16 * metrics.min_s, 0.29 * metrics.chord_len) * scale;
    let cross_base = rng.range(0.18, 0.25) * metrics.cross_span * scale;
    let basis = LobeBasis { anchor, inward, perp, cross_base, axial_base };
    let mut sublobes = Vec::with_capacity(7);
    let mut coves = Vec::with_capacity(2);

    let core_ang = rng.range(0.0, PI);
    sublobes.push(AnisoBlob {
        cx: anchor[0], cy: anchor[1],
        rx: cross_base * rng.range(0.88, 1.12), ry: axial_base * rng.range(0.92, 1.16),
        cos_a: core_ang.cos(), sin_a: core_ang.sin(), weight: 1.0,
    });
    for side in [-1.0_f64, 1.0] {
        let lat_off = side * cross_base * rng.range(0.55, 0.95);
        let ax_off = axial_base * rng.range(-0.15, 0.34);
        let ang = rng.range(0.0, PI);
        sublobes.push(AnisoBlob {
            cx: anchor[0] + perp[0] * lat_off + inward[0] * ax_off,
            cy: anchor[1] + perp[1] * lat_off + inward[1] * ax_off,
            rx: cross_base * rng.range(0.58, 0.88),
            ry: axial_base * rng.range(0.62, 0.95),
            cos_a: ang.cos(), sin_a: ang.sin(), weight: rng.range(0.88, 1.04),
        });
    }
    push_funnel_shoulders(rng, metrics, cross_base, axial_base, &mut sublobes);
    push_lobe_capes_and_coves(rng, &basis, &mut sublobes, &mut coves);
    LobeSpec { sublobes, coves, edge_anchors }
}

/// Adds 1–2 asymmetric secondary peninsulas/headlands along longer bridges (Yucatán / Azuero /
/// Nicoya style), placed well away from `neck_t` on one side at a time to break any tubular look.
fn build_bridge_headlands(
    rng: &mut Prng,
    spine_pts: &[[f64; 2]],
    spine_tangs: &[[f64; 2]],
    gp: &GulfParams,
    spine_len: f64,
) -> Vec<AnisoBlob> {
    let mut out = Vec::new();
    if spine_len < 1.05 * gp.min_s {
        return out;
    }
    let min_dt = (0.20 * gp.min_s / spine_len).clamp(0.13, 0.24);
    let candidates = [
        (gp.neck_t - min_dt * rng.range(1.05, 1.45), if rng.next_unit() < 0.5 { 1.0 } else { -1.0 }),
        (gp.neck_t + min_dt * rng.range(1.05, 1.45), if rng.next_unit() < 0.5 { 1.0 } else { -1.0 }),
    ];
    for (th, side) in candidates {
        if !(0.16..=0.84).contains(&th) {
            continue;
        }
        let (pt, tang) = sample_spine_at(spine_pts, spine_tangs, th);
        let norm = [-tang[1] * side, tang[0] * side];
        let jut = gp.neck_half_w + rng.range(0.04, 0.085) * gp.min_s;
        let ang = tang[1].atan2(tang[0]) + side * rng.range(0.28, 0.85);
        out.push(AnisoBlob {
            cx: pt[0] + norm[0] * jut,
            cy: pt[1] + norm[1] * jut,
            rx: rng.range(0.085, 0.145) * gp.min_s,
            ry: rng.range(0.060, 0.105) * gp.min_s,
            cos_a: ang.cos(), sin_a: ang.sin(), weight: rng.range(0.92, 1.08),
        });
    }
    out
}

struct GulfParams {
    neck_t: f64,
    neck_half_w: f64,
    min_s: f64,
}

/// Builds the flanking oceanic gulf basin on `side` (`+1.0` or `-1.0`) of the bridge neck.
/// Uses isotropic metric radii centered on the pinch so gulfs indent organically around the neck
/// without shearing distant continental shoulders into perpendicular walls.
fn build_gulf_basin(
    rng: &mut Prng,
    spine_pts: &[[f64; 2]],
    spine_tangents: &[[f64; 2]],
    gp: &GulfParams,
    side: f64,
) -> GulfBasin {
    let t_g = clamp(gp.neck_t + rng.range(-0.07, 0.07), 0.28, 0.72);
    let (pt, tang) = sample_spine_at(spine_pts, spine_tangents, t_g);
    let norm = [-tang[1] * side, tang[0] * side];
    let offset = gp.neck_half_w + rng.range(0.22, 0.34) * gp.min_s;
    let ang = tang[1].atan2(tang[0]) + rng.range(-0.22, 0.22);
    GulfBasin {
        center: [pt[0] + norm[0] * offset, pt[1] + norm[1] * offset],
        rx: rng.range(0.17, 0.25) * gp.min_s,
        ry: rng.range(0.21, 0.31) * gp.min_s,
        cos_a: ang.cos(),
        sin_a: ang.sin(),
        strength: rng.range(0.95, 1.25),
    }
}

/// Generates a complete, aspect-ratio-aware `IsthmusLayout` from `rng`.
pub fn build_isthmus_layout(rng: &mut Prng, span_x: f64, span_y: f64) -> IsthmusLayout {
    let min_span = span_x.min(span_y);
    let archetype = pick_archetype(rng);
    let curve = pick_curve(rng, archetype);
    let relief_style = pick_relief(rng);
    let frame = build_macro_frame(rng, archetype, span_x, span_y);
    let (spine_pts, spine_tangents, spine_len) = sample_spine(rng, curve, &frame, span_x, span_y);

    let dx = frame.b[0] - frame.a[0];
    let dy = frame.b[1] - frame.a[1];
    let chord_len = crate::math::len2(dx, dy).max(1e-6);
    let dir_ab = [dx / chord_len, dy / chord_len];
    let dir_ba = [-dir_ab[0], -dir_ab[1]];

    let neck_t = match archetype {
        IsthmusArchetype::AsymmetricAnchor => rng.range(0.46, 0.62),
        _ => rng.range(0.38, 0.62),
    };
    let neck_half_w = match archetype {
        IsthmusArchetype::AsymmetricAnchor => rng.range(0.050, 0.068) * min_span,
        _ => rng.range(0.052, 0.074) * min_span,
    };
    let flare_pos = rng.range(0.95, 1.55);
    let flare_neg = rng.range(0.95, 1.55);
    let waist_dt = (rng.range(0.11, 0.16) * min_span / spine_len).clamp(0.075, 0.16);
    let lobe_a_max_t = clamp(neck_t - waist_dt, 0.24, 0.52);
    let lobe_b_min_t = clamp(neck_t + waist_dt, 0.48, 0.76);

    let cross_span = (dir_ab[1].abs() * span_x + dir_ab[0].abs() * span_y).min(min_span * 1.35);
    let lm_a = LobeMetrics {
        chord_len, cross_span, min_s: min_span, spine_pts: &spine_pts, spine_tangs: &spine_tangents,
        is_lobe_a: true, limit_t: lobe_a_max_t,
    };
    let lm_b = LobeMetrics {
        chord_len, cross_span, min_s: min_span, spine_pts: &spine_pts, spine_tangs: &spine_tangents,
        is_lobe_a: false, limit_t: lobe_b_min_t,
    };
    let lobe_a = build_lobe_spec(rng, frame.a, dir_ab, &lm_a, frame.scale_a, frame.edges_a);
    let lobe_b = build_lobe_spec(rng, frame.b, dir_ba, &lm_b, frame.scale_b, frame.edges_b);
    let gp = GulfParams { neck_t, neck_half_w, min_s: min_span };
    let bridge_headlands = build_bridge_headlands(rng, &spine_pts, &spine_tangents, &gp, spine_len);
    let gulf_pos = build_gulf_basin(rng, &spine_pts, &spine_tangents, &gp, 1.0);
    let gulf_neg = build_gulf_basin(rng, &spine_pts, &spine_tangents, &gp, -1.0);

    let warp_off_a = [rng.range(-9.0, 9.0), rng.range(-9.0, 9.0)];
    let warp_off_b = [rng.range(-9.0, 9.0), rng.range(-9.0, 9.0)];
    let side_seed_pos = [rng.range(-9.0, 9.0), rng.range(-9.0, 9.0)];
    let side_seed_neg = [rng.range(-9.0, 9.0), rng.range(-9.0, 9.0)];

    IsthmusLayout {
        archetype, relief_style, span_x, span_y, min_span, spine_pts, spine_len, neck_t,
        neck_half_w, flare_pos, flare_neg, lobe_a_max_t, lobe_b_min_t, lobe_a, lobe_b,
        bridge_headlands, gulf_pos, gulf_neg, warp_off_a, warp_off_b, side_seed_pos, side_seed_neg,
    }
}
