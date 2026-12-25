//! Implements `add_pangea_plates` for tectonics.

use super::add_plate::{RegimePlatesAddPlate, PlateSpec};
use super::build_regime_plates::BuildRegimePlatesArgs;
use super::build_warp_grid::{clamp, ContinentTier, PlateSeed};
use crate::core::TectonicCrustKind;
use std::f64::consts::PI;

#[inline]
fn hypot_or(dx: f64, dy: f64, d: f64) -> f64 {
    let h = crate::math::len2(dx, dy);
    if h == 0.0 || h.is_nan() {
        d
    } else {
        h
    }
}

struct ExtraSeed {
    u: f64,
    v: f64,
    weight: f64,
}

struct CratonSpec {
    u: f64,
    v: f64,
    vx: f64,
    vy: f64,
    weight: f64,
    spread: f64,
    tier: ContinentTier,
    extra_seeds: Vec<ExtraSeed>,
}

/// How the supercontinent is assembled, and where its centring shift puts it.
struct PangeaAssembly {
    /// 0: north and south cratons around an eastern gulf; 1: two diagonal cratons; 2: a ring of four.
    mode: u8,
    gulf_y: f64,
    shift_u: f64,
    shift_v: f64,
}

/// Mode 0: a northern and a southern craton around an eastern gulf at `gulf_y`, plus a north-eastern block.
fn push_gulf_cratons(args: &mut BuildRegimePlatesArgs<'_>, cratons: &mut Vec<CratonSpec>, tilt: f64, gulf_y: f64) {
    let south_larger = args.rng.next_unit() < 0.7;
    let north_w = if south_larger { args.rng.range(0.96, 1.06) } else { args.rng.range(1.06, 1.14) };
    let south_w = if south_larger { args.rng.range(1.06, 1.15) } else { args.rng.range(0.96, 1.06) };

    let north_step = if args.rng.next_unit() < 0.5 { 1.0 } else { -1.0 };
    let u0 = 0.41 + args.rng.range(-0.025, 0.025);
    let vx0 = args.rng.range(0.08, 0.24);
    let vy0 = -args.rng.range(0.50, 0.70);
    cratons.push(CratonSpec {
        u: u0,
        v: 0.65 + north_step * 0.045 + tilt * 0.14,
        vx: vx0,
        vy: vy0,
        weight: north_w,
        spread: 0.14,
        tier: ContinentTier::Primary,
        extra_seeds: vec![ExtraSeed { u: 0.37, v: gulf_y + 0.05, weight: 0.92 }],
    });

    let u1 = 0.44 + args.rng.range(-0.025, 0.025);
    let vx1 = args.rng.range(-0.14, 0.12);
    let vy1 = args.rng.range(0.52, 0.72);
    let horn_u = 0.65 + args.rng.range(-0.03, 0.03);
    cratons.push(CratonSpec {
        u: u1,
        v: 0.32 - tilt * 0.16,
        vx: vx1,
        vy: vy1,
        weight: south_w,
        spread: 0.15,
        tier: ContinentTier::Primary,
        extra_seeds: vec![ExtraSeed { u: horn_u, v: 0.29 - tilt * 0.10, weight: 0.90 }],
    });

    let u2 = 0.65 + args.rng.range(-0.03, 0.03);
    let vx2 = -args.rng.range(0.46, 0.66);
    let vy2 = -args.rng.range(0.18, 0.36);
    let w2 = args.rng.range(0.88, 0.96);
    cratons.push(CratonSpec {
        u: u2,
        v: 0.69 - north_step * 0.05 + tilt * 0.12,
        vx: vx2,
        vy: vy2,
        weight: w2,
        spread: 0.13,
        tier: ContinentTier::Secondary,
        extra_seeds: Vec::new(),
    });
}

