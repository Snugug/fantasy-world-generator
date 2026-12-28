//! Analytical volcanic landform primitives shared by all volcanic island archetypes (#62).

use super::build_warp_grid::{clamp, smoothstep};
use super::find_nearest_cell::TectonicTopologyFindNearestCell;
use super::sculpt_volcano::{smooth_max, wrap_angle, VolcanoAnchor};
use crate::core::{VolcanoActivity, VolcanoKind, VolcanoTectonicSetting};
use std::f64::consts::{PI, TAU};

/// Parameters for a steep concave stratovolcano cone with radial barrancos and a summit crater.
pub(super) struct ConeParams {
    pub cx: f64,
    pub cy: f64,
    pub base_r: f64,
    pub peak_h: f64,
    pub aspect: f64,
    pub rot: f64,
    pub barranco_n: f64,
    pub phase: f64,
    pub crater_depth: f64,
}

/// Parameters for a broad basaltic shield massif with 2-3 radiating volcanic rift peninsulas.
pub(super) struct ShieldParams {
    pub cx: f64,
    pub cy: f64,
    pub base_r: f64,
    pub peak_h: f64,
    pub rift_angles: [f64; 3],
    pub rift_count: usize,
    pub rift_len: f64,
    pub rift_width: f64,
    pub phase: f64,
}

/// Parameters for a collapsed caldera ring (flooded marine lagoon, crater lake, or highland basin).
pub(super) struct CalderaParams {
    pub cx: f64,
    pub cy: f64,
    pub r_rim: f64,
    pub r_outer: f64,
    pub rim_h: f64,
    pub floor_h: f64,
    pub aspect: f64,
    pub rot: f64,
    pub phase: f64,
    pub breaches: [(f64, f64); 2],
    pub breach_count: usize,
}

/// Evaluates a steep stratovolcano cone with radial barrancos and a subtle summit crater dimple.
pub(super) fn eval_cone(wx: f64, wy: f64, p: &ConeParams) -> f64 {
    let dx = wx - p.cx;
    let dy = wy - p.cy;
    let (cr, sr) = (p.rot.cos(), p.rot.sin());
    let rx = dx * cr + dy * sr;
    let ry = (-dx * sr + dy * cr) / p.aspect;
    let r = crate::math::len2(rx, ry);
    let theta = f64::atan2(ry, rx);
    let lobe = 1.0
        + 0.11 * f64::cos(2.0 * theta + p.phase)
        + 0.08 * f64::cos(3.0 * theta - p.phase * 0.7)
        + 0.05 * f64::cos(5.0 * theta + p.phase * 1.3);
    let r_eff = r / lobe;
    let r_apron = p.base_r * 1.45;
    if r_eff >= r_apron {
        return 0.0;
    }
    let u = r_eff / p.base_r;
    let mut h = if u < 1.0 {
        let flank = 17.0 + (p.peak_h - 17.0) * f64::powf(1.0 - u, 1.48);
        let gully = (p.peak_h - 20.0) * 0.085 * f64::sin(PI * u) * (1.0 - u)
            * f64::sin(p.barranco_n * theta + p.phase + 0.65 * u);
        flank + gully
    } else {
        let s = (r_eff - p.base_r) / (r_apron - p.base_r);
        17.0 * f64::powf(1.0 - s, 1.65)
    };
    if p.crater_depth > 0.0 && u < 0.16 {
        h -= p.crater_depth * (1.0 - smoothstep(0.04, 0.16, u));
    }
    h
}

/// Evaluates a broad basaltic shield volcano with 2-3 radiating rift-zone peninsulas.
pub(super) fn eval_shield_massif(wx: f64, wy: f64, p: &ShieldParams) -> f64 {
    let dx = wx - p.cx;
    let dy = wy - p.cy;
    let r = crate::math::len2(dx, dy);
    let theta = f64::atan2(dy, dx);
    let wobble = 1.0
        + 0.11 * f64::cos(2.0 * theta + p.phase)
        + 0.09 * f64::cos(3.0 * theta - p.phase)
        + 0.06 * f64::cos(5.0 * theta + p.phase * 1.4)
        + 0.04 * f64::cos(7.0 * theta - p.phase * 0.6);
    let r_eff = r / wobble;
    let r_apron = p.base_r * 1.42;
    let mut h = if r_eff < p.base_r {
        let u = r_eff / p.base_r;
        17.5 + (p.peak_h - 17.5) * f64::powf(1.0 - u.powf(1.28), 1.32)
    } else if r_eff < r_apron {
        let s = (r_eff - p.base_r) / (r_apron - p.base_r);
        17.5 * f64::powf(1.0 - s, 1.55)
    } else {
        0.0
    };

    for i in 0..p.rift_count {
        let ang = p.rift_angles[i];
        let (ca, sa) = (ang.cos(), ang.sin());
        let along = dx * ca + dy * sa;
        let across = (-dx * sa + dy * ca).abs();
        if along > 0.0 && along < p.rift_len && across < p.rift_width * 2.8 {
            let t_a = along / p.rift_len;
            let env_a = smoothstep(0.0, 0.14, t_a) * f64::powf(1.0 - t_a, 1.15);
            let w_here = p.rift_width * (1.0 - 0.35 * t_a);
            let ridge_h = (22.0 + (p.peak_h - 22.0) * 0.54) * env_a * f64::exp(-(across * across) / (w_here * w_here));
            h = smooth_max(h, ridge_h, 5.5);
        }
    }
    h
}

