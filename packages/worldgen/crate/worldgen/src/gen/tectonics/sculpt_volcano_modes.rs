//! Volcanic island archetypes 1-3: collapsed calderas, shield-rift massifs, and twin stratovolcanoes (#62).

use super::build_warp_grid::clamp;
use super::find_nearest_cell::TectonicTopologyFindNearestCell;
use super::sculpt_volcano::{smooth_max, warped_xy, VolcanoAnchor};
use super::sculpt_volcano_primitives::{
    eval_caldera_ring, eval_cone, eval_shield_massif, push_satellite_islets, CalderaParams, ConeParams, ShieldParams,
};
use super::volcano_plates::VolcanoRegime;
use crate::core::{VolcanoActivity, VolcanoKind, VolcanoTectonicSetting};
use std::f64::consts::{PI, TAU};

fn build_caldera_params(
    ctx: &mut TectonicTopologyFindNearestCell<'_, '_>,
    reg: VolcanoRegime,
    scale: f64,
    flooded: bool,
) -> (CalderaParams, f64) {
    let rot = reg.axis_angle;
    let aspect = ctx.rng.range(0.80, 0.98);
    let phase = ctx.rng.range(0.0, TAU);
    let (r_rim, r_outer, rim_h, floor_h, breach_count) = if flooded {
        let bc = if ctx.rng.next_unit() < 0.55 { 2 } else { 1 };
        (ctx.rng.range(0.18, 0.23) * scale, ctx.rng.range(0.38, 0.45) * scale, ctx.rng.range(72.0, 82.0), ctx.rng.range(6.5, 10.0), bc)
    } else {
        let crater_lake = ctx.rng.next_unit() < 0.55;
        let fl = if crater_lake { ctx.rng.range(13.0, 16.5) } else { ctx.rng.range(30.0, 38.0) };
        (ctx.rng.range(0.11, 0.15) * scale, ctx.rng.range(0.37, 0.44) * scale, ctx.rng.range(74.0, 83.0), fl, 0)
    };
    let b0 = ctx.rng.range(0.0, TAU);
    let b1 = b0 + ctx.rng.range(1.9, 3.8);
    let cal = CalderaParams {
        cx: reg.center_x, cy: reg.center_y, r_rim, r_outer, rim_h, floor_h, aspect, rot, phase,
        breaches: [(b0, ctx.rng.range(0.30, 0.46)), (b1, ctx.rng.range(0.24, 0.38))],
        breach_count,
    };
    (cal, b0)
}

fn add_caldera_rim_anchors(
    ctx: &mut TectonicTopologyFindNearestCell<'_, '_>,
    cal: &CalderaParams,
    b0: f64,
    scale: f64,
    anchors: &mut Vec<VolcanoAnchor>,
) {
    let (cr, sr) = (cal.rot.cos(), cal.rot.sin());
    for (idx, ang) in [b0 + PI, b0 + PI * 0.55, b0 - PI * 0.55].into_iter().enumerate() {
        let lx = ang.cos() * cal.r_rim * 1.04;
        let ly = ang.sin() * cal.r_rim * 1.04 * cal.aspect;
        let px = cal.cx + lx * cr - ly * sr;
        let py = cal.cy + lx * sr + ly * cr;
        let kind = if idx == 0 { VolcanoKind::Caldera } else { VolcanoKind::Stratovolcano };
        let act = if idx == 0 || (idx == 1 && ctx.rng.next_unit() < 0.45) {
            VolcanoActivity::Active
        } else {
            VolcanoActivity::Dormant
        };
        anchors.push(VolcanoAnchor {
            x: px, y: py, search_radius: 0.11 * scale, kind, setting: VolcanoTectonicSetting::IslandArc,
            activity: act, priority: 0.92 - idx as f64 * 0.08,
        });
    }
}

