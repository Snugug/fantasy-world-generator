//! Spine, multi-sublobe continental mass, and flanking gulf blueprint for `isthmus` (#61).

use super::get_blob_power::clamp;
pub use super::isthmus_frames::{
    build_macro_frame, pick_archetype, pick_curve, pick_relief, BridgeCurve, BridgeReliefStyle, EdgeSegment,
    IsthmusArchetype, MacroFrame,
};
use crate::core::Prng;
use std::f64::consts::PI;

pub const SPINE_SAMPLES: usize = 49;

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
    pub neck_t: f64,
    pub neck_half_w: f64,
    pub lobe_a_max_t: f64,
    pub lobe_b_min_t: f64,
    pub lobe_a: LobeSpec,
    pub lobe_b: LobeSpec,
    pub gulf_pos: GulfBasin,
    pub gulf_neg: GulfBasin,
    pub warp_off_a: [f64; 2],
    pub warp_off_b: [f64; 2],
    pub side_seed_pos: [f64; 2],
    pub side_seed_neg: [f64; 2],
}

/// Samples the smooth curved bridge centerline from `a` to `b` and its unit tangents.
fn sample_spine(
    rng: &mut Prng,
    curve: BridgeCurve,
    frame: &MacroFrame,
    sx: f64,
    sy: f64,
) -> (Vec<[f64; 2]>, Vec<[f64; 2]>) {
    let (a, b) = (frame.a, frame.b);
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    let chord = crate::math::len2(dx, dy).max(1e-6);
    let (nx, ny) = (-dy / chord, dx / chord);
    let min_s = sx.min(sy);
    let sign = frame.arc_bow_sign.unwrap_or_else(|| if rng.next_unit() < 0.5 { 1.0 } else { -1.0 });
    let phase = rng.range(-0.35, 0.35);
    let amp1 = match curve {
        BridgeCurve::SCurve => rng.range(0.085, 0.155) * min_s * sign,
        BridgeCurve::CArc if frame.arc_bow_sign.is_some() => rng.range(0.16, 0.23) * min_s * sign,
        BridgeCurve::CArc => rng.range(0.10, 0.16) * min_s * sign,
        BridgeCurve::Dogleg => rng.range(0.09, 0.15) * min_s * sign,
    };
    let amp2 = rng.range(0.025, 0.055) * min_s * (if rng.next_unit() < 0.5 { 1.0 } else { -1.0 });
    let shift = rng.range(0.40, 0.60);

    let mut pts = Vec::with_capacity(SPINE_SAMPLES);
    for i in 0..SPINE_SAMPLES {
        let t = i as f64 / (SPINE_SAMPLES - 1) as f64;
        let env = (PI * t).sin();
        let lat = match curve {
            BridgeCurve::SCurve => env * (amp1 * (2.0 * PI * t + phase).sin() + amp2 * env),
            BridgeCurve::CArc => env.powf(0.85) * amp1 + env * amp2 * (2.0 * PI * t).sin(),
            BridgeCurve::Dogleg => env * (amp1 * (PI * (t - shift)).sin() + amp2 * (3.0 * PI * t + phase).sin()),
        };
        let mut px = a[0] + dx * t + nx * lat;
        let mut py = a[1] + dy * t + ny * lat;
        if t > 0.08 && t < 0.92 {
            px = clamp(px, 0.14 * sx, 0.86 * sx);
            py = clamp(py, 0.14 * sy, 0.86 * sy);
        }
        pts.push([px, py]);
    }
    let tangents = compute_tangents(&pts);
    (pts, tangents)
}

fn compute_tangents(pts: &[[f64; 2]]) -> Vec<[f64; 2]> {
    let n = pts.len();
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        let p0 = pts[i.saturating_sub(1)];
        let p1 = pts[(i + 1).min(n - 1)];
        let dx = p1[0] - p0[0];
        let dy = p1[1] - p0[1];
        let len = crate::math::len2(dx, dy).max(1e-6);
        out.push([dx / len, dy / len]);
    }
    out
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

struct LobeMetrics {
    chord_len: f64,
    cross_span: f64,
    min_s: f64,
}

