//! Plate layouts for the `fractious` tectonic regime and shared geometry helpers.

use super::add_plate::{pair_key, RegimePlatesAddPlate, PlateSpec};
use super::build_regime_plates::BuildRegimePlatesArgs;
use super::build_warp_grid::ContinentTier;
use crate::core::TectonicCrustKind::{Continental, Oceanic};
use std::f64::consts::PI;

/// Length of `(dx, dy)`, or `d` when it is zero.
#[inline]
pub(super) fn hypot_or(dx: f64, dy: f64, d: f64) -> f64 {
    let h = crate::math::len2(dx, dy);
    if h == 0.0 || h.is_nan() {
        d
    } else {
        h
    }
}

/// The six continental plates of `fractious`, each drifting its own way; alternate pairs diverge.
fn add_fractious_continents(args: &mut BuildRegimePlatesArgs<'_>, ap: &mut RegimePlatesAddPlate) {
    let (sx, sy) = (args.span_x, args.span_y);
    let cont_specs: [[f64; 2]; 6] = [[0.14, 0.78], [0.54, 0.84], [0.92, 0.70], [0.18, 0.22], [0.58, 0.18], [0.92, 0.24]];
    let mut cont_plates: Vec<usize> = Vec::new();
    for [bx, by] in cont_specs {
        let rng = &mut *args.rng;
        let px = (bx + rng.range(-0.08, 0.08)) * sx;
        let py = (by + rng.range(-0.08, 0.08)) * sy;
        let ang = rng.range(0.0, PI * 2.0);
        let spd = rng.range(0.45, 0.82);
        let w = rng.range(0.92, 1.12);
        cont_plates.push(ap.add_plate(args, PlateSpec {
            cx: px, cy: py, crust_kind: Continental, vx: f64::cos(ang) * spd, vy: f64::sin(ang) * spd, weight: w,
            sub_seed_spread: 0.18, tier: ContinentTier::Secondary, hemisphere: 0,
        }));
    }
    for i in 0..cont_plates.len() {
        for j in i + 1..cont_plates.len() {
            if (i + j) % 2 == 1 {
                let k = pair_key(ap.plates[cont_plates[i]].id, ap.plates[cont_plates[j]].id);
                ap.divergent_pairs.insert(k);
            }
        }
    }
}

/// fractious: active tectonic mosaic across open borders
pub(super) fn add_fractious_plates(args: &mut BuildRegimePlatesArgs<'_>, ap: &mut RegimePlatesAddPlate) {
    let (sx, sy) = (args.span_x, args.span_y);
    add_fractious_continents(args, ap);
    let (y, vx, vy) = ((0.50 + args.rng.range(-0.08, 0.08)) * sy, args.rng.range(-0.45, 0.45), args.rng.range(-0.45, 0.45));
    ap.add_plate(args, PlateSpec {
        cx: 0.36 * sx, cy: y, crust_kind: Oceanic, vx, vy, weight: 0.88, sub_seed_spread: 0.20,
        tier: ContinentTier::None, hemisphere: 0,
    });
    let (y, vx, vy) = ((0.48 + args.rng.range(-0.08, 0.08)) * sy, args.rng.range(-0.45, 0.45), args.rng.range(-0.45, 0.45));
    ap.add_plate(args, PlateSpec {
        cx: 0.74 * sx, cy: y, crust_kind: Oceanic, vx, vy, weight: 0.86, sub_seed_spread: 0.20,
        tier: ContinentTier::None, hemisphere: 0,
    });
    let (vx, vy) = (args.rng.range(0.55, 0.82), args.rng.range(-0.2, 0.2));
    ap.add_plate(args, PlateSpec {
        cx: -0.08 * sx, cy: 0.50 * sy, crust_kind: Oceanic, vx, vy, weight: 0.94, sub_seed_spread: 0.22,
        tier: ContinentTier::None, hemisphere: 0,
    });
    let (vx, vy) = (-args.rng.range(0.55, 0.82), args.rng.range(-0.2, 0.2));
    ap.add_plate(args, PlateSpec {
        cx: 1.08 * sx, cy: 0.50 * sy, crust_kind: Oceanic, vx, vy, weight: 0.94, sub_seed_spread: 0.22,
        tier: ContinentTier::None, hemisphere: 0,
    });
    let (vx, vy) = (args.rng.range(-0.2, 0.2), args.rng.range(0.05, 0.2));
    ap.add_plate(args, PlateSpec {
        cx: 0.50 * sx, cy: 1.16 * sy, crust_kind: Oceanic, vx, vy, weight: 0.88, sub_seed_spread: 0.22,
        tier: ContinentTier::None, hemisphere: 0,
    });
    let (vx, vy) = (args.rng.range(-0.2, 0.2), -args.rng.range(0.05, 0.2));
    ap.add_plate(args, PlateSpec {
        cx: 0.50 * sx, cy: -0.16 * sy, crust_kind: Oceanic, vx, vy, weight: 0.88, sub_seed_spread: 0.22,
        tier: ContinentTier::None, hemisphere: 0,
    });
}