/// Archetype 1: Collapsed caldera ring (flooded marine lagoon OR highland summit caldera).
pub(super) fn sculpt_caldera_complex(
    ctx: &mut TectonicTopologyFindNearestCell<'_, '_>,
    reg: VolcanoRegime,
    scale: f64,
) -> Vec<VolcanoAnchor> {
    let flooded = ctx.rng.next_unit() < 0.56;
    let (cal, b0) = build_caldera_params(ctx, reg, scale, flooded);
    let mut cones: Vec<ConeParams> = Vec::new();
    let mut anchors: Vec<VolcanoAnchor> = Vec::new();

    if flooded || cal.floor_h >= 24.0 {
        let res_ang = ctx.rng.range(0.0, TAU);
        let res_off = cal.r_rim * ctx.rng.range(0.0, 0.24);
        let rx = reg.center_x + res_ang.cos() * res_off;
        let ry = reg.center_y + res_ang.sin() * res_off;
        let res_r = if flooded { ctx.rng.range(0.072, 0.092) * scale } else { cal.r_rim * 0.55 };
        cones.push(ConeParams {
            cx: rx, cy: ry, base_r: res_r, peak_h: ctx.rng.range(65.0, 75.0), aspect: 0.90,
            rot: ctx.rng.range(0.0, PI), barranco_n: 7.0, phase: ctx.rng.range(0.0, TAU), crater_depth: 3.0,
        });
        let kind = if flooded { VolcanoKind::Stratovolcano } else { VolcanoKind::Caldera };
        anchors.push(VolcanoAnchor {
            x: rx, y: ry, search_radius: res_r * 1.15, kind, setting: VolcanoTectonicSetting::IslandArc,
            activity: VolcanoActivity::Active, priority: 1.0,
        });
    }

    add_caldera_rim_anchors(ctx, &cal, b0, scale, &mut anchors);
    let sat_count = ctx.rng.int(1.0, 2.0) as usize;
    push_satellite_islets(ctx, [reg.center_x, reg.center_y], scale, sat_count, VolcanoTectonicSetting::IslandArc, &mut cones, &mut anchors);

    for c in 0..ctx.n {
        let (wx, wy) = warped_xy(ctx, c, 0.032 * scale);
        let mut h = smooth_max(ctx.args.gen.h[c] as f64, eval_caldera_ring(wx, wy, &cal), 3.5);
        for cone in &cones {
            h = smooth_max(h, eval_cone(wx, wy, cone), 4.0);
        }
        ctx.args.gen.h[c] = clamp(h, 2.0, 90.0) as f32;
    }
    anchors
}

/// Archetype 2: Broad coalesced shield massif with 2-3 radiating rift-zone peninsulas.
pub(super) fn sculpt_shield_rift_massif(
    ctx: &mut TectonicTopologyFindNearestCell<'_, '_>,
    reg: VolcanoRegime,
    scale: f64,
) -> Vec<VolcanoAnchor> {
    let rift_count = if ctx.rng.next_unit() < 0.58 { 3 } else { 2 };
    let a0 = reg.axis_angle;
    let rift_angles = if rift_count == 3 {
        [a0, a0 + ctx.rng.range(1.85, 2.35), a0 + ctx.rng.range(3.95, 4.45)]
    } else {
        [a0, a0 + ctx.rng.range(2.35, 3.25), 0.0]
    };
    let main_shield = ShieldParams {
        cx: reg.center_x, cy: reg.center_y, base_r: ctx.rng.range(0.30, 0.36) * scale,
        peak_h: ctx.rng.range(74.0, 82.0), rift_angles, rift_count,
        rift_len: ctx.rng.range(0.39, 0.48) * scale, rift_width: ctx.rng.range(0.072, 0.094) * scale,
        phase: ctx.rng.range(0.0, TAU),
    };
    let mut anchors = vec![VolcanoAnchor {
        x: reg.center_x, y: reg.center_y, search_radius: 0.095 * scale, kind: VolcanoKind::Shield,
        setting: VolcanoTectonicSetting::Hotspot, activity: VolcanoActivity::Active, priority: 1.0,
    }];
    let mut cones: Vec<ConeParams> = Vec::new();

    // Coalesced sister volcanic edifice (Mauna Kea / Piton des Neiges / Teide style).
    let sis_ang = a0 + ctx.rng.range(0.85, 2.15);
    let sis_dist = ctx.rng.range(0.15, 0.21) * scale;
    let (sx_p, sy_p) = (reg.center_x + sis_ang.cos() * sis_dist, reg.center_y + sis_ang.sin() * sis_dist);
    cones.push(ConeParams {
        cx: sx_p, cy: sy_p, base_r: ctx.rng.range(0.20, 0.26) * scale, peak_h: ctx.rng.range(66.0, 77.0),
        aspect: ctx.rng.range(0.82, 1.0), rot: ctx.rng.range(0.0, PI), barranco_n: ctx.rng.int(8.0, 12.0),
        phase: ctx.rng.range(0.0, TAU), crater_depth: 3.5,
    });
    anchors.push(VolcanoAnchor {
        x: sx_p, y: sy_p, search_radius: 0.095 * scale,
        kind: if ctx.rng.next_unit() < 0.52 { VolcanoKind::Caldera } else { VolcanoKind::Stratovolcano },
        setting: VolcanoTectonicSetting::Hotspot,
        activity: if ctx.rng.next_unit() < 0.45 { VolcanoActivity::Active } else { VolcanoActivity::Dormant },
        priority: 0.90,
    });

    for (i, &ang) in rift_angles.iter().take(rift_count.min(2)).enumerate() {
        let d = main_shield.rift_len * ctx.rng.range(0.46, 0.62);
        anchors.push(VolcanoAnchor {
            x: reg.center_x + ang.cos() * d, y: reg.center_y + ang.sin() * d, search_radius: 0.095 * scale,
            kind: if i == 0 { VolcanoKind::RiftFissure } else { VolcanoKind::Shield },
            setting: VolcanoTectonicSetting::Hotspot,
            activity: if i == 0 { VolcanoActivity::Active } else { VolcanoActivity::Dormant },
            priority: 0.80 - i as f64 * 0.10,
        });
    }
    let sat_count = ctx.rng.int(1.0, 2.0) as usize;
    push_satellite_islets(ctx, [reg.center_x, reg.center_y], scale, sat_count, VolcanoTectonicSetting::Hotspot, &mut cones, &mut anchors);

    for c in 0..ctx.n {
        let (wx, wy) = warped_xy(ctx, c, 0.036 * scale);
        let mut h = smooth_max(ctx.args.gen.h[c] as f64, eval_shield_massif(wx, wy, &main_shield), 5.0);
        for cone in &cones {
            h = smooth_max(h, eval_cone(wx, wy, cone), 6.0);
        }
        ctx.args.gen.h[c] = clamp(h, 2.0, 90.0) as f32;
    }
    anchors
}

