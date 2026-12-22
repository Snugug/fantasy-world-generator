//! Plate layout for the `old-world` tectonic regime (#57).
//!
//! Builds an Afro-Eurasian open-boundary plate system in canonical `(u, v)` space
//! (before random `flip_x` / `flip_y` orientation):
//! - Three converging continental plates (`eurasia`, `africa`, `arabia`) fully own the
//!   anchored eastern margin (`u → 1`) and its NE/SE corners, driving interior Alpine/Zagros
//!   collision sutures with zero oceanic intrusion onto the anchored border.
//! - An enclosed remnant oceanic basin (`tethys`) sits between the northern and southern
//!   continental arms on the western-central side, opening into two passive-margin Atlantic
//!   oceanic plates (`west_n`, `west_s`) plus a far-northwest Arctic-Atlantic plate.

use super::add_plate::{pair_key, RegimePlatesAddPlate};
use super::build_regime_plates::BuildRegimePlatesArgs;
use super::build_warp_grid::{clamp, ContinentTier, PlateSeed};
use crate::core::TectonicCrustKind::{Continental, Oceanic};

struct OldWorldContinentalIds {
    eurasia: usize,
    africa: usize,
    tethys_y: f64,
}

/// Adds the three continental plates anchored continuously along the eastern map border.
fn add_continental_blocks(args: &mut BuildRegimePlatesArgs<'_>, ap: &mut RegimePlatesAddPlate) -> OldWorldContinentalIds {
    let (sx, sy) = (args.span_x, args.span_y);
    let tethys_y = 0.50 + args.rng.range(-0.09, 0.09);
    let north_reach = args.rng.range(0.32, 0.52);
    let south_reach = args.rng.range(0.30, 0.50);

    // Northern continental block (Eurasia) — moves south into Africa/Arabia collision
    let eu_u = 0.72 + args.rng.range(-0.04, 0.04);
    let eu_v = clamp(tethys_y + args.rng.range(0.24, 0.30), 0.72, 0.84);
    let (vx, vy) = (args.rng.range(-0.14, 0.14), -args.rng.range(0.42, 0.62));
    let p_eurasia = ap.add_plate(args, eu_u * sx, eu_v * sy, Continental, vx, vy, 1.24, 0.22, ContinentTier::Primary, 0);
    let eu_seeds = [
        PlateSeed { x: 1.02 * sx, y: 0.92 * sy, weight: 1.22 },
        PlateSeed { x: 1.02 * sx, y: clamp(tethys_y + 0.20, 0.64, 0.80) * sy, weight: 1.18 },
        PlateSeed { x: 0.76 * sx, y: 1.04 * sy, weight: 1.14 },
        PlateSeed { x: north_reach * sx, y: clamp(tethys_y + 0.24, 0.68, 0.84) * sy, weight: 0.96 },
    ];
    ap.plates[p_eurasia].seeds.extend_from_slice(&eu_seeds);

    // Southern continental block (Africa) — moves north into Eurasia collision
    let af_u = 0.72 + args.rng.range(-0.04, 0.04);
    let af_v = clamp(tethys_y - args.rng.range(0.24, 0.30), 0.16, 0.28);
    let (vx, vy) = (args.rng.range(-0.14, 0.14), args.rng.range(0.46, 0.66));
    let p_africa = ap.add_plate(args, af_u * sx, af_v * sy, Continental, vx, vy, 1.20, 0.22, ContinentTier::Secondary, 0);
    let af_seeds = [
        PlateSeed { x: 1.02 * sx, y: 0.08 * sy, weight: 1.22 },
        PlateSeed { x: 1.02 * sx, y: clamp(tethys_y - 0.20, 0.20, 0.36) * sy, weight: 1.18 },
        PlateSeed { x: 0.76 * sx, y: -0.04 * sy, weight: 1.14 },
        PlateSeed { x: south_reach * sx, y: clamp(tethys_y - 0.24, 0.16, 0.32) * sy, weight: 0.94 },
    ];
    ap.plates[p_africa].seeds.extend_from_slice(&af_seeds);

    // Eastern continental bridge (Arabia/Levant/Steppe) — guarantees 100% continental anchor edge
    let ar_u = 0.94 + args.rng.range(-0.03, 0.03);
    let ar_v = clamp(tethys_y + args.rng.range(-0.05, 0.05), 0.38, 0.62);
    let (vx, vy) = (-args.rng.range(0.12, 0.28), args.rng.range(0.18, 0.38));
    let p_arabia = ap.add_plate(args, ar_u * sx, ar_v * sy, Continental, vx, vy, 1.16, 0.16, ContinentTier::Secondary, 0);
    let ar_seeds = [
        PlateSeed { x: 1.06 * sx, y: ar_v * sy, weight: 1.26 },
        PlateSeed { x: 1.04 * sx, y: clamp(ar_v + 0.16, 0.54, 0.74) * sy, weight: 1.16 },
        PlateSeed { x: 1.04 * sx, y: clamp(ar_v - 0.16, 0.26, 0.46) * sy, weight: 1.16 },
    ];
    ap.plates[p_arabia].seeds.extend_from_slice(&ar_seeds);

    OldWorldContinentalIds { eurasia: p_eurasia, africa: p_africa, tethys_y }
}

