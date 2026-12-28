//! Tectonic plate layouts and mantle hotspots for the `archipelago` regime (#58).
//!
//! Builds four distinct oceanic/arc plate configurations so every seed generates a structurally
//! different archipelago grounded in real-world island-arc and hotspot geodynamics:
//! - `VolcanicArc` (`hemisphere = 0`): sweeping ocean-ocean subduction arc (Aleutians / Kurils / Antilles).
//! - `MultiArc` (`hemisphere = 1`): converging micro-plates framing an interior sea (Indonesia / Philippines / Caribbean).
//! - `SeaOfIslands` (`hemisphere = 2`): extensional back-arc basin + flanking trench & hotspots (Aegean / Polynesia).
//! - `TwinChain` (`hemisphere = 3`): subduction island arc paired with an age-progressive hotspot trail (Hawaii + Melanesia).

use super::add_plate::{pair_key, PlateSpec, RegimePlatesAddPlate};
use super::build_regime_plates::BuildRegimePlatesArgs;
use super::build_warp_grid::{clamp, ContinentTier, Hotspot, InternalPlate, PlateSeed};
use crate::core::TectonicCrustKind::Oceanic;
use std::f64::consts::{PI, TAU};

/// Macro-geodynamic archipelago archetype selected per seed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ArchipelagoStyle {
    VolcanicArc = 0,
    MultiArc = 1,
    SeaOfIslands = 2,
    TwinChain = 3,
}

impl ArchipelagoStyle {
    pub fn from_plates(plates: &[InternalPlate]) -> Self {
        match plates.first().map(|p| p.hemisphere).unwrap_or(0) {
            1 => Self::MultiArc,
            2 => Self::SeaOfIslands,
            3 => Self::TwinChain,
            _ => Self::VolcanicArc,
        }
    }
}

fn pick_style(roll: f64) -> ArchipelagoStyle {
    if roll < 0.27 {
        ArchipelagoStyle::VolcanicArc
    } else if roll < 0.56 {
        ArchipelagoStyle::MultiArc
    } else if roll < 0.80 {
        ArchipelagoStyle::SeaOfIslands
    } else {
        ArchipelagoStyle::TwinChain
    }
}

/// Picks an axis angle natural for the canvas aspect ratio while allowing diagonal/transverse variety.
fn pick_sweep_angle(args: &mut BuildRegimePlatesArgs<'_>) -> f64 {
    let (sx, sy) = (args.span_x, args.span_y);
    if sx > sy * 1.15 {
        if args.rng.next_unit() < 0.68 {
            args.rng.range(-0.62, 0.62)
        } else {
            let sign = if args.rng.next_unit() < 0.5 { 1.0 } else { -1.0 };
            sign * args.rng.range(0.68, 1.22)
        }
    } else if sy > sx * 1.15 {
        if args.rng.next_unit() < 0.68 {
            PI * 0.5 + args.rng.range(-0.62, 0.62)
        } else {
            let sign = if args.rng.next_unit() < 0.5 { 1.0 } else { -1.0 };
            PI * 0.5 + sign * args.rng.range(0.68, 1.22)
        }
    } else {
        args.rng.range(0.0, PI)
    }
}

