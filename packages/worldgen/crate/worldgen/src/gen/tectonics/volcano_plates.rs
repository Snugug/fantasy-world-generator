//! Tectonic plate layouts and regime selection for the `volcano` template (#62).
//!
//! Real-world volcanic islands arise from three distinct marine tectonic settings:
//! - Oceanic island-arc subduction (`CalderaComplex`, `TwinStratovolcano`),
//! - Mid-ocean spreading ridges over plumes (`RiftZoneIsland`),
//! - Intra-plate oceanic mantle hotspots (`ShieldRiftMassif`, `HotspotChain`).
//!
//! Each seed deterministically picks one of five structural geomorphological modes and a full
//! 360-degree orientation so the plate boundaries, seismic zones, and sculpted volcanic landforms
//! align physically while every seed reads as structurally distinct.

use super::add_plate::{pair_key, PlateSpec, RegimePlatesAddPlate};
use super::build_regime_plates::BuildRegimePlatesArgs;
use super::build_warp_grid::{clamp, ContinentTier, PlateSeed};
use crate::core::TectonicCrustKind::Oceanic;
use std::f64::consts::TAU;

/// One of five structurally distinct volcanic island geomorphological regimes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VolcanoIslandMode {
    /// Flooded or highland collapsed caldera ring with rim summits and resurgent cone.
    CalderaComplex,
    /// Coalesced broad shield edifice with 2-3 radiating rift peninsulas and summit caldera.
    ShieldRiftMassif,
    /// Twin or triple towering stratovolcano island linked by volcanic saddles plus arc islets.
    TwinStratovolcano,
    /// Mid-ocean spreading-ridge volcanic island bisected by an active fissure rift belt.
    RiftZoneIsland,
    /// Sweeping hotspot chain of 4-5 volcanic islands progressing from active head to eroded islets.
    HotspotChain,
}

/// Shared tectonic-geomorphic frame passed from plate generation to volcanic island sculpting.
#[derive(Clone, Copy, Debug)]
pub struct VolcanoRegime {
    pub mode: VolcanoIslandMode,
    pub axis_angle: f64,
    pub center_x: f64,
    pub center_y: f64,
}

fn pick_volcano_mode(roll: f64) -> VolcanoIslandMode {
    if roll < 0.20 {
        VolcanoIslandMode::CalderaComplex
    } else if roll < 0.40 {
        VolcanoIslandMode::ShieldRiftMassif
    } else if roll < 0.60 {
        VolcanoIslandMode::TwinStratovolcano
    } else if roll < 0.80 {
        VolcanoIslandMode::RiftZoneIsland
    } else {
        VolcanoIslandMode::HotspotChain
    }
}

