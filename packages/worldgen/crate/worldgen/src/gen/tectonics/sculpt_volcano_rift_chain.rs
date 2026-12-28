//! Volcanic island archetypes 4-5: mid-ocean rift-zone islands and hotspot island chains (#62).

use super::build_warp_grid::{clamp, smoothstep};
use super::find_nearest_cell::TectonicTopologyFindNearestCell;
use super::sculpt_volcano::{smooth_max, warped_xy, VolcanoAnchor};
use super::sculpt_volcano_primitives::{eval_cone, eval_shield_massif, ConeParams, ShieldParams};
use super::volcano_plates::VolcanoRegime;
use crate::core::{VolcanoActivity, VolcanoKind, VolcanoTectonicSetting};
use std::f64::consts::TAU;

/// Evaluates the basalt plateau and central neo-volcanic rift trough of a spreading-ridge island.
fn eval_rift_plateau(
    wx: f64,
    wy: f64,
    reg: VolcanoRegime,
    scale: f64,
    rx_lim: f64,
    ry_lim: f64,
    phase: f64,
) -> f64 {
    let dx = wx - reg.center_x;
    let dy = wy - reg.center_y;
    let (ca, sa) = (reg.axis_angle.cos(), reg.axis_angle.sin());
    let along = dx * ca + dy * sa;
    let across = -dx * sa + dy * ca;
    let theta = f64::atan2(across, along);
    let fjord = 1.0
        + 0.14 * f64::cos(3.0 * theta + phase)
        + 0.09 * f64::cos(5.0 * theta - phase * 1.1)
        + 0.06 * f64::cos(7.0 * theta + phase * 0.5);
    let r_ell = crate::math::len2(along / rx_lim, across / ry_lim) / fjord;
    if r_ell >= 1.38 {
        return 0.0;
    }
    let base = if r_ell < 1.0 {
        18.0 + 38.0 * f64::powf(1.0 - r_ell.powf(1.45), 1.15)
    } else {
        18.0 * f64::powf(1.0 - (r_ell - 1.0) / 0.38, 1.55)
    };
    let rift_bend = 0.045 * scale * f64::sin(along / (0.16 * scale) + phase);
    let d_rift = (across - rift_bend).abs();
    let graben = f64::exp(-(d_rift * d_rift) / (0.045 * scale).powi(2));
    let shoulder = f64::exp(-((d_rift - 0.105 * scale) / (0.055 * scale)).powi(2));
    let inland_mask = 1.0 - smoothstep(0.75, 1.05, r_ell);
    base + (12.0 * shoulder - 9.5 * graben) * inland_mask
}