/// Evaluates a collapsed caldera ring with steep inner cliffs, scalloped rim peaks, and sea breaches.
pub(super) fn eval_caldera_ring(wx: f64, wy: f64, p: &CalderaParams) -> f64 {
    let dx = wx - p.cx;
    let dy = wy - p.cy;
    let (cr, sr) = (p.rot.cos(), p.rot.sin());
    let rx = dx * cr + dy * sr;
    let ry = (-dx * sr + dy * cr) / p.aspect;
    let raw_r = crate::math::len2(rx, ry);
    let theta = f64::atan2(ry, rx);
    let scallop = 1.0
        + 0.095 * f64::cos(2.0 * theta + p.phase)
        + 0.080 * f64::cos(3.0 * theta - p.phase * 0.8)
        + 0.055 * f64::cos(5.0 * theta + p.phase * 1.4)
        + 0.035 * f64::cos(7.0 * theta - p.phase * 0.7);
    let r = raw_r / scallop;
    let r_apron = p.r_outer * 1.38;
    if r >= r_apron {
        return 0.0;
    }

    let rim_mod = 1.0
        + 0.13 * f64::cos(2.0 * theta + p.phase * 0.6)
        + 0.09 * f64::cos(3.0 * theta + p.phase * 1.5);
    let rim_here = p.rim_h * rim_mod;
    let mut h = if r <= p.r_rim {
        let t = r / p.r_rim;
        p.floor_h + (rim_here - p.floor_h) * smoothstep(0.64, 0.98, t)
    } else if r <= p.r_outer {
        let u = (r - p.r_rim) / (p.r_outer - p.r_rim);
        let apron = 17.0 + (rim_here - 17.0) * f64::powf(1.0 - u, 1.42);
        let gully = (rim_here - 20.0) * 0.08 * f64::sin(PI * u) * (1.0 - u)
            * f64::sin(9.0 * theta + p.phase + 0.5 * u);
        apron + gully
    } else {
        let s = (r - p.r_outer) / (r_apron - p.r_outer);
        17.0 * f64::powf(1.0 - s, 1.65)
    };

    for i in 0..p.breach_count {
        let (b_ang, b_half) = p.breaches[i];
        let da = wrap_angle(theta, b_ang);
        let radial_env = smoothstep(p.r_rim * 0.55, p.r_rim * 0.92, r) * (1.0 - smoothstep(p.r_outer * 0.9, r_apron, r));
        let cut = f64::exp(-(da * da) / (b_half * b_half)) * radial_env;
        if cut > 0.01 {
            let channel_h = 8.0 + 3.0 * (1.0 - cut);
            h = h * (1.0 - cut) + f64::min(h, channel_h) * cut;
        }
    }
    h
}

/// Adds 1-3 smaller parasitic volcanic satellite islets around `[cx, cy]`.
pub(super) fn push_satellite_islets(
    ctx: &mut TectonicTopologyFindNearestCell<'_, '_>,
    [cx, cy]: [f64; 2],
    scale: f64,
    count: usize,
    setting: VolcanoTectonicSetting,
    cones: &mut Vec<ConeParams>,
    anchors: &mut Vec<VolcanoAnchor>,
) {
    let base_ang = ctx.rng.range(0.0, TAU);
    let (sx, sy) = (ctx.span_x, ctx.span_y);
    for i in 0..count {
        let ang = base_ang + (i as f64) * (TAU / count as f64) + ctx.rng.range(-0.55, 0.55);
        let dist = ctx.rng.range(0.34, 0.46) * scale;
        let ix = clamp(cx + ang.cos() * dist, 0.16 * sx, 0.84 * sx);
        let iy = clamp(cy + ang.sin() * dist, 0.16 * sy, 0.84 * sy);
        let base_r = ctx.rng.range(0.072, 0.105) * scale;
        let peak_h = ctx.rng.range(48.0, 62.0);
        cones.push(ConeParams {
            cx: ix, cy: iy, base_r, peak_h, aspect: ctx.rng.range(0.80, 1.0), rot: ctx.rng.range(0.0, PI),
            barranco_n: ctx.rng.int(6.0, 9.0), phase: ctx.rng.range(0.0, TAU), crater_depth: 2.5,
        });
        let active = if i == 0 && ctx.rng.next_unit() < 0.45 { VolcanoActivity::Active } else { VolcanoActivity::Dormant };
        let kind = if ctx.rng.next_unit() < 0.72 { VolcanoKind::Stratovolcano } else { VolcanoKind::Shield };
        anchors.push(VolcanoAnchor {
            x: ix, y: iy, search_radius: base_r * 0.95, kind, setting, activity: active, priority: 0.62 - i as f64 * 0.08,
        });
    }
}