/// Mode 1: two primary cratons on a diagonal, plus an eastern block.
fn push_diagonal_cratons(args: &mut BuildRegimePlatesArgs<'_>, cratons: &mut Vec<CratonSpec>) {
    let u0 = 0.38 + args.rng.range(-0.03, 0.03);
    let v0 = 0.63 + args.rng.range(-0.04, 0.04);
    let vx0 = args.rng.range(0.32, 0.52);
    let vy0 = -args.rng.range(0.42, 0.62);
    let w0 = args.rng.range(1.02, 1.12);
    cratons.push(CratonSpec {
        u: u0,
        v: v0,
        vx: vx0,
        vy: vy0,
        weight: w0,
        spread: 0.15,
        tier: ContinentTier::Primary,
        extra_seeds: vec![ExtraSeed { u: 0.52, v: 0.68, weight: 0.88 }],
    });

    let u1 = 0.58 + args.rng.range(-0.03, 0.03);
    let v1 = 0.36 + args.rng.range(-0.04, 0.04);
    let vx1 = -args.rng.range(0.32, 0.52);
    let vy1 = args.rng.range(0.42, 0.62);
    let w1 = args.rng.range(1.04, 1.14);
    cratons.push(CratonSpec {
        u: u1,
        v: v1,
        vx: vx1,
        vy: vy1,
        weight: w1,
        spread: 0.15,
        tier: ContinentTier::Primary,
        extra_seeds: vec![ExtraSeed { u: 0.43, v: 0.31, weight: 0.88 }],
    });

    let u2 = 0.66 + args.rng.range(-0.03, 0.03);
    let v2 = 0.62 + args.rng.range(-0.04, 0.04);
    let vx2 = -args.rng.range(0.44, 0.62);
    let vy2 = -args.rng.range(0.14, 0.30);
    let w2 = args.rng.range(0.84, 0.94);
    cratons.push(CratonSpec {
        u: u2,
        v: v2,
        vx: vx2,
        vy: vy2,
        weight: w2,
        spread: 0.12,
        tier: ContinentTier::Secondary,
        extra_seeds: Vec::new(),
    });
}

/// Mode 2: four cratons in a ring, closing on the centre.
fn push_ring_cratons(args: &mut BuildRegimePlatesArgs<'_>, cratons: &mut Vec<CratonSpec>) {
    let ang0 = args.rng.range(0.0, PI * 0.5);
    let offsets: [(f64, f64, ContinentTier); 4] = [
        (f64::cos(ang0) * 0.14, f64::sin(ang0) * 0.15, ContinentTier::Primary),
        (f64::cos(ang0 + 1.65) * 0.15, f64::sin(ang0 + 1.65) * 0.16, ContinentTier::Primary),
        (f64::cos(ang0 + 3.20) * 0.14, f64::sin(ang0 + 3.20) * 0.15, ContinentTier::Secondary),
        (f64::cos(ang0 + 4.75) * 0.15, f64::sin(ang0 + 4.75) * 0.15, ContinentTier::Secondary),
    ];
    for (du, dv, tier) in offsets {
        let len = hypot_or(du, dv, 1.0);
        let spd = args.rng.range(0.48, 0.68);
        let u = clamp(0.50 + du + args.rng.range(-0.025, 0.025), 0.30, 0.70);
        let v = clamp(0.50 + dv + args.rng.range(-0.025, 0.025), 0.28, 0.72);
        let vx = (-du / len) * spd + args.rng.range(-0.10, 0.10);
        let vy = (-dv / len) * spd + args.rng.range(-0.10, 0.10);
        let weight = if tier == ContinentTier::Primary {
            args.rng.range(0.98, 1.08)
        } else {
            args.rng.range(0.88, 0.98)
        };
        cratons.push(CratonSpec {
            u,
            v,
            vx,
            vy,
            weight,
            spread: 0.13,
            tier,
            extra_seeds: Vec::new(),
        });
    }
}

