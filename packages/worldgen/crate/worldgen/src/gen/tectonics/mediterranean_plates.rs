//! Tectonic plate layouts for the `mediterranean` / `inland-sea` regime (#60).
//!
//! Models a Tethyan / Mediterranean convergent-and-rift basin system:
//! - 3–4 framing continental plates anchored cleanly along the land-framing map borders,
//!   converging against one another to create Alpine / Carpathian / Anatolian / Atlas
//!   collisional mountain rims.
//! - 2–3 oceanic basin plates seated across the planned sea sub-basins and gateway gulfs,
//!   subducting under framing margins (Hellenic / Calabrian trenches & volcanic arcs) or
//!   diverging across a `RiftTroughSea` spreading axis (Red Sea style).

use super::add_plate::{pair_key, PlateSpec, RegimePlatesAddPlate};
use super::build_regime_plates::BuildRegimePlatesArgs;
use super::build_warp_grid::{clamp, ContinentTier, PlateSeed};
use super::mediterranean_plan::{build_mediterranean_plan, BasinEdge, MediterraneanArchetype, MediterraneanPlan};
use crate::core::TectonicCrustKind::{Continental, Oceanic};

fn add_north_plate(args: &mut BuildRegimePlatesArgs<'_>, ap: &mut RegimePlatesAddPlate, plan: &MediterraneanPlan) -> usize {
    let (sx, sy) = (args.span_x, args.span_y);
    let open_n = plan.has_strait_on(BasinEdge::North);
    let (vx, vy) = (args.rng.range(-0.18, 0.22), -args.rng.range(0.36, 0.56));
    let cx = if open_n { 0.72 * sx } else { args.rng.range(0.42, 0.58) * sx };
    let idx = ap.add_plate(args, PlateSpec {
        cx, cy: 0.90 * sy, crust_kind: Continental, vx, vy, weight: 1.08,
        sub_seed_spread: 0.18, tier: ContinentTier::Primary, hemisphere: 0,
    });
    if !open_n {
        ap.plates[idx].seeds.extend_from_slice(&[
            PlateSeed { x: 0.20 * sx, y: 1.02 * sy, weight: 1.14 },
            PlateSeed { x: 0.50 * sx, y: 1.04 * sy, weight: 1.18 },
            PlateSeed { x: 0.80 * sx, y: 1.02 * sy, weight: 1.14 },
        ]);
    } else {
        ap.plates[idx].seeds.extend_from_slice(&[
            PlateSeed { x: 0.86 * sx, y: 1.02 * sy, weight: 1.14 },
            PlateSeed { x: 0.14 * sx, y: 1.02 * sy, weight: 1.08 },
        ]);
    }
    idx
}

fn add_south_plate(args: &mut BuildRegimePlatesArgs<'_>, ap: &mut RegimePlatesAddPlate, plan: &MediterraneanPlan) -> usize {
    let (sx, sy) = (args.span_x, args.span_y);
    let open_s = plan.has_strait_on(BasinEdge::South);
    let (vx, vy) = (args.rng.range(-0.20, 0.20), args.rng.range(0.38, 0.58));
    let cx = if open_s { 0.74 * sx } else { args.rng.range(0.42, 0.58) * sx };
    let idx = ap.add_plate(args, PlateSpec {
        cx, cy: 0.10 * sy, crust_kind: Continental, vx, vy, weight: 1.08,
        sub_seed_spread: 0.18, tier: ContinentTier::Primary, hemisphere: 0,
    });
    if !open_s {
        ap.plates[idx].seeds.extend_from_slice(&[
            PlateSeed { x: 0.20 * sx, y: -0.02 * sy, weight: 1.14 },
            PlateSeed { x: 0.50 * sx, y: -0.04 * sy, weight: 1.18 },
            PlateSeed { x: 0.80 * sx, y: -0.02 * sy, weight: 1.14 },
        ]);
    } else {
        ap.plates[idx].seeds.extend_from_slice(&[
            PlateSeed { x: 0.88 * sx, y: -0.02 * sy, weight: 1.12 },
            PlateSeed { x: 0.12 * sx, y: -0.02 * sy, weight: 1.08 },
        ]);
    }
    idx
}

fn add_east_plate(args: &mut BuildRegimePlatesArgs<'_>, ap: &mut RegimePlatesAddPlate, plan: &MediterraneanPlan) -> usize {
    let (sx, sy) = (args.span_x, args.span_y);
    let open_e = plan.has_strait_on(BasinEdge::East);
    let (vx, vy) = (-args.rng.range(0.34, 0.54), args.rng.range(-0.18, 0.22));
    let cy = if open_e { 0.82 * sy } else { args.rng.range(0.42, 0.58) * sy };
    let idx = ap.add_plate(args, PlateSpec {
        cx: 0.91 * sx, cy, crust_kind: Continental, vx, vy, weight: 1.04,
        sub_seed_spread: 0.16, tier: ContinentTier::Secondary, hemisphere: 0,
    });
    if !open_e {
        ap.plates[idx].seeds.extend_from_slice(&[
            PlateSeed { x: 1.03 * sx, y: 0.24 * sy, weight: 1.16 },
            PlateSeed { x: 1.04 * sx, y: 0.50 * sy, weight: 1.20 },
            PlateSeed { x: 1.03 * sx, y: 0.76 * sy, weight: 1.16 },
        ]);
    } else {
        ap.plates[idx].seeds.push(PlateSeed { x: 1.03 * sx, y: 0.86 * sy, weight: 1.12 });
    }
    idx
}

