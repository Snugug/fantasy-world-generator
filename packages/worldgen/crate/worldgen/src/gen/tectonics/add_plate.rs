//! The part's locals (`usedNames`, `plates`, `hotspots`, `divergentPairs`, `riftAxis`, `flipX`,
//! `flipY`) are the fields of [`RegimePlatesAddPlate`]; the `addPlate` closure is its method.

use super::build_regime_plates::BuildRegimePlatesArgs;
use super::build_warp_grid::{generate_plate_name, ContinentTier, Hotspot, InternalPlate, PlateSeed, RiftAxis};
use super::mediterranean_plan::MediterraneanPlan;
use crate::core::TectonicCrustKind;
use rustc_hash::FxHashSet;
use std::f64::consts::PI;

/// `pairKey(a, b)`.
#[inline]
pub fn pair_key(a: u32, b: u32) -> u32 {
    if a < b {
        a * 64 + b
    } else {
        b * 64 + a
    }
}

pub struct RegimePlatesAddPlate {
    pub used_names: FxHashSet<String>,
    pub plates: Vec<InternalPlate>,
    pub hotspots: Vec<Hotspot>,
    pub divergent_pairs: FxHashSet<u32>,
    pub rift_axis: Option<RiftAxis>,
    pub mediterranean_plan: Option<MediterraneanPlan>,
    pub flip_x: bool,
    pub flip_y: bool,
}

/// Initializes empty plate collections and random axis flip flags for a regime build.
pub fn regime_plates_add_plate(args: &mut BuildRegimePlatesArgs<'_>) -> RegimePlatesAddPlate {
    let flip_x = args.rng.next_unit() < 0.5;
    let flip_y = args.rng.next_unit() < 0.5;
    RegimePlatesAddPlate {
        used_names: FxHashSet::default(),
        plates: Vec::new(),
        hotspots: Vec::new(),
        divergent_pairs: FxHashSet::default(),
        rift_axis: None,
        mediterranean_plan: None,
        flip_x,
        flip_y,
    }
}

/// A plate to add: its centre and crust, its velocity, its weight, how far its sub-seeds spread, and
/// its continent tier and hemisphere.
#[derive(Clone, Copy)]
pub struct PlateSpec {
    pub cx: f64,
    pub cy: f64,
    pub crust_kind: TectonicCrustKind,
    pub vx: f64,
    pub vy: f64,
    pub weight: f64,
    pub sub_seed_spread: f64,
    pub tier: ContinentTier,
    pub hemisphere: i8,
}

