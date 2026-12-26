//! Plate layouts for the `old-world` tectonic regime (#57).
//!
//! Builds an open-boundary continental seaboard in canonical `(u, v)` space
//! (before random `flip_x` / `flip_y` orientation) across four distinct coastal
//! macro-geometries so seeds vary organically instead of repeating one silhouette:
//! - `Seaboard`: sweeping passive-margin coastline (Sword Coast / Atlantic Europe style).
//! - `Cape`: broad central continental peninsula projecting westward between two coastal seas.
//! - `OffsetBight`: unbroken continental flank paired with one asymmetric coastal bight.
//! - `InnerSea`: twin continental arms enclosing an inner Afro-Eurasian / Mediterranean sea.
//!
//! In every style, three converging continental plates continuously own the anchored
//! eastern border (`u → 1`) with zero oceanic intrusion onto the anchored edge, while
//! leaving ~50–60% open western sea for offshore islands and Greek-style island chains.

use super::add_plate::{pair_key, RegimePlatesAddPlate, PlateSpec};
use super::build_regime_plates::BuildRegimePlatesArgs;
use super::build_warp_grid::{clamp, ContinentTier, PlateSeed};
use crate::core::TectonicCrustKind::{Continental, Oceanic};

#[derive(Clone, Copy, PartialEq, Eq)]
enum OldWorldCoastStyle {
    Seaboard,
    Cape,
    OffsetBight,
    InnerSea,
}

struct OldWorldContPlates {
    north: usize,
    south: usize,
    bay_v: Option<f64>,
    bay_u: f64,
}

fn pick_coast_style(roll: f64) -> OldWorldCoastStyle {
    if roll < 0.30 {
        OldWorldCoastStyle::Seaboard
    } else if roll < 0.58 {
        OldWorldCoastStyle::Cape
    } else if roll < 0.82 {
        OldWorldCoastStyle::OffsetBight
    } else {
        OldWorldCoastStyle::InnerSea
    }
}

/// Coastal reach targets `(north_u, mid_u, south_u, bay_v, bay_u)` for each macro-geometry.
/// Smaller `u` reaches farther west into the ocean; larger `u` steps back to form a coastal sea.
fn style_profile(args: &mut BuildRegimePlatesArgs<'_>, style: OldWorldCoastStyle) -> (f64, f64, f64, Option<f64>, f64) {
    match style {
        OldWorldCoastStyle::Seaboard => {
            let tilt = args.rng.range(-0.09, 0.09);
            let base = args.rng.range(0.54, 0.62);
            (
                clamp(base - tilt, 0.46, 0.70),
                clamp(base + args.rng.range(-0.05, 0.05), 0.48, 0.66),
                clamp(base + tilt, 0.46, 0.70),
                None,
                0.0,
            )
        }
        OldWorldCoastStyle::Cape => {
            let cape_u = args.rng.range(0.35, 0.44);
            let n_u = args.rng.range(0.56, 0.64);
            let s_u = args.rng.range(0.56, 0.64);
            (n_u, cape_u, s_u, None, 0.0)
        }
        OldWorldCoastStyle::OffsetBight => {
            // Bight sits in the southern third (random `flip_y` mirrors it north ~50% of seeds).
            let n_u = args.rng.range(0.45, 0.54);
            let m_u = args.rng.range(0.48, 0.58);
            let s_u = args.rng.range(0.58, 0.66);
            let bay_v = args.rng.range(0.24, 0.34);
            let bay_u = args.rng.range(0.58, 0.68);
            (n_u, m_u, s_u, Some(bay_v), bay_u)
        }
        OldWorldCoastStyle::InnerSea => {
            let n_u = args.rng.range(0.44, 0.54);
            let s_u = args.rng.range(0.44, 0.54);
            let bay_v = 0.50 + args.rng.range(-0.08, 0.08);
            let bay_u = args.rng.range(0.62, 0.72);
            (n_u, 0.90, s_u, Some(bay_v), bay_u)
        }
    }
}