fn add_west_plate(args: &mut BuildRegimePlatesArgs<'_>, ap: &mut RegimePlatesAddPlate, plan: &MediterraneanPlan) -> Option<usize> {
    let (sx, sy) = (args.span_x, args.span_y);
    let open_w = plan.has_strait_on(BasinEdge::West);
    if open_w && plan.archetype == MediterraneanArchetype::WideMouthGulf {
        return None;
    }
    let (vx, vy) = (args.rng.range(0.28, 0.48), args.rng.range(-0.18, 0.18));
    let cy = if open_w { 0.84 * sy } else { args.rng.range(0.42, 0.58) * sy };
    let idx = ap.add_plate(args, PlateSpec {
        cx: 0.08 * sx, cy, crust_kind: Continental, vx, vy, weight: if open_w { 0.94 } else { 1.05 },
        sub_seed_spread: 0.15, tier: ContinentTier::Secondary, hemisphere: 0,
    });
    if !open_w {
        ap.plates[idx].seeds.extend_from_slice(&[
            PlateSeed { x: -0.03 * sx, y: 0.24 * sy, weight: 1.14 },
            PlateSeed { x: -0.04 * sx, y: 0.50 * sy, weight: 1.18 },
            PlateSeed { x: -0.03 * sx, y: 0.76 * sy, weight: 1.14 },
        ]);
    } else {
        ap.plates[idx].seeds.push(PlateSeed { x: -0.02 * sx, y: 0.86 * sy, weight: 1.06 });
        ap.plates[idx].seeds.push(PlateSeed { x: -0.02 * sx, y: 0.14 * sy, weight: 1.04 });
    }
    Some(idx)
}

/// Seeds 2–3 oceanic basin plates directly over the planned sub-basins and any outer gateway bay.
fn add_basin_ocean_plates(
    args: &mut BuildRegimePlatesArgs<'_>,
    ap: &mut RegimePlatesAddPlate,
    plan: &MediterraneanPlan,
) {
    let (sx, sy) = (args.span_x, args.span_y);
    let is_rift = plan.archetype == MediterraneanArchetype::RiftTroughSea;
    let lobe_count = plan.lobes.len();
    let split = lobe_count / 2;

    let l0 = plan.lobes[0];
    let (vx0, vy0) = if is_rift {
        (-args.rng.range(0.32, 0.48), args.rng.range(0.28, 0.44))
    } else {
        (args.rng.range(0.18, 0.36), args.rng.range(0.36, 0.58))
    };
    let p_o1 = ap.add_plate(args, PlateSpec {
        cx: l0.cx * sx, cy: l0.cy * sy, crust_kind: Oceanic, vx: vx0, vy: vy0,
        weight: 0.94, sub_seed_spread: 0.12, tier: ContinentTier::None, hemisphere: 0,
    });
    for lobe in plan.lobes.iter().take(split.max(1)).skip(1) {
        ap.plates[p_o1].seeds.push(PlateSeed { x: lobe.cx * sx, y: lobe.cy * sy, weight: 0.86 });
    }

    let l1 = plan.lobes[split.min(lobe_count - 1)];
    let (vx1, vy1) = if is_rift {
        (args.rng.range(0.32, 0.48), -args.rng.range(0.28, 0.44))
    } else {
        (-args.rng.range(0.18, 0.38), args.rng.range(0.34, 0.56))
    };
    let p_o2 = ap.add_plate(args, PlateSpec {
        cx: l1.cx * sx, cy: l1.cy * sy, crust_kind: Oceanic, vx: vx1, vy: vy1,
        weight: 0.94, sub_seed_spread: 0.12, tier: ContinentTier::None, hemisphere: 0,
    });
    for lobe in plan.lobes.iter().skip(split + 1) {
        ap.plates[p_o2].seeds.push(PlateSeed { x: lobe.cx * sx, y: lobe.cy * sy, weight: 0.84 });
    }
    if is_rift {
        ap.divergent_pairs.insert(pair_key(ap.plates[p_o1].id, ap.plates[p_o2].id));
    }

    // Add a gateway ocean plate anchored at the primary strait mouth when open to the map edge
    if let Some(strait) = plan.straits.first() {
        let (vx, vy) = (args.rng.range(-0.28, 0.28), args.rng.range(-0.28, 0.28));
        let p_gate = ap.add_plate(args, PlateSpec {
            cx: clamp(strait.mouth_u, 0.02, 0.98) * sx,
            cy: clamp(strait.mouth_v, 0.02, 0.98) * sy,
            crust_kind: Oceanic,
            vx,
            vy,
            weight: if plan.archetype == MediterraneanArchetype::WideMouthGulf { 1.04 } else { 0.84 },
            sub_seed_spread: 0.11,
            tier: ContinentTier::None,
            hemisphere: 0,
        });
        if let Some(&wp) = strait.waypoints.get(1) {
            ap.plates[p_gate].seeds.push(PlateSeed { x: wp[0] * sx, y: wp[1] * sy, weight: 0.78 });
        }
    }
}

/// Builds the full `mediterranean` / `inland-sea` tectonic plate system and stores the plan.
pub fn add_mediterranean_plates(args: &mut BuildRegimePlatesArgs<'_>, ap: &mut RegimePlatesAddPlate) {
    let plan = build_mediterranean_plan(args.span_x, args.span_y, args.rng);
    let _p_n = add_north_plate(args, ap, &plan);
    let _p_s = add_south_plate(args, ap, &plan);
    let _p_e = add_east_plate(args, ap, &plan);
    let _p_w = add_west_plate(args, ap, &plan);
    add_basin_ocean_plates(args, ap, &plan);
    ap.mediterranean_plan = Some(plan);
}