/// Style 0: One sweeping ocean-ocean subduction zone with an overriding back-arc plate, a
/// subducting fore-arc plate, flanking oceanic plates, and 1–2 back-arc hotspots.
fn add_volcanic_arc_plates(args: &mut BuildRegimePlatesArgs<'_>, ap: &mut RegimePlatesAddPlate) {
    let (sx, sy) = (args.span_x, args.span_y);
    let s = (sx * sy).sqrt();
    let ang = pick_sweep_angle(args);
    let (tx, ty) = (ang.cos(), ang.sin());
    let side = if args.rng.next_unit() < 0.5 { 1.0 } else { -1.0 };
    let (nx, ny) = (-ty * side, tx * side);
    let mid_x = sx * args.rng.range(0.45, 0.55);
    let mid_y = sy * args.rng.range(0.45, 0.55);
    let off = 0.25 * s;

    let ov_x = clamp(mid_x - nx * off, 0.08 * sx, 0.92 * sx);
    let ov_y = clamp(mid_y - ny * off, 0.08 * sy, 0.92 * sy);
    let p_ov = ap.add_plate(args, PlateSpec {
        cx: ov_x, cy: ov_y, crust_kind: Oceanic, vx: nx * 0.42, vy: ny * 0.42,
        weight: 1.04, sub_seed_spread: 0.22, tier: ContinentTier::None, hemisphere: 0,
    });
    for sign in [-1.0, 1.0] {
        ap.plates[p_ov].seeds.push(PlateSeed {
            x: clamp(ov_x + tx * sign * 0.26 * s, 0.04 * sx, 0.96 * sx),
            y: clamp(ov_y + ty * sign * 0.26 * s, 0.04 * sy, 0.96 * sy),
            weight: 0.94,
        });
    }

    let sub_x = clamp(mid_x + nx * off * 1.15, 0.05 * sx, 0.95 * sx);
    let sub_y = clamp(mid_y + ny * off * 1.15, 0.05 * sy, 0.95 * sy);
    ap.add_plate(args, PlateSpec {
        cx: sub_x, cy: sub_y, crust_kind: Oceanic, vx: -nx * 0.78, vy: -ny * 0.78,
        weight: 1.06, sub_seed_spread: 0.24, tier: ContinentTier::None, hemisphere: 0,
    });

    for (i, sign) in [-1.0, 1.0].iter().enumerate() {
        let fx = clamp(mid_x + tx * sign * 0.46 * s, -0.05 * sx, 1.05 * sx);
        let fy = clamp(mid_y + ty * sign * 0.46 * s, -0.05 * sy, 1.05 * sy);
        let spd = if i == 0 { 0.48 } else { -0.44 };
        let pidx = ap.add_plate(args, PlateSpec {
            cx: fx, cy: fy, crust_kind: Oceanic, vx: tx * spd, vy: ty * spd,
            weight: 0.96, sub_seed_spread: 0.20, tier: ContinentTier::None, hemisphere: 0,
        });
        if i == 1 {
            ap.divergent_pairs.insert(pair_key(ap.plates[p_ov].id, ap.plates[pidx].id));
        }
    }

    let hs_x = clamp(ov_x + tx * args.rng.range(-0.14, 0.14) * s, 0.18 * sx, 0.82 * sx);
    let hs_y = clamp(ov_y + ty * args.rng.range(-0.14, 0.14) * s, 0.18 * sy, 0.82 * sy);
    let hs_str = args.rng.range(0.78, 1.02);
    let hs_len = args.rng.range(0.16, 0.26) * s;
    ap.hotspots.push(Hotspot { x: hs_x, y: hs_y, strength: hs_str, trail_len: hs_len, plate_idx: p_ov });
}

/// Style 1: Interior archipelagic sea micro-plate surrounded by 4 converging outer oceanic plates
/// generating multiple intersecting subduction arcs (Indonesia / Philippines / Caribbean).
fn add_multi_arc_plates(args: &mut BuildRegimePlatesArgs<'_>, ap: &mut RegimePlatesAddPlate) {
    let (sx, sy) = (args.span_x, args.span_y);
    let s = (sx * sy).sqrt();
    let bx = sx * args.rng.range(0.42, 0.58);
    let by = sy * args.rng.range(0.42, 0.58);
    let (vx, vy) = (args.rng.range(-0.22, 0.22), args.rng.range(-0.22, 0.22));
    let p_sea = ap.add_plate(args, PlateSpec {
        cx: bx, cy: by, crust_kind: Oceanic, vx, vy, weight: 0.92,
        sub_seed_spread: 0.16, tier: ContinentTier::None, hemisphere: 1,
    });

    let outer_count = args.rng.int(4.0, 5.0) as usize;
    let base_az = args.rng.range(0.0, TAU);
    for i in 0..outer_count {
        let az = base_az + (i as f64 / outer_count as f64) * TAU + args.rng.range(-0.22, 0.22);
        let rad = args.rng.range(0.36, 0.48) * s;
        let px = clamp(bx + az.cos() * rad, -0.06 * sx, 1.06 * sx);
        let py = clamp(by + az.sin() * rad, -0.06 * sy, 1.06 * sy);
        let inward = if i < 3 { args.rng.range(0.55, 0.85) } else { args.rng.range(-0.45, 0.35) };
        let shear = args.rng.range(-0.24, 0.24);
        let pvx = -az.cos() * inward - az.sin() * shear;
        let pvy = -az.sin() * inward + az.cos() * shear;
        let w = args.rng.range(0.94, 1.08);
        ap.add_plate(args, PlateSpec {
            cx: px, cy: py, crust_kind: Oceanic, vx: pvx, vy: pvy, weight: w,
            sub_seed_spread: 0.22, tier: ContinentTier::None, hemisphere: 1,
        });
    }

    let hs_az = base_az + args.rng.range(0.4, 2.6);
    let hs_x = clamp(bx + hs_az.cos() * 0.20 * s, 0.18 * sx, 0.82 * sx);
    let hs_y = clamp(by + hs_az.sin() * 0.20 * s, 0.18 * sy, 0.82 * sy);
    let hs_str = args.rng.range(0.75, 0.98);
    let hs_len = args.rng.range(0.14, 0.22) * s;
    ap.hotspots.push(Hotspot { x: hs_x, y: hs_y, strength: hs_str, trail_len: hs_len, plate_idx: p_sea });
}