/// Adds each craton as a continental plate, shifted so the assembly is centred.
fn add_craton_plates(args: &mut BuildRegimePlatesArgs<'_>, ap: &mut RegimePlatesAddPlate, cratons: Vec<CratonSpec>, shift_u: f64, shift_v: f64) {
    let (sx, sy) = (args.span_x, args.span_y);
    for c in cratons {
        let cu = clamp(c.u + shift_u, 0.28, 0.72);
        let cv = clamp(c.v + shift_v, 0.24, 0.76);
        let idx = ap.add_plate(args, PlateSpec {
            cx: cu * sx, cy: cv * sy, crust_kind: TectonicCrustKind::Continental, vx: c.vx, vy: c.vy,
            weight: c.weight, sub_seed_spread: c.spread, tier: c.tier, hemisphere: 0,
        });
        for es in c.extra_seeds {
            ap.plates[idx].seeds.push(PlateSeed {
                x: clamp(es.u + shift_u, 0.26, 0.74) * sx,
                y: clamp(es.v + shift_v, 0.22, 0.78) * sy,
                weight: es.weight,
            });
        }
    }
}

/// The oceanic plate of the eastern embayment, subducting when `emb_sub`.
fn add_embayment_plate(args: &mut BuildRegimePlatesArgs<'_>, ap: &mut RegimePlatesAddPlate, asm: &PangeaAssembly, emb_sub: bool) {
    let (sx, sy) = (args.span_x, args.span_y);
    let PangeaAssembly { mode, gulf_y, shift_u, shift_v } = *asm;
    let emb_u = if mode == 0 {
        0.79
    } else if mode == 1 {
        0.85
    } else {
        0.92
    };
    let emb_v = if mode == 0 {
        clamp(gulf_y + shift_v, 0.42, 0.58)
    } else {
        0.50 + args.rng.range(-0.08, 0.08)
    };
    let emb_vx = if emb_sub { -args.rng.range(0.55, 0.75) } else { args.rng.range(0.05, 0.22) };
    let emb_vy = if emb_sub { args.rng.range(0.18, 0.36) } else { args.rng.range(-0.14, 0.14) };
    let emb_w = if mode == 0 { 1.00 } else { 1.04 };
    let p_east = ap.add_plate(args, PlateSpec {
        cx: emb_u * sx, cy: emb_v * sy, crust_kind: TectonicCrustKind::Oceanic, vx: emb_vx, vy: emb_vy, weight: emb_w,
        sub_seed_spread: 0.15, tier: ContinentTier::None, hemisphere: 0,
    });
    if mode == 0 {
        let w_inner = args.rng.range(0.82, 0.90);
        ap.plates[p_east].seeds.push(PlateSeed {
            x: clamp(0.64 + shift_u, 0.56, 0.72) * sx,
            y: emb_v * sy,
            weight: w_inner,
        });
    } else if mode == 1 {
        let s_v = clamp(0.50 + args.rng.range(-0.14, 0.14), 0.34, 0.66);
        ap.plates[p_east].seeds.push(PlateSeed {
            x: clamp(0.76 + shift_u * 0.5, 0.68, 0.84) * sx,
            y: s_v * sy,
            weight: 0.84,
        });
    }
}