/// Adds the three converging continental plates continuously anchored along `u → 1`.
fn add_continental_plates(
    args: &mut BuildRegimePlatesArgs<'_>,
    ap: &mut RegimePlatesAddPlate,
    style: OldWorldCoastStyle,
) -> OldWorldContPlates {
    let (sx, sy) = (args.span_x, args.span_y);
    let (n_reach, m_reach, s_reach, bay_v, bay_u) = style_profile(args, style);

    let (vx, vy) = (args.rng.range(-0.14, 0.14), -args.rng.range(0.38, 0.58));
    let p_n = ap.add_plate(args, PlateSpec {
        cx: (n_reach + 0.22).min(0.88) * sx, cy: 0.80 * sy, crust_kind: Continental, vx, vy, weight: 1.06,
        sub_seed_spread: 0.17, tier: ContinentTier::Primary, hemisphere: 0,
    });
    ap.plates[p_n].seeds.extend_from_slice(&[
        PlateSeed { x: 1.03 * sx, y: 0.92 * sy, weight: 1.24 },
        PlateSeed { x: 1.03 * sx, y: 0.72 * sy, weight: 1.18 },
        PlateSeed { x: (n_reach + 0.14).min(0.84) * sx, y: 1.03 * sy, weight: 1.08 },
        PlateSeed { x: n_reach * sx, y: 0.78 * sy, weight: 0.86 },
    ]);

    let (vx, vy) = (args.rng.range(-0.14, 0.14), args.rng.range(0.42, 0.62));
    let p_s = ap.add_plate(args, PlateSpec {
        cx: (s_reach + 0.22).min(0.88) * sx, cy: 0.20 * sy, crust_kind: Continental, vx, vy, weight: 1.04,
        sub_seed_spread: 0.17, tier: ContinentTier::Secondary, hemisphere: 0,
    });
    ap.plates[p_s].seeds.extend_from_slice(&[
        PlateSeed { x: 1.03 * sx, y: 0.08 * sy, weight: 1.24 },
        PlateSeed { x: 1.03 * sx, y: 0.28 * sy, weight: 1.18 },
        PlateSeed { x: (s_reach + 0.14).min(0.84) * sx, y: -0.03 * sy, weight: 1.08 },
        PlateSeed { x: s_reach * sx, y: 0.22 * sy, weight: 0.84 },
    ]);

    let mid_v = match style {
        OldWorldCoastStyle::Cape => 0.50 + args.rng.range(-0.08, 0.08),
        OldWorldCoastStyle::OffsetBight => 0.58 + args.rng.range(-0.05, 0.05),
        _ => 0.50 + args.rng.range(-0.06, 0.06),
    };
    let mid_u = if style == OldWorldCoastStyle::InnerSea { 0.95 } else { (m_reach + 0.24).min(0.90) };
    let (vx, vy) = (-args.rng.range(0.24, 0.42), args.rng.range(0.16, 0.34));
    let p_m = ap.add_plate(args, PlateSpec {
        cx: mid_u * sx, cy: mid_v * sy, crust_kind: Continental, vx, vy, weight: 1.10, sub_seed_spread: 0.16,
        tier: ContinentTier::Secondary, hemisphere: 0,
    });
    ap.plates[p_m].seeds.extend_from_slice(&[
        PlateSeed { x: 1.06 * sx, y: 0.50 * sy, weight: 1.26 },
        PlateSeed { x: 1.04 * sx, y: 0.64 * sy, weight: 1.16 },
        PlateSeed { x: 1.04 * sx, y: 0.36 * sy, weight: 1.16 },
    ]);
    if style != OldWorldCoastStyle::InnerSea {
        let tip_w = if style == OldWorldCoastStyle::Cape { 0.94 } else { 0.84 };
        ap.plates[p_m].seeds.push(PlateSeed { x: m_reach * sx, y: mid_v * sy, weight: tip_w });
    }

    OldWorldContPlates { north: p_n, south: p_s, bay_v, bay_u }
}