impl RegimePlatesAddPlate {
    /// `addPlate(cx, cy, crustKind, vx, vy, weight = 1.0, subSeedSpread = 0.22, tier, hemisphere = 0)`;
    /// returns the new plate's index in `plates`.
    pub fn add_plate(&mut self, args: &mut BuildRegimePlatesArgs<'_>, plate: PlateSpec) -> usize {
        let PlateSpec { cx, cy, crust_kind, vx, vy, weight, sub_seed_spread, tier, hemisphere } = plate;
        let (span_x, span_y) = (args.span_x, args.span_y);
        let (main_x, main_y) = if span_x >= span_y { (span_x * 0.65, span_y) } else { (span_x, span_y * 0.65) };
        let (perp_x, perp_y) = if span_x >= span_y { (span_x * 0.6, span_y) } else { (span_x, span_y * 0.6) };
        let rng = &mut *args.rng;
        let id = self.plates.len() as u32 + 1;
        let strike = rng.range(0.0, PI);
        let cos_s = f64::cos(strike);
        let sin_s = f64::sin(strike);
        let mut seeds: Vec<PlateSeed> = vec![PlateSeed { x: cx, y: cy, weight }];
        let half_span = rng.range(sub_seed_spread * 0.55, sub_seed_spread);
        seeds.push(PlateSeed {
            x: cx + cos_s * half_span * main_x,
            y: cy + sin_s * half_span * main_y,
            weight: weight * rng.range(0.9, 1.08),
        });
        seeds.push(PlateSeed {
            x: cx - cos_s * half_span * main_x,
            y: cy - sin_s * half_span * main_y,
            weight: weight * rng.range(0.9, 1.08),
        });
        if rng.next_unit() < 0.5 {
            let sign = if rng.next_unit() < 0.5 { 1.0 } else { -1.0 };
            let perp = strike + sign * rng.range(1.1, 2.0);
            let rad = rng.range(sub_seed_spread * 0.35, sub_seed_spread * 0.7);
            seeds.push(PlateSeed {
                x: cx + f64::cos(perp) * rad * perp_x,
                y: cy + f64::sin(perp) * rad * perp_y,
                weight: weight * rng.range(0.86, 1.04),
            });
        }

        let name = generate_plate_name(rng, crust_kind, &mut self.used_names);
        let omega = rng.range(-0.14, 0.14);
        let pivot_x = cx + rng.range(-0.2, 0.2) * span_x;
        let pivot_y = cy + rng.range(-0.2, 0.2) * span_y;
        self.plates.push(InternalPlate {
            id,
            name,
            crust_kind,
            tier,
            hemisphere,
            cx,
            cy,
            seeds,
            vx,
            vy,
            omega,
            pivot_x,
            pivot_y,
        });
        self.plates.len() - 1
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::{create_prng, LandmassTemplate};

    #[test]
    fn sub_seed_spread_is_mirror_symmetric_between_landscape_and_portrait() {
        let r = 16.0 / 9.0;
        let mut saw_off_axis = false;
        for seed in 1..=64u32 {
            let mut rng_l = create_prng(seed);
            let mut args_l = BuildRegimePlatesArgs { template: LandmassTemplate::OldWorld, span_x: r, span_y: 1.0, rng: &mut rng_l };
            let mut ap_l = regime_plates_add_plate(&mut args_l);
            ap_l.add_plate(&mut args_l, PlateSpec {
                cx: 0.5 * r, cy: 0.5, crust_kind: TectonicCrustKind::Continental, vx: 0.1, vy: 0.0, weight: 1.0,
                sub_seed_spread: 0.22, tier: ContinentTier::Primary, hemisphere: 0,
            });

            let mut rng_p = create_prng(seed);
            let mut args_p = BuildRegimePlatesArgs { template: LandmassTemplate::OldWorld, span_x: 1.0, span_y: r, rng: &mut rng_p };
            let mut ap_p = regime_plates_add_plate(&mut args_p);
            ap_p.add_plate(&mut args_p, PlateSpec {
                cx: 0.5, cy: 0.5 * r, crust_kind: TectonicCrustKind::Continental, vx: 0.0, vy: 0.1, weight: 1.0,
                sub_seed_spread: 0.22, tier: ContinentTier::Primary, hemisphere: 0,
            });

            let (pl, pp) = (&ap_l.plates[0], &ap_p.plates[0]);
            assert_eq!(pl.seeds.len(), pp.seeds.len());
            for i in 1..=2 {
                let (dxl, dyl) = (pl.seeds[i].x - pl.cx, pl.seeds[i].y - pl.cy);
                let (dxp, dyp) = (pp.seeds[i].x - pp.cx, pp.seeds[i].y - pp.cy);
                assert!((dxl - dxp * (r * 0.65)).abs() < 1e-12, "seed {seed} spine {i} x");
                assert!((dyp - dyl * (r * 0.65)).abs() < 1e-12, "seed {seed} spine {i} y");
            }
            if pl.seeds.len() == 4 {
                saw_off_axis = true;
                let (dxl, dyl) = (pl.seeds[3].x - pl.cx, pl.seeds[3].y - pl.cy);
                let (dxp, dyp) = (pp.seeds[3].x - pp.cx, pp.seeds[3].y - pp.cy);
                assert!((dxl - dxp * (r * 0.6)).abs() < 1e-12, "seed {seed} perp x");
                assert!((dyp - dyl * (r * 0.6)).abs() < 1e-12, "seed {seed} perp y");
            }
        }
        assert!(saw_off_axis, "expected at least one plate with an off-axis sub-seed");
    }
}