/// Archetype 3: Twin or triple towering stratovolcano island with high saddles and arc islets.
pub(super) fn sculpt_twin_stratovolcano(
    ctx: &mut TectonicTopologyFindNearestCell<'_, '_>,
    reg: VolcanoRegime,
    scale: f64,
) -> Vec<VolcanoAnchor> {
    let peak_count = if ctx.rng.next_unit() < 0.55 { 3 } else { 2 };
    let (tx, ty) = (reg.axis_angle.cos(), reg.axis_angle.sin());
    let (nx, ny) = (-ty, tx);
    let span = ctx.rng.range(0.24, 0.34) * scale;
    let curve = ctx.rng.range(-0.08, 0.08) * scale;
    let mut cones: Vec<ConeParams> = Vec::new();
    let mut anchors: Vec<VolcanoAnchor> = Vec::new();

    for i in 0..peak_count {
        let frac = if peak_count == 2 { if i == 0 { -0.5 } else { 0.5 } } else { (i as f64 - 1.0) * 0.55 };
        let px = reg.center_x + tx * frac * span + nx * (1.0 - frac * frac) * curve;
        let py = reg.center_y + ty * frac * span + ny * (1.0 - frac * frac) * curve;
        let is_main = i == 0 || (peak_count == 3 && i == 1);
        cones.push(ConeParams {
            cx: px, cy: py,
            base_r: if is_main { ctx.rng.range(0.22, 0.28) } else { ctx.rng.range(0.18, 0.23) } * scale,
            peak_h: if is_main { ctx.rng.range(74.0, 84.0) } else { ctx.rng.range(64.0, 74.0) },
            aspect: ctx.rng.range(0.80, 0.98), rot: reg.axis_angle + ctx.rng.range(-0.4, 0.4),
            barranco_n: ctx.rng.int(8.0, 12.0), phase: ctx.rng.range(0.0, TAU), crater_depth: 3.0,
        });
        anchors.push(VolcanoAnchor {
            x: px, y: py, search_radius: 0.095 * scale,
            kind: if !is_main && ctx.rng.next_unit() < 0.45 { VolcanoKind::Caldera } else { VolcanoKind::Stratovolcano },
            setting: VolcanoTectonicSetting::IslandArc,
            activity: if i == 0 || ctx.rng.next_unit() < 0.55 { VolcanoActivity::Active } else { VolcanoActivity::Dormant },
            priority: if is_main { 1.0 - i as f64 * 0.04 } else { 0.84 },
        });
    }
    let sat_count = ctx.rng.int(2.0, 3.0) as usize;
    push_satellite_islets(ctx, [reg.center_x, reg.center_y], scale, sat_count, VolcanoTectonicSetting::IslandArc, &mut cones, &mut anchors);

    for c in 0..ctx.n {
        let (wx, wy) = warped_xy(ctx, c, 0.036 * scale);
        let mut h = ctx.args.gen.h[c] as f64;
        for cone in &cones {
            h = smooth_max(h, eval_cone(wx, wy, cone), 6.5);
        }
        ctx.args.gen.h[c] = clamp(h, 2.0, 90.0) as f32;
    }
    anchors
}