/// Subduction island-arc plates: an overriding volcanic-arc oceanic plate carrying the island
/// complex, a subducting oceanic plate driving a curved offshore trench, and two flanking basins.
fn add_arc_subduction_plates(
    args: &mut BuildRegimePlatesArgs<'_>,
    ap: &mut RegimePlatesAddPlate,
    reg: VolcanoRegime,
) {
    let (sx, sy) = (args.span_x, args.span_y);
    let min_span = sx.min(sy);
    let tx = reg.axis_angle.cos();
    let ty = reg.axis_angle.sin();
    let nx = -ty;
    let ny = tx;
    let trench_side = if args.rng.next_unit() < 0.5 { 1.0 } else { -1.0 };
    let (snx, sny) = (nx * trench_side, ny * trench_side);

    // Overriding oceanic arc plate holding the volcanic island complex.
    let ov_x = clamp(reg.center_x - snx * 0.14 * min_span, 0.18 * sx, 0.82 * sx);
    let ov_y = clamp(reg.center_y - sny * 0.14 * min_span, 0.18 * sy, 0.82 * sy);
    let p_ov = ap.add_plate(args, PlateSpec {
        cx: ov_x, cy: ov_y, crust_kind: Oceanic, vx: snx * 0.26, vy: sny * 0.26, weight: 1.12,
        sub_seed_spread: 0.18, tier: ContinentTier::None, hemisphere: 0,
    });
    ap.plates[p_ov].seeds.extend_from_slice(&[
        PlateSeed { x: reg.center_x + tx * 0.18 * min_span, y: reg.center_y + ty * 0.18 * min_span, weight: 1.04 },
        PlateSeed { x: reg.center_x - tx * 0.18 * min_span, y: reg.center_y - ty * 0.18 * min_span, weight: 1.04 },
    ]);

    // Subducting oceanic plate converging directly into the overriding arc.
    let sub_x = reg.center_x + snx * 0.44 * min_span;
    let sub_y = reg.center_y + sny * 0.44 * min_span;
    let spd = args.rng.range(0.68, 0.88);
    let p_sub = ap.add_plate(args, PlateSpec {
        cx: sub_x, cy: sub_y, crust_kind: Oceanic, vx: -snx * spd, vy: -sny * spd, weight: 1.02,
        sub_seed_spread: 0.20, tier: ContinentTier::None, hemisphere: 0,
    });
    ap.plates[p_sub].seeds.extend_from_slice(&[
        PlateSeed { x: sub_x + tx * 0.26 * min_span, y: sub_y + ty * 0.26 * min_span, weight: 0.96 },
        PlateSeed { x: sub_x - tx * 0.26 * min_span, y: sub_y - ty * 0.26 * min_span, weight: 0.96 },
    ]);

    // Back-arc oceanic basin plate behind the volcanic island arc.
    let back_x = reg.center_x - snx * 0.62 * min_span;
    let back_y = reg.center_y - sny * 0.62 * min_span;
    let b_spd = args.rng.range(0.28, 0.46);
    ap.add_plate(args, PlateSpec {
        cx: back_x, cy: back_y, crust_kind: Oceanic, vx: -snx * b_spd, vy: -sny * b_spd, weight: 0.96,
        sub_seed_spread: 0.22, tier: ContinentTier::None, hemisphere: 0,
    });
}

/// Mid-ocean spreading-ridge plates: two diverging oceanic plates split cleanly along the
/// island's volcanic rift axis, plus two outer fracture-zone oceanic plates.
fn add_rift_ridge_plates(
    args: &mut BuildRegimePlatesArgs<'_>,
    ap: &mut RegimePlatesAddPlate,
    reg: VolcanoRegime,
) {
    let min_span = args.span_x.min(args.span_y);
    let tx = reg.axis_angle.cos();
    let ty = reg.axis_angle.sin();
    let nx = -ty;
    let ny = tx;
    let spd = args.rng.range(0.58, 0.78);

    let ax = reg.center_x - nx * 0.28 * min_span;
    let ay = reg.center_y - ny * 0.28 * min_span;
    let p_a = ap.add_plate(args, PlateSpec {
        cx: ax, cy: ay, crust_kind: Oceanic, vx: -nx * spd, vy: -ny * spd, weight: 1.06,
        sub_seed_spread: 0.16, tier: ContinentTier::None, hemisphere: 0,
    });
    ap.plates[p_a].seeds.extend_from_slice(&[
        PlateSeed { x: ax + tx * 0.24 * min_span, y: ay + ty * 0.24 * min_span, weight: 1.02 },
        PlateSeed { x: ax - tx * 0.24 * min_span, y: ay - ty * 0.24 * min_span, weight: 1.02 },
    ]);

    let bx = reg.center_x + nx * 0.28 * min_span;
    let by = reg.center_y + ny * 0.28 * min_span;
    let p_b = ap.add_plate(args, PlateSpec {
        cx: bx, cy: by, crust_kind: Oceanic, vx: nx * spd, vy: ny * spd, weight: 1.06,
        sub_seed_spread: 0.16, tier: ContinentTier::None, hemisphere: 0,
    });
    ap.plates[p_b].seeds.extend_from_slice(&[
        PlateSeed { x: bx + tx * 0.24 * min_span, y: by + ty * 0.24 * min_span, weight: 1.02 },
        PlateSeed { x: bx - tx * 0.24 * min_span, y: by - ty * 0.24 * min_span, weight: 1.02 },
    ]);

    ap.divergent_pairs.insert(pair_key(ap.plates[p_a].id, ap.plates[p_b].id));

    // Flanking outer transform/fracture-zone plates along the far ends of the ridge.
    for sign in [-1.0, 1.0] {
        let fx = reg.center_x + tx * sign * 0.68 * min_span;
        let fy = reg.center_y + ty * sign * 0.68 * min_span;
        let shear = args.rng.range(0.32, 0.54) * sign;
        ap.add_plate(args, PlateSpec {
            cx: fx, cy: fy, crust_kind: Oceanic, vx: nx * shear, vy: ny * shear, weight: 0.88,
            sub_seed_spread: 0.18, tier: ContinentTier::None, hemisphere: 0,
        });
    }
}