/// Archetype 4: Mid-ocean spreading-ridge volcanic island bisected by an active fissure rift.
pub(super) fn sculpt_rift_zone_island(
    ctx: &mut TectonicTopologyFindNearestCell<'_, '_>,
    reg: VolcanoRegime,
    scale: f64,
) -> Vec<VolcanoAnchor> {
    let rx_lim = ctx.rng.range(0.32, 0.38) * scale;
    let ry_lim = ctx.rng.range(0.28, 0.34) * scale;
    let phase = ctx.rng.range(0.0, TAU);
    let (ca, sa) = (reg.axis_angle.cos(), reg.axis_angle.sin());
    let (nx, ny) = (-sa, ca);
    let mut cones: Vec<ConeParams> = Vec::new();
    let mut anchors: Vec<VolcanoAnchor> = Vec::new();

    let rift_specs = [
        (-0.12, 0.01, VolcanoKind::RiftFissure, VolcanoActivity::Active, 0.96),
        (0.11, -0.02, VolcanoKind::RiftFissure, VolcanoActivity::Active, 0.92),
        (0.01, 0.095, VolcanoKind::Stratovolcano, VolcanoActivity::Active, 1.00),
        (-0.04, -0.105, VolcanoKind::Caldera, VolcanoActivity::Dormant, 0.88),
        (0.15, 0.105, VolcanoKind::Shield, VolcanoActivity::Dormant, 0.78),
    ];
    for (al, ac, kind, activity, prio) in rift_specs {
        let px = reg.center_x + ca * (al * scale) + nx * (ac * scale);
        let py = reg.center_y + sa * (al * scale) + ny * (ac * scale);
        let peak_h = match kind {
            VolcanoKind::Stratovolcano => ctx.rng.range(76.0, 85.0),
            VolcanoKind::Caldera => ctx.rng.range(68.0, 78.0),
            VolcanoKind::Shield => ctx.rng.range(60.0, 70.0),
            VolcanoKind::RiftFissure => ctx.rng.range(56.0, 66.0),
        };
        let base_r = if kind == VolcanoKind::Stratovolcano {
            ctx.rng.range(0.15, 0.19) * scale
        } else {
            ctx.rng.range(0.12, 0.16) * scale
        };
        cones.push(ConeParams {
            cx: px, cy: py, base_r, peak_h, aspect: 0.86,
            rot: reg.axis_angle, barranco_n: 8.0, phase: ctx.rng.range(0.0, TAU), crater_depth: 2.5,
        });
        let setting = if kind == VolcanoKind::Shield { VolcanoTectonicSetting::Hotspot } else { VolcanoTectonicSetting::Rift };
        anchors.push(VolcanoAnchor { x: px, y: py, search_radius: 0.088 * scale, kind, setting, activity, priority: prio });
    }

    // Offshore ridge-axis volcanic islet (Surtsey / Vestmannaeyjar).
    let side = if ctx.rng.next_unit() < 0.5 { 1.0 } else { -1.0 };
    let iso_x = clamp(reg.center_x + ca * side * (rx_lim + 0.095 * scale), 0.15 * ctx.span_x, 0.85 * ctx.span_x);
    let iso_y = clamp(reg.center_y + sa * side * (rx_lim + 0.095 * scale), 0.15 * ctx.span_y, 0.85 * ctx.span_y);
    cones.push(ConeParams {
        cx: iso_x, cy: iso_y, base_r: 0.085 * scale, peak_h: ctx.rng.range(52.0, 62.0), aspect: 0.88,
        rot: reg.axis_angle, barranco_n: 7.0, phase: ctx.rng.range(0.0, TAU), crater_depth: 2.5,
    });
    anchors.push(VolcanoAnchor {
        x: iso_x, y: iso_y, search_radius: 0.09 * scale, kind: VolcanoKind::Stratovolcano,
        setting: VolcanoTectonicSetting::Rift, activity: VolcanoActivity::Active, priority: 0.72,
    });

    for c in 0..ctx.n {
        let (wx, wy) = warped_xy(ctx, c, 0.036 * scale);
        let mut h = smooth_max(ctx.args.gen.h[c] as f64, eval_rift_plateau(wx, wy, reg, scale, rx_lim, ry_lim, phase), 4.5);
        for cone in &cones {
            h = smooth_max(h, eval_cone(wx, wy, cone), 5.5);
        }
        ctx.args.gen.h[c] = clamp(h, 2.0, 90.0) as f32;
    }
    anchors
}

fn push_hotspot_head_island(
    ctx: &mut TectonicTopologyFindNearestCell<'_, '_>,
    [ix, iy]: [f64; 2],
    reg: VolcanoRegime,
    scale: f64,
    shields: &mut Vec<ShieldParams>,
    cones: &mut Vec<ConeParams>,
    anchors: &mut Vec<VolcanoAnchor>,
) {
    let (sx, sy) = (ctx.span_x, ctx.span_y);
    let head_r = ctx.rng.range(0.185, 0.215) * scale;
    let a0 = reg.axis_angle + ctx.rng.range(-0.5, 0.5);
    shields.push(ShieldParams {
        cx: ix, cy: iy, base_r: head_r, peak_h: ctx.rng.range(76.0, 84.0),
        rift_angles: [a0, a0 + 2.1, a0 + 4.2], rift_count: 2,
        rift_len: head_r * 1.24, rift_width: 0.054 * scale, phase: ctx.rng.range(0.0, TAU),
    });
    anchors.push(VolcanoAnchor {
        x: ix, y: iy, search_radius: 0.09 * scale, kind: VolcanoKind::Shield,
        setting: VolcanoTectonicSetting::Hotspot, activity: VolcanoActivity::Active, priority: 1.0,
    });
    let sub_ang = a0 + ctx.rng.range(1.2, 2.6);
    let sub_x = clamp(ix + sub_ang.cos() * 0.115 * scale, 0.15 * sx, 0.85 * sx);
    let sub_y = clamp(iy + sub_ang.sin() * 0.115 * scale, 0.15 * sy, 0.85 * sy);
    cones.push(ConeParams {
        cx: sub_x, cy: sub_y, base_r: 0.11 * scale, peak_h: ctx.rng.range(58.0, 68.0), aspect: 0.88,
        rot: sub_ang, barranco_n: 8.0, phase: ctx.rng.range(0.0, TAU), crater_depth: 3.0,
    });
    anchors.push(VolcanoAnchor {
        x: sub_x, y: sub_y, search_radius: 0.08 * scale, kind: VolcanoKind::Caldera,
        setting: VolcanoTectonicSetting::Hotspot, activity: VolcanoActivity::Active, priority: 0.90,
    });
}