/// Style 2: Extensional back-arc sea plates bounded by one peripheral subduction trench plus
/// 2–3 mantle hotspots driving scattered island clusters (Aegean / Polynesia).
fn add_sea_of_islands_plates(args: &mut BuildRegimePlatesArgs<'_>, ap: &mut RegimePlatesAddPlate) {
    let (sx, sy) = (args.span_x, args.span_y);
    let s = (sx * sy).sqrt();
    let base_az = args.rng.range(0.0, TAU);
    let mut inner: Vec<usize> = Vec::new();
    for i in 0..3 {
        let az = base_az + (i as f64) * (TAU / 3.0) + args.rng.range(-0.25, 0.25);
        let rad = args.rng.range(0.15, 0.24) * s;
        let px = clamp(0.5 * sx + az.cos() * rad, 0.14 * sx, 0.86 * sx);
        let py = clamp(0.5 * sy + az.sin() * rad, 0.14 * sy, 0.86 * sy);
        let spd = args.rng.range(0.26, 0.48);
        let w = args.rng.range(0.90, 1.04);
        inner.push(ap.add_plate(args, PlateSpec {
            cx: px, cy: py, crust_kind: Oceanic, vx: az.cos() * spd, vy: az.sin() * spd,
            weight: w, sub_seed_spread: 0.18, tier: ContinentTier::None, hemisphere: 2,
        }));
    }
    for i in 0..inner.len() {
        for j in (i + 1)..inner.len() {
            ap.divergent_pairs.insert(pair_key(ap.plates[inner[i]].id, ap.plates[inner[j]].id));
        }
    }

    for i in 0..3 {
        let az = base_az + 0.52 + (i as f64) * (TAU / 3.0) + args.rng.range(-0.18, 0.18);
        let px = clamp(0.5 * sx + az.cos() * 0.48 * s, -0.06 * sx, 1.06 * sx);
        let py = clamp(0.5 * sy + az.sin() * 0.48 * s, -0.06 * sy, 1.06 * sy);
        let inward = if i == 0 { args.rng.range(0.62, 0.86) } else { args.rng.range(0.28, 0.56) };
        let w = args.rng.range(0.96, 1.08);
        ap.add_plate(args, PlateSpec {
            cx: px, cy: py, crust_kind: Oceanic, vx: -az.cos() * inward, vy: -az.sin() * inward,
            weight: w, sub_seed_spread: 0.22, tier: ContinentTier::None, hemisphere: 2,
        });
    }

    let hs_n = args.rng.int(2.0, 3.0) as usize;
    for i in 0..hs_n {
        let az = base_az + (i as f64) * (TAU / hs_n as f64) + args.rng.range(-0.3, 0.3);
        let hx = clamp(0.5 * sx + az.cos() * args.rng.range(0.14, 0.26) * s, 0.16 * sx, 0.84 * sx);
        let hy = clamp(0.5 * sy + az.sin() * args.rng.range(0.14, 0.26) * s, 0.16 * sy, 0.84 * sy);
        let str_h = args.rng.range(0.76, 1.04);
        let len_h = args.rng.range(0.14, 0.24) * s;
        ap.hotspots.push(Hotspot { x: hx, y: hy, strength: str_h, trail_len: len_h, plate_idx: inner[i % inner.len()] });
    }
}