/// Adds the western open-ocean plates and any coastal-sea / inner-sea oceanic basin.
fn add_oceanic_plates(
    args: &mut BuildRegimePlatesArgs<'_>,
    ap: &mut RegimePlatesAddPlate,
    style: OldWorldCoastStyle,
    cont: &OldWorldContPlates,
) {
    let (sx, sy) = (args.span_x, args.span_y);

    // Passive northern Atlantic margin + active central/southern oceanic plates driving coastal
    // subduction volcanism & Aegean/Hellenic-style volcanic arcs.
    let (vx, vy) = (-args.rng.range(0.50, 0.76), args.rng.range(-0.14, 0.14));
    let p_wn = ap.add_plate(args, PlateSpec {
        cx: 0.10 * sx, cy: 0.80 * sy, crust_kind: Oceanic, vx, vy, weight: 1.12, sub_seed_spread: 0.18,
        tier: ContinentTier::None, hemisphere: 0,
    });
    let (vx, vy) = (args.rng.range(0.42, 0.66), args.rng.range(-0.16, 0.16));
    let p_wm = ap.add_plate(args, PlateSpec {
        cx: 0.12 * sx, cy: 0.50 * sy, crust_kind: Oceanic, vx, vy, weight: 1.12, sub_seed_spread: 0.17,
        tier: ContinentTier::None, hemisphere: 0,
    });
    ap.plates[p_wm].seeds.extend_from_slice(&[
        PlateSeed { x: 0.24 * sx, y: 0.62 * sy, weight: 0.92 },
        PlateSeed { x: 0.24 * sx, y: 0.38 * sy, weight: 0.92 },
    ]);
    let (vx, vy) = (args.rng.range(0.32, 0.56), args.rng.range(0.10, 0.24));
    let _p_ws = ap.add_plate(args, PlateSpec {
        cx: 0.10 * sx, cy: 0.20 * sy, crust_kind: Oceanic, vx, vy, weight: 1.12, sub_seed_spread: 0.18,
        tier: ContinentTier::None, hemisphere: 0,
    });

    // NW and SW corner ocean basins (wider on `Cape` so the peninsula projects into two coastal seas)
    let corner_u = if style == OldWorldCoastStyle::Cape { 0.30 } else { 0.26 };
    let corner_w = if style == OldWorldCoastStyle::Cape { 0.90 } else { 0.86 };
    let (vx, vy) = (-args.rng.range(0.26, 0.44), args.rng.range(0.16, 0.32));
    let p_nw = ap.add_plate(args, PlateSpec {
        cx: corner_u * sx, cy: 1.08 * sy, crust_kind: Oceanic, vx, vy, weight: corner_w, sub_seed_spread: 0.16,
        tier: ContinentTier::None, hemisphere: 0,
    });
    let (vx, vy) = (-args.rng.range(0.26, 0.44), -args.rng.range(0.16, 0.32));
    let p_sw = ap.add_plate(args, PlateSpec {
        cx: corner_u * sx, cy: -0.08 * sy, crust_kind: Oceanic, vx, vy, weight: corner_w, sub_seed_spread: 0.16,
        tier: ContinentTier::None, hemisphere: 0,
    });

    // Optional inner-sea / asymmetric bight oceanic plate (only for `InnerSea` and `OffsetBight`)
    if let Some(bv) = cont.bay_v {
        let (vx, vy) = (args.rng.range(0.32, 0.54), args.rng.range(0.14, 0.30));
        let p_bay = ap.add_plate(args, PlateSpec {
            cx: (cont.bay_u - 0.22).max(0.30) * sx, cy: bv * sy, crust_kind: Oceanic, vx, vy, weight: 0.88,
            sub_seed_spread: 0.13, tier: ContinentTier::None, hemisphere: 0,
        });
        ap.plates[p_bay].seeds.push(PlateSeed {
            x: cont.bay_u * sx,
            y: clamp(bv + args.rng.range(-0.04, 0.04), 0.18, 0.82) * sy,
            weight: 0.78,
        });
    }

    let (n_id, s_id) = (ap.plates[cont.north].id, ap.plates[cont.south].id);
    for (c_id, o_idx) in [(n_id, p_wn), (n_id, p_nw), (s_id, p_sw)] {
        ap.divergent_pairs.insert(pair_key(c_id, ap.plates[o_idx].id));
    }
}

/// Builds the full `old-world` tectonic plate system.
pub fn add_old_world_plates(args: &mut BuildRegimePlatesArgs<'_>, ap: &mut RegimePlatesAddPlate) {
    let style = pick_coast_style(args.rng.next_unit());
    let cont = add_continental_plates(args, ap, style);
    add_oceanic_plates(args, ap, style, &cont);
}