/// Archetype 5: Sweeping hotspot chain of 4-5 volcanic islands progressing from active head to older islets.
pub(super) fn sculpt_hotspot_chain(
    ctx: &mut TectonicTopologyFindNearestCell<'_, '_>,
    reg: VolcanoRegime,
    scale: f64,
) -> Vec<VolcanoAnchor> {
    let island_count = if ctx.rng.next_unit() < 0.55 { 5 } else { 4 };
    let (sx, sy) = (ctx.span_x, ctx.span_y);
    // Sweep broadly along the sheet's longer axis (varied +/-50 deg + direction flip) so 4-5
    // volcanic islands always have open ocean channels in landscape, square, and portrait alike.
    let long_base = if sx >= sy { 0.0 } else { std::f64::consts::FRAC_PI_2 };
    let dir_flip = if ctx.rng.next_unit() < 0.5 { 0.0 } else { std::f64::consts::PI };
    let chain_ang = long_base + dir_flip + ctx.rng.range(-0.88, 0.88);
    let half_dx = chain_ang.cos() * 0.34 * sx;
    let half_dy = chain_ang.sin() * 0.34 * sy;
    let chord_len = crate::math::len2(half_dx * 2.0, half_dy * 2.0).max(0.60);
    let (ux, uy) = (half_dx * 2.0 / chord_len, half_dy * 2.0 / chord_len);
    let (nx, ny) = (-uy, ux);
    let bow = ctx.rng.range(-0.14, 0.14) * scale;

    let mut cones: Vec<ConeParams> = Vec::new();
    let mut shields: Vec<ShieldParams> = Vec::new();
    let mut anchors: Vec<VolcanoAnchor> = Vec::new();

    for i in 0..island_count {
        let age = i as f64 / (island_count - 1) as f64;
        // Slightly wider channel right after the massive plume-head island so islands stay distinct.
        let t = -0.50 + age.powf(0.84);
        let lateral = (1.0 - 4.0 * t * t) * bow + ctx.rng.range(-0.025, 0.025) * scale;
        let pad = if i == 0 { 0.23 } else { 0.16 };
        let ix = clamp(reg.center_x + ux * t * chord_len + nx * lateral, pad * sx, (1.0 - pad) * sx);
        let iy = clamp(reg.center_y + uy * t * chord_len + ny * lateral, pad * sy, (1.0 - pad) * sy);

        if i == 0 {
            push_hotspot_head_island(ctx, [ix, iy], reg, scale, &mut shields, &mut cones, &mut anchors);
        } else {
            let base_r = (0.148 - age * 0.062) * scale * ctx.rng.range(0.92, 1.08);
            let peak_h = (72.0 - age * 20.0) * ctx.rng.range(0.94, 1.06);
            cones.push(ConeParams {
                cx: ix, cy: iy, base_r, peak_h, aspect: ctx.rng.range(0.76, 0.98),
                rot: reg.axis_angle + ctx.rng.range(-0.7, 0.7), barranco_n: ctx.rng.int(7.0, 11.0),
                phase: ctx.rng.range(0.0, TAU), crater_depth: 2.8,
            });
            let kind = match i {
                1 => if ctx.rng.next_unit() < 0.55 { VolcanoKind::Stratovolcano } else { VolcanoKind::Caldera },
                2 => if ctx.rng.next_unit() < 0.55 { VolcanoKind::Caldera } else { VolcanoKind::Shield },
                _ => VolcanoKind::Stratovolcano,
            };
            let act = if i == 1 && ctx.rng.next_unit() < 0.55 { VolcanoActivity::Active } else { VolcanoActivity::Dormant };
            anchors.push(VolcanoAnchor {
                x: ix, y: iy, search_radius: base_r * 0.95, kind, setting: VolcanoTectonicSetting::Hotspot,
                activity: act, priority: 0.86 - age * 0.28,
            });
        }
    }

    for c in 0..ctx.n {
        let (wx, wy) = warped_xy(ctx, c, 0.032 * scale);
        let mut h = ctx.args.gen.h[c] as f64;
        for sh in &shields {
            h = smooth_max(h, eval_shield_massif(wx, wy, sh), 4.5);
        }
        for cone in &cones {
            h = smooth_max(h, eval_cone(wx, wy, cone), 4.5);
        }
        ctx.args.gen.h[c] = clamp(h, 2.0, 90.0) as f32;
    }
    anchors
}