/// Style 3: Subduction plate boundary on one side of the canvas paired with a broad overriding
/// oceanic plate hosting a strong age-progressive mantle hotspot trail (Hawaii + Melanesia).
fn add_twin_chain_plates(args: &mut BuildRegimePlatesArgs<'_>, ap: &mut RegimePlatesAddPlate) {
    let (sx, sy) = (args.span_x, args.span_y);
    let s = (sx * sy).sqrt();
    let ang = pick_sweep_angle(args);
    let (tx, ty) = (ang.cos(), ang.sin());
    let side = if args.rng.next_unit() < 0.5 { 1.0 } else { -1.0 };
    let (nx, ny) = (-ty * side, tx * side);

    let arc_cx = clamp(0.5 * sx - nx * 0.20 * s, 0.14 * sx, 0.86 * sx);
    let arc_cy = clamp(0.5 * sy - ny * 0.20 * s, 0.14 * sy, 0.86 * sy);
    let p_arc = ap.add_plate(args, PlateSpec {
        cx: arc_cx, cy: arc_cy, crust_kind: Oceanic, vx: -nx * 0.45, vy: -ny * 0.45,
        weight: 1.00, sub_seed_spread: 0.20, tier: ContinentTier::None, hemisphere: 3,
    });
    ap.add_plate(args, PlateSpec {
        cx: clamp(0.5 * sx - nx * 0.48 * s, -0.08 * sx, 1.08 * sx),
        cy: clamp(0.5 * sy - ny * 0.48 * s, -0.08 * sy, 1.08 * sy),
        crust_kind: Oceanic, vx: nx * 0.78, vy: ny * 0.78,
        weight: 1.02, sub_seed_spread: 0.22, tier: ContinentTier::None, hemisphere: 3,
    });

    let drift_sign = if args.rng.next_unit() < 0.5 { 1.0 } else { -1.0 };
    let drift_ang = ang + args.rng.range(-0.30, 0.30) + if drift_sign < 0.0 { PI } else { 0.0 };
    let hs_plate_cx = clamp(0.5 * sx + nx * 0.24 * s, 0.14 * sx, 0.86 * sx);
    let hs_plate_cy = clamp(0.5 * sy + ny * 0.24 * s, 0.14 * sy, 0.86 * sy);
    let p_hs = ap.add_plate(args, PlateSpec {
        cx: hs_plate_cx, cy: hs_plate_cy, crust_kind: Oceanic,
        vx: drift_ang.cos() * 0.74, vy: drift_ang.sin() * 0.74,
        weight: 1.08, sub_seed_spread: 0.24, tier: ContinentTier::None, hemisphere: 3,
    });
    ap.divergent_pairs.insert(pair_key(ap.plates[p_arc].id, ap.plates[p_hs].id));

    for sign in [-1.0, 1.0] {
        let fx = clamp(0.5 * sx + tx * sign * 0.50 * s, -0.06 * sx, 1.06 * sx);
        let fy = clamp(0.5 * sy + ty * sign * 0.50 * s, -0.06 * sy, 1.06 * sy);
        ap.add_plate(args, PlateSpec {
            cx: fx, cy: fy, crust_kind: Oceanic, vx: -tx * sign * 0.42, vy: -ty * sign * 0.42,
            weight: 0.94, sub_seed_spread: 0.20, tier: ContinentTier::None, hemisphere: 3,
        });
    }

    let head_x = clamp(hs_plate_cx - drift_ang.cos() * 0.24 * s, 0.16 * sx, 0.84 * sx);
    let head_y = clamp(hs_plate_cy - drift_ang.sin() * 0.24 * s, 0.16 * sy, 0.84 * sy);
    let trail = args.rng.range(0.42, 0.58) * s;
    ap.hotspots.push(Hotspot { x: head_x, y: head_y, strength: 1.05, trail_len: trail, plate_idx: p_hs });
}

/// Builds the tectonic plate configuration and hotspots for an `archipelago` world.
pub fn add_archipelago_plates(args: &mut BuildRegimePlatesArgs<'_>, ap: &mut RegimePlatesAddPlate) {
    match pick_style(args.rng.next_unit()) {
        ArchipelagoStyle::VolcanicArc => add_volcanic_arc_plates(args, ap),
        ArchipelagoStyle::MultiArc => add_multi_arc_plates(args, ap),
        ArchipelagoStyle::SeaOfIslands => add_sea_of_islands_plates(args, ap),
        ArchipelagoStyle::TwinChain => add_twin_chain_plates(args, ap),
    }
}