/// Builds 4–5 randomized anisotropic continental sub-lobes + 1–2 coastal coves around `anchor`.
fn build_lobe_spec(
    rng: &mut Prng,
    anchor: [f64; 2],
    inward: [f64; 2],
    metrics: &LobeMetrics,
    scale: f64,
    edge_anchors: Vec<EdgeSegment>,
) -> LobeSpec {
    let perp = [-inward[1], inward[0]];
    let axial_base = (0.19 * metrics.chord_len).min(0.26 * metrics.min_s) * scale;
    let cross_base = rng.range(0.22, 0.30) * metrics.cross_span * scale;
    let basis = LobeBasis { anchor, inward, perp, cross_base, axial_base };
    let mut sublobes = Vec::with_capacity(5);
    let mut coves = Vec::with_capacity(2);

    let core_ang = rng.range(0.0, PI);
    sublobes.push(AnisoBlob {
        cx: anchor[0], cy: anchor[1],
        rx: cross_base * rng.range(0.88, 1.12), ry: axial_base * rng.range(0.92, 1.16),
        cos_a: core_ang.cos(), sin_a: core_ang.sin(), weight: 1.0,
    });
    for side in [-1.0_f64, 1.0] {
        let lat_off = side * cross_base * rng.range(0.55, 0.95);
        let ax_off = axial_base * rng.range(-0.18, 0.30);
        let ang = rng.range(0.0, PI);
        sublobes.push(AnisoBlob {
            cx: anchor[0] + perp[0] * lat_off + inward[0] * ax_off,
            cy: anchor[1] + perp[1] * lat_off + inward[1] * ax_off,
            rx: cross_base * rng.range(0.58, 0.88),
            ry: axial_base * rng.range(0.62, 0.95),
            cos_a: ang.cos(), sin_a: ang.sin(), weight: rng.range(0.88, 1.04),
        });
    }
    push_lobe_capes_and_coves(rng, &basis, &mut sublobes, &mut coves);
    LobeSpec { sublobes, coves, edge_anchors }
}

struct GulfParams {
    neck_t: f64,
    neck_half_w: f64,
    chord_len: f64,
    min_s: f64,
}

/// Builds the flanking oceanic gulf basin on `side` (`+1.0` or `-1.0`) of the bridge neck.
fn build_gulf_basin(
    rng: &mut Prng,
    spine_pts: &[[f64; 2]],
    spine_tangents: &[[f64; 2]],
    gp: &GulfParams,
    side: f64,
) -> GulfBasin {
    let t_g = clamp(gp.neck_t + rng.range(-0.08, 0.08), 0.28, 0.72);
    let idx = ((t_g * (SPINE_SAMPLES - 1) as f64).round() as usize).min(SPINE_SAMPLES - 1);
    let pt = spine_pts[idx];
    let tang = spine_tangents[idx];
    let norm = [-tang[1] * side, tang[0] * side];
    let offset = gp.neck_half_w + rng.range(0.24, 0.36) * gp.min_s;
    let ang = tang[1].atan2(tang[0]) + rng.range(-0.18, 0.18);
    GulfBasin {
        center: [pt[0] + norm[0] * offset, pt[1] + norm[1] * offset],
        rx: (gp.chord_len * rng.range(0.18, 0.25)).min(0.34 * gp.min_s),
        ry: rng.range(0.22, 0.32) * gp.min_s,
        cos_a: ang.cos(),
        sin_a: ang.sin(),
        strength: rng.range(1.00, 1.30),
    }
}

/// Generates a complete, aspect-ratio-aware `IsthmusLayout` from `rng`.
pub fn build_isthmus_layout(rng: &mut Prng, span_x: f64, span_y: f64) -> IsthmusLayout {
    let min_span = span_x.min(span_y);
    let archetype = pick_archetype(rng);
    let curve = pick_curve(rng, archetype);
    let relief_style = pick_relief(rng);
    let frame = build_macro_frame(rng, archetype, span_x, span_y);
    let (spine_pts, spine_tangents) = sample_spine(rng, curve, &frame, span_x, span_y);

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
        IsthmusArchetype::AsymmetricAnchor => rng.range(0.046, 0.068) * min_span,
        _ => rng.range(0.048, 0.076) * min_span,
    };
    let lobe_a_max_t = clamp(neck_t - rng.range(0.11, 0.17), 0.22, 0.48);
    let lobe_b_min_t = clamp(neck_t + rng.range(0.11, 0.17), 0.52, 0.78);

    let cross_span = (dir_ab[1].abs() * span_x + dir_ab[0].abs() * span_y).min(min_span * 1.35);
    let lm = LobeMetrics { chord_len, cross_span, min_s: min_span };
    let lobe_a = build_lobe_spec(rng, frame.a, dir_ab, &lm, frame.scale_a, frame.edges_a);
    let lobe_b = build_lobe_spec(rng, frame.b, dir_ba, &lm, frame.scale_b, frame.edges_b);
    let gp = GulfParams { neck_t, neck_half_w, chord_len, min_s: min_span };
    let gulf_pos = build_gulf_basin(rng, &spine_pts, &spine_tangents, &gp, 1.0);
    let gulf_neg = build_gulf_basin(rng, &spine_pts, &spine_tangents, &gp, -1.0);

    let warp_off_a = [rng.range(-9.0, 9.0), rng.range(-9.0, 9.0)];
    let warp_off_b = [rng.range(-9.0, 9.0), rng.range(-9.0, 9.0)];
    let side_seed_pos = [rng.range(-9.0, 9.0), rng.range(-9.0, 9.0)];
    let side_seed_neg = [rng.range(-9.0, 9.0), rng.range(-9.0, 9.0)];

    IsthmusLayout {
        archetype, relief_style, span_x, span_y, min_span, spine_pts, neck_t,
        neck_half_w, lobe_a_max_t, lobe_b_min_t, lobe_a, lobe_b, gulf_pos, gulf_neg,
        warp_off_a, warp_off_b, side_seed_pos, side_seed_neg,
    }
}