/// Oceanic mantle-hotspot plates: one broad oceanic plate drifting along `axis_angle` over a
/// stationary mantle plume, framed by two distant oceanic plates with offshore boundaries.
fn add_hotspot_plates(
    args: &mut BuildRegimePlatesArgs<'_>,
    ap: &mut RegimePlatesAddPlate,
    reg: VolcanoRegime,
) {
    let (sx, sy) = (args.span_x, args.span_y);
    let min_span = sx.min(sy);
    let dx = reg.axis_angle.cos();
    let dy = reg.axis_angle.sin();
    let nx = -dy;
    let ny = dx;
    let drift = args.rng.range(0.54, 0.76);

    let p_main = ap.add_plate(args, PlateSpec {
        cx: reg.center_x, cy: reg.center_y, crust_kind: Oceanic, vx: dx * drift, vy: dy * drift,
        weight: 1.24, sub_seed_spread: 0.22, tier: ContinentTier::None, hemisphere: 0,
    });
    ap.plates[p_main].seeds.extend_from_slice(&[
        PlateSeed { x: reg.center_x + dx * 0.26 * min_span, y: reg.center_y + dy * 0.26 * min_span, weight: 1.14 },
        PlateSeed { x: reg.center_x - dx * 0.26 * min_span, y: reg.center_y - dy * 0.26 * min_span, weight: 1.14 },
    ]);

    for sign in [-1.0, 1.0] {
        let px = reg.center_x + nx * sign * 0.68 * min_span;
        let py = reg.center_y + ny * sign * 0.68 * min_span;
        let vx = -dx * 0.35 + nx * sign * 0.42;
        let vy = -dy * 0.35 + ny * sign * 0.42;
        ap.add_plate(args, PlateSpec {
            cx: px, cy: py, crust_kind: Oceanic, vx, vy, weight: 0.86,
            sub_seed_spread: 0.20, tier: ContinentTier::None, hemisphere: 0,
        });
    }
}

/// Builds the tectonic plate layout and shared geomorphic regime for `LandmassTemplate::Volcano`.
pub fn add_volcano_plates(args: &mut BuildRegimePlatesArgs<'_>, ap: &mut RegimePlatesAddPlate) -> VolcanoRegime {
    let (sx, sy) = (args.span_x, args.span_y);
    let mode = pick_volcano_mode(args.rng.next_unit());
    let axis_angle = args.rng.range(0.0, TAU);
    let center_x = (0.50 + args.rng.range(-0.055, 0.055)) * sx;
    let center_y = (0.50 + args.rng.range(-0.055, 0.055)) * sy;
    let reg = VolcanoRegime { mode, axis_angle, center_x, center_y };

    match mode {
        VolcanoIslandMode::CalderaComplex | VolcanoIslandMode::TwinStratovolcano => {
            add_arc_subduction_plates(args, ap, reg);
        }
        VolcanoIslandMode::RiftZoneIsland => {
            add_rift_ridge_plates(args, ap, reg);
        }
        VolcanoIslandMode::ShieldRiftMassif | VolcanoIslandMode::HotspotChain => {
            add_hotspot_plates(args, ap, reg);
        }
    }
    reg
}
