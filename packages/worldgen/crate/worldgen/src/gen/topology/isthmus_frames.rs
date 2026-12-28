//! Macro-archetype framing (`DiagonalBridge`, `MeridionalBridge`, `ZonalBridge`,
//! `AsymmetricAnchor`, `SweepingArc`) for the `isthmus` landmass template (#61).

use super::get_blob_power::clamp;
use crate::core::Prng;
use std::f64::consts::PI;

pub const SPINE_SAMPLES: usize = 49;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum IsthmusArchetype {
    DiagonalBridge,
    MeridionalBridge,
    ZonalBridge,
    AsymmetricAnchor,
    SweepingArc,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BridgeCurve {
    SCurve,
    CArc,
    Dogleg,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BridgeReliefStyle {
    CordilleranSpine,
    LowlandSaddle,
    AsymmetricHighland,
}

#[derive(Clone, Copy, Debug)]
pub struct EdgeSegment {
    /// 0 = West (`x=0`), 1 = East (`x=sx`), 2 = South (`y=0`), 3 = North (`y=sy`).
    pub edge: u8,
    pub lo: f64,
    pub hi: f64,
    pub depth: f64,
}

/// Anchors `(a, b)`, edge segments for each lobe, and `(scale_a, scale_b)` per archetype.
pub struct MacroFrame {
    pub a: [f64; 2],
    pub b: [f64; 2],
    pub edges_a: Vec<EdgeSegment>,
    pub edges_b: Vec<EdgeSegment>,
    pub scale_a: f64,
    pub scale_b: f64,
    pub arc_bow_sign: Option<f64>,
}

pub fn pick_archetype(rng: &mut Prng) -> IsthmusArchetype {
    let r = rng.next_unit();
    if r < 0.24 {
        IsthmusArchetype::DiagonalBridge
    } else if r < 0.44 {
        IsthmusArchetype::MeridionalBridge
    } else if r < 0.64 {
        IsthmusArchetype::ZonalBridge
    } else if r < 0.82 {
        IsthmusArchetype::AsymmetricAnchor
    } else {
        IsthmusArchetype::SweepingArc
    }
}

pub fn pick_curve(rng: &mut Prng, archetype: IsthmusArchetype) -> BridgeCurve {
    if archetype == IsthmusArchetype::SweepingArc {
        return BridgeCurve::CArc;
    }
    let r = rng.next_unit();
    if r < 0.42 {
        BridgeCurve::SCurve
    } else if r < 0.74 {
        BridgeCurve::CArc
    } else {
        BridgeCurve::Dogleg
    }
}

pub fn pick_relief(rng: &mut Prng) -> BridgeReliefStyle {
    let r = rng.next_unit();
    if r < 0.42 {
        BridgeReliefStyle::CordilleranSpine
    } else if r < 0.72 {
        BridgeReliefStyle::LowlandSaddle
    } else {
        BridgeReliefStyle::AsymmetricHighland
    }
}

fn diagonal_frame(rng: &mut Prng, sx: f64, sy: f64, scale_a: f64, scale_b: f64) -> MacroFrame {
    let min_s = sx.min(sy);
    let wide = sx > sy * 1.25;
    let tall = sy > sx * 1.25;
    let depth_a = rng.range(0.11, 0.15) * min_s * scale_a;
    let depth_b = rng.range(0.11, 0.15) * min_s * scale_b;

    if wide {
        // Anchored to opposite North-West and South-East stretches of the N/S borders (~35°–50° diagonal)
        let ax = rng.range(0.36, 0.56) * min_s;
        let ay = sy - rng.range(0.10, 0.18) * min_s;
        let bx = sx - rng.range(0.36, 0.56) * min_s;
        let by = rng.range(0.10, 0.18) * min_s;
        let edges_a = vec![EdgeSegment {
            edge: 3, lo: (ax - 0.28 * min_s).max(0.04 * sx), hi: (ax + 0.24 * min_s).min(0.60 * sx), depth: depth_a,
        }];
        let edges_b = vec![EdgeSegment {
            edge: 2, lo: (bx - 0.24 * min_s).max(0.40 * sx), hi: (bx + 0.28 * min_s).min(0.96 * sx), depth: depth_b,
        }];
        return MacroFrame { a: [ax, ay], b: [bx, by], edges_a, edges_b, scale_a, scale_b, arc_bow_sign: None };
    }
    if tall {
        // Exact 90° transpose on tall portrait: anchored to W/E borders (~40°–55° diagonal) with zero edge gap
        let ax = rng.range(0.10, 0.18) * min_s;
        let ay = sy - rng.range(0.36, 0.56) * min_s;
        let bx = sx - rng.range(0.10, 0.18) * min_s;
        let by = rng.range(0.36, 0.56) * min_s;
        let edges_a = vec![EdgeSegment {
            edge: 0, lo: (ay - 0.24 * min_s).max(0.40 * sy), hi: (ay + 0.28 * min_s).min(0.96 * sy), depth: depth_a,
        }];
        let edges_b = vec![EdgeSegment {
            edge: 1, lo: (by - 0.28 * min_s).max(0.04 * sy), hi: (by + 0.24 * min_s).min(0.60 * sy), depth: depth_b,
        }];
        return MacroFrame { a: [ax, ay], b: [bx, by], edges_a, edges_b, scale_a, scale_b, arc_bow_sign: None };
    }
    let ax = rng.range(0.11, 0.22) * min_s;
    let ay = sy - rng.range(0.11, 0.22) * min_s;
    let bx = sx - rng.range(0.11, 0.22) * min_s;
    let by = rng.range(0.11, 0.22) * min_s;
    let edges_a = vec![
        EdgeSegment { edge: 3, lo: 0.0, hi: (ax + 0.20 * min_s).min(0.55 * sx), depth: depth_a },
        EdgeSegment { edge: 0, lo: (ay - 0.20 * min_s).max(0.45 * sy), hi: sy, depth: depth_a },
    ];
    let edges_b = vec![
        EdgeSegment { edge: 2, lo: (bx - 0.20 * min_s).max(0.45 * sx), hi: sx, depth: depth_b },
        EdgeSegment { edge: 1, lo: 0.0, hi: (by + 0.20 * min_s).min(0.55 * sy), depth: depth_b },
    ];
    MacroFrame { a: [ax, ay], b: [bx, by], edges_a, edges_b, scale_a, scale_b, arc_bow_sign: None }
}

fn meridional_frame(rng: &mut Prng, sx: f64, sy: f64, scale_a: f64, scale_b: f64) -> MacroFrame {
    // Keep average anchor centered near 0.50 so neither flanking sea is ever crushed against a side edge,
    // while allowing generous opposite tilt (±22°) and deeper inward reach on tall portrait sheets.
    let min_s = sx.min(sy);
    let tall = sy > sx * 1.2;
    let mid = 0.50 + rng.range(-0.07, 0.07);
    let tilt = rng.range(-0.18, 0.18);
    let ua = clamp(mid + tilt, 0.28, 0.72);
    let ub = clamp(mid - tilt, 0.28, 0.72);
    let inset_a = if tall { rng.range(0.12, 0.21) } else { rng.range(0.08, 0.14) } * min_s;
    let inset_b = if tall { rng.range(0.12, 0.21) } else { rng.range(0.08, 0.14) } * min_s;
    let ay = sy - inset_a;
    let by = inset_b;
    let span_a = rng.range(0.20, 0.28) * sx * scale_a;
    let span_b = rng.range(0.20, 0.28) * sx * scale_b;
    let depth_a = (if tall { rng.range(0.12, 0.17) } else { rng.range(0.10, 0.14) }) * min_s * scale_a;
    let depth_b = (if tall { rng.range(0.12, 0.17) } else { rng.range(0.10, 0.14) }) * min_s * scale_b;
    let edges_a = vec![EdgeSegment {
        edge: 3, lo: (ua * sx - span_a).max(0.05 * sx), hi: (ua * sx + span_a).min(0.95 * sx), depth: depth_a,
    }];
    let edges_b = vec![EdgeSegment {
        edge: 2, lo: (ub * sx - span_b).max(0.05 * sx), hi: (ub * sx + span_b).min(0.95 * sx), depth: depth_b,
    }];
    let bow_away = if mid > 0.52 { Some(-1.0) } else if mid < 0.48 { Some(1.0) } else { None };
    MacroFrame { a: [ua * sx, ay], b: [ub * sx, by], edges_a, edges_b, scale_a, scale_b, arc_bow_sign: bow_away }
}

fn zonal_frame(rng: &mut Prng, sx: f64, sy: f64, scale_a: f64, scale_b: f64) -> MacroFrame {
    let min_s = sx.min(sy);
    let wide = sx > sy * 1.2;
    let mid = 0.50 + rng.range(-0.07, 0.07);
    let tilt = rng.range(-0.18, 0.18);
    let inset_a = if wide { rng.range(0.12, 0.21) } else { rng.range(0.08, 0.14) } * min_s;
    let inset_b = if wide { rng.range(0.12, 0.21) } else { rng.range(0.08, 0.14) } * min_s;
    let ax = inset_a;
    let bx = sx - inset_b;
    let va = clamp(mid + tilt, 0.28, 0.72);
    let vb = clamp(mid - tilt, 0.28, 0.72);
    let span_a = rng.range(0.20, 0.28) * sy * scale_a;
    let span_b = rng.range(0.20, 0.28) * sy * scale_b;
    let depth_a = (if wide { rng.range(0.12, 0.17) } else { rng.range(0.10, 0.14) }) * min_s * scale_a;
    let depth_b = (if wide { rng.range(0.12, 0.17) } else { rng.range(0.10, 0.14) }) * min_s * scale_b;
    let edges_a = vec![EdgeSegment {
        edge: 0, lo: (va * sy - span_a).max(0.05 * sy), hi: (va * sy + span_a).min(0.95 * sy), depth: depth_a,
    }];
    let edges_b = vec![EdgeSegment {
        edge: 1, lo: (vb * sy - span_b).max(0.05 * sy), hi: (vb * sy + span_b).min(0.95 * sy), depth: depth_b,
    }];
    let bow_away = if mid > 0.52 { Some(-1.0) } else if mid < 0.48 { Some(1.0) } else { None };
    MacroFrame { a: [ax, va * sy], b: [bx, vb * sy], edges_a, edges_b, scale_a, scale_b, arc_bow_sign: bow_away }
}

fn sweeping_arc_frame(rng: &mut Prng, sx: f64, sy: f64) -> MacroFrame {
    let min_s = sx.min(sy);
    let scale_a = rng.range(0.90, 1.12);
    let scale_b = rng.range(0.90, 1.12);
    let horiz = if sx > sy * 1.1 {
        rng.next_unit() < 0.70
    } else if sy > sx * 1.1 {
        rng.next_unit() < 0.30
    } else {
        rng.next_unit() < 0.50
    };
    if horiz {
        // West & East lobes slightly north of center, joined by a deep southward-bowing C-arc
        // so both the sheltered northern inner gulf and the open southern ocean are substantial.
        let va = rng.range(0.54, 0.64);
        let vb = rng.range(0.54, 0.64);
        let ax = rng.range(0.12, 0.20) * min_s;
        let bx = sx - rng.range(0.12, 0.20) * min_s;
        let d = (if sx > sy * 1.2 { 0.14 } else { 0.12 }) * min_s;
        let edges_a = vec![EdgeSegment { edge: 0, lo: (va - 0.21).max(0.26) * sy, hi: (va + 0.26).min(0.95) * sy, depth: d }];
        let edges_b = vec![EdgeSegment { edge: 1, lo: (vb - 0.21).max(0.26) * sy, hi: (vb + 0.26).min(0.95) * sy, depth: d }];
        MacroFrame { a: [ax, va * sy], b: [bx, vb * sy], edges_a, edges_b, scale_a, scale_b, arc_bow_sign: Some(-1.0) }
    } else {
        // North & South lobes slightly west of center, joined by an eastward-bowing C-arc (+1.0 along nx = -dy/chord > 0).
        let ua = rng.range(0.36, 0.46);
        let ub = rng.range(0.36, 0.46);
        let ay = sy - rng.range(0.12, 0.20) * min_s;
        let by = rng.range(0.12, 0.20) * min_s;
        let d = (if sy > sx * 1.2 { 0.14 } else { 0.12 }) * min_s;
        let edges_a = vec![EdgeSegment { edge: 3, lo: (ua - 0.26).max(0.05) * sx, hi: (ua + 0.21).min(0.74) * sx, depth: d }];
        let edges_b = vec![EdgeSegment { edge: 2, lo: (ub - 0.26).max(0.05) * sx, hi: (ub + 0.21).min(0.74) * sx, depth: d }];
        MacroFrame { a: [ua * sx, ay], b: [ub * sx, by], edges_a, edges_b, scale_a, scale_b, arc_bow_sign: Some(1.0) }
    }
}

pub fn build_macro_frame(rng: &mut Prng, archetype: IsthmusArchetype, sx: f64, sy: f64) -> MacroFrame {
    let ratio = rng.range(0.80, 1.22);
    let (sa, sb) = (ratio.sqrt(), (1.0 / ratio).sqrt());
    match archetype {
        IsthmusArchetype::DiagonalBridge => diagonal_frame(rng, sx, sy, sa, sb),
        IsthmusArchetype::MeridionalBridge => meridional_frame(rng, sx, sy, sa, sb),
        IsthmusArchetype::ZonalBridge => zonal_frame(rng, sx, sy, sa, sb),
        IsthmusArchetype::SweepingArc => sweeping_arc_frame(rng, sx, sy),
        IsthmusArchetype::AsymmetricAnchor => {
            let big = rng.range(1.12, 1.26);
            let small = rng.range(0.76, 0.88);
            let roll = rng.next_unit();
            if roll < 0.38 {
                diagonal_frame(rng, sx, sy, big, small)
            } else if roll < 0.69 {
                zonal_frame(rng, sx, sy, big, small)
            } else {
                meridional_frame(rng, sx, sy, big, small)
            }
        }
    }
}

/// Samples the smooth curved bridge centerline from `a` to `b`, its unit tangents, and total arc length.
pub fn sample_spine(
    rng: &mut Prng,
    curve: BridgeCurve,
    frame: &MacroFrame,
    sx: f64,
    sy: f64,
) -> (Vec<[f64; 2]>, Vec<[f64; 2]>, f64) {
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
    let (tangents, spine_len) = compute_tangents(&pts);
    (pts, tangents, spine_len)
}

fn compute_tangents(pts: &[[f64; 2]]) -> (Vec<[f64; 2]>, f64) {
    let n = pts.len();
    let mut out = Vec::with_capacity(n);
    let mut total_len = 0.0;
    for i in 0..n {
        if i > 0 {
            total_len += crate::math::len2(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
        }
        let p0 = pts[i.saturating_sub(1)];
        let p1 = pts[(i + 1).min(n - 1)];
        let dx = p1[0] - p0[0];
        let dy = p1[1] - p0[1];
        let len = crate::math::len2(dx, dy).max(1e-6);
        out.push([dx / len, dy / len]);
    }
    (out, total_len.max(1e-6))
}

pub fn sample_spine_at(pts: &[[f64; 2]], tangs: &[[f64; 2]], t: f64) -> ([f64; 2], [f64; 2]) {
    let idx = ((clamp(t, 0.0, 1.0) * (SPINE_SAMPLES - 1) as f64).round() as usize).min(SPINE_SAMPLES - 1);
    (pts[idx], tangs[idx])
}