/// Adds the western open-ocean plates and the remnant inner-sea basin between the two arms.
fn add_ocean_basins(args: &mut BuildRegimePlatesArgs<'_>, ap: &mut RegimePlatesAddPlate, cont: &OldWorldContinentalIds) {
    let (sx, sy) = (args.span_x, args.span_y);
    let ty = cont.tethys_y;

    // Inner Tethys/Mediterranean remnant oceanic plate, bounded well west of the anchored edge
    let inner_u = args.rng.range(0.32, 0.44);
    let (vx, vy) = (-args.rng.range(0.24, 0.42), args.rng.range(0.16, 0.34));
    let p_tethys = ap.add_plate(args, inner_u * sx, ty * sy, Oceanic, vx, vy, 0.80, 0.13, ContinentTier::None, 0);
    let gulf_tip_u = args.rng.range(0.50, 0.62);
    ap.plates[p_tethys].seeds.push(PlateSeed {
        x: gulf_tip_u * sx,
        y: clamp(ty + args.rng.range(-0.04, 0.04), 0.36, 0.64) * sy,
        weight: 0.72,
    });

    // Western open Atlantic oceanic plates (diverging passive margin)
    let (vx, vy) = (-args.rng.range(0.55, 0.80), args.rng.range(-0.14, 0.14));
    let p_west_n = ap.add_plate(args, 0.04 * sx, 0.75 * sy, Oceanic, vx, vy, 1.08, 0.20, ContinentTier::None, 0);
    let (vx, vy) = (-args.rng.range(0.55, 0.80), args.rng.range(-0.14, 0.14));
    let p_west_s = ap.add_plate(args, 0.05 * sx, 0.25 * sy, Oceanic, vx, vy, 1.08, 0.20, ContinentTier::None, 0);

    // Far-northwest Arctic-Atlantic plate keeps the NW ocean open without touching the NE land edge
    let (vx, vy) = (-args.rng.range(0.26, 0.44), args.rng.range(0.16, 0.32));
    let p_arctic = ap.add_plate(args, 0.24 * sx, 1.12 * sy, Oceanic, vx, vy, 0.86, 0.16, ContinentTier::None, 0);

    // Far-southwest ocean plate mirrors the NW plate for clean open southwest waters
    let (vx, vy) = (-args.rng.range(0.26, 0.44), -args.rng.range(0.16, 0.32));
    let p_sw = ap.add_plate(args, 0.24 * sx, -0.12 * sy, Oceanic, vx, vy, 0.86, 0.16, ContinentTier::None, 0);

    let eu_id = ap.plates[cont.eurasia].id;
    let af_id = ap.plates[cont.africa].id;
    ap.divergent_pairs.insert(pair_key(eu_id, ap.plates[p_west_n].id));
    ap.divergent_pairs.insert(pair_key(eu_id, ap.plates[p_arctic].id));
    ap.divergent_pairs.insert(pair_key(af_id, ap.plates[p_west_s].id));
    ap.divergent_pairs.insert(pair_key(af_id, ap.plates[p_sw].id));
}

/// Builds the full `old-world` tectonic plate system.
pub fn add_old_world_plates(args: &mut BuildRegimePlatesArgs<'_>, ap: &mut RegimePlatesAddPlate) {
    let cont = add_continental_blocks(args, ap);
    add_ocean_basins(args, ap, &cont);
}