/// The outer oceanic plates to the west, south, north and east; `active_sub_flank` picks the
/// one that subducts (1 west, 0 south).
fn add_flank_plates(args: &mut BuildRegimePlatesArgs<'_>, ap: &mut RegimePlatesAddPlate, active_sub_flank: u32) {
    let (sx, sy) = (args.span_x, args.span_y);
    let west_sub = active_sub_flank == 1;
    let wy = (0.50 + args.rng.range(-0.07, 0.07)) * sy;
    let wvx = if west_sub { args.rng.range(0.62, 0.84) } else { -args.rng.range(0.06, 0.20) };
    let wvy = args.rng.range(-0.14, 0.14);
    let p_west = ap.add_plate(args, PlateSpec {
        cx: 0.05 * sx, cy: wy, crust_kind: TectonicCrustKind::Oceanic, vx: wvx, vy: wvy, weight: 1.10,
        sub_seed_spread: 0.22, tier: ContinentTier::None, hemisphere: 0,
    });
    let wb_x = args.rng.range(0.14, 0.22) * sx;
    let wb_y = args.rng.range(0.28, 0.72) * sy;
    ap.plates[p_west].seeds.push(PlateSeed { x: wb_x, y: wb_y, weight: 0.74 });

    let south_sub = active_sub_flank == 0;
    let s_x = 0.50 * sx + args.rng.range(-0.05, 0.05) * sx;
    let svx = args.rng.range(-0.14, 0.14);
    let svy = if south_sub { args.rng.range(0.62, 0.82) } else { -args.rng.range(0.06, 0.20) };
    let p_south = ap.add_plate(args, PlateSpec {
        cx: s_x, cy: -0.05 * sy, crust_kind: TectonicCrustKind::Oceanic, vx: svx, vy: svy, weight: 1.08,
        sub_seed_spread: 0.22, tier: ContinentTier::None, hemisphere: 0,
    });
    let sb_x = args.rng.range(0.32, 0.68) * sx;
    let sb_y = args.rng.range(0.14, 0.21) * sy;
    ap.plates[p_south].seeds.push(PlateSeed { x: sb_x, y: sb_y, weight: 0.82 });

    let nx = 0.50 * sx + args.rng.range(-0.05, 0.05) * sx;
    let nvx = args.rng.range(-0.16, 0.16);
    let nvy = args.rng.range(0.06, 0.22);
    let p_north = ap.add_plate(args, PlateSpec {
        cx: nx, cy: 1.07 * sy, crust_kind: TectonicCrustKind::Oceanic, vx: nvx, vy: nvy, weight: 1.06,
        sub_seed_spread: 0.22, tier: ContinentTier::None, hemisphere: 0,
    });
    let nb_x = args.rng.range(0.32, 0.68) * sx;
    let nb_y = args.rng.range(0.79, 0.86) * sy;
    ap.plates[p_north].seeds.push(PlateSeed { x: nb_x, y: nb_y, weight: 0.82 });

    let ey = (0.50 + args.rng.range(-0.07, 0.07)) * sy;
    let evx = -args.rng.range(0.32, 0.52);
    let evy = args.rng.range(-0.14, 0.14);
    ap.add_plate(args, PlateSpec {
        cx: 1.08 * sx, cy: ey, crust_kind: TectonicCrustKind::Oceanic, vx: evx, vy: evy, weight: 1.02,
        sub_seed_spread: 0.22, tier: ContinentTier::None, hemisphere: 0,
    });
}

pub fn add_pangea_plates(args: &mut BuildRegimePlatesArgs<'_>, ap: &mut RegimePlatesAddPlate) {
    let mode_roll = args.rng.next_unit();
    let mode: u8 = if mode_roll < 0.45 {
        0
    } else if mode_roll < 0.75 {
        1
    } else {
        2
    };
    let tilt = args.rng.range(-0.14, 0.14);
    let gulf_y = 0.50 + args.rng.range(-0.05, 0.05);
    let mut cratons: Vec<CratonSpec> = Vec::new();

    if mode == 0 {
        push_gulf_cratons(args, &mut cratons, tilt, gulf_y);
    } else if mode == 1 {
        push_diagonal_cratons(args, &mut cratons);
    } else {
        push_ring_cratons(args, &mut cratons);
    }

    let mut sum_u = 0.0;
    let mut sum_v = 0.0;
    for c in &cratons {
        sum_u += c.u;
        sum_v += c.v;
    }
    let shift_u = 0.50 + args.rng.range(-0.02, 0.02) - sum_u / cratons.len() as f64;
    let shift_v = 0.50 + args.rng.range(-0.02, 0.02) - sum_v / cratons.len() as f64;

    add_craton_plates(args, ap, cratons, shift_u, shift_v);

    let active_sub_flank = args.rng.int(0.0, 2.0) as u32;

    let asm = PangeaAssembly { mode, gulf_y, shift_u, shift_v };
    add_embayment_plate(args, ap, &asm, active_sub_flank == 2);
    add_flank_plates(args, ap, active_sub_flank);
}
