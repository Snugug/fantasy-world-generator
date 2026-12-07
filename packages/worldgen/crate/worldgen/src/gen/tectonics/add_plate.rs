//! Port of packages/generator/src/tectonics/add-plate.ts.
//!
//! The part's locals (`usedNames`, `plates`, `hotspots`, `divergentPairs`, `riftAxis`, `flipX`,
//! `flipY`) are the fields of [`RegimePlatesAddPlate`]; the `addPlate` closure is its method.

use super::build_regime_plates_args::BuildRegimePlatesArgs;
use super::build_warp_grid::{generate_plate_name, ContinentTier, Hotspot, InternalPlate, PlateSeed, RiftAxis};
use crate::core::TectonicCrustKind;
use fmg_js::math::{cos, sin};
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
    pub flip_x: bool,
    pub flip_y: bool,
}

/// Part of `buildRegimePlates`: `usedNames`, `plates`, `hotspots`, `divergentPairs`, `riftAxis`, `flipX` and what goes with them.
pub fn regime_plates_add_plate(args: &mut BuildRegimePlatesArgs<'_>) -> RegimePlatesAddPlate {
    let flip_x = args.rng.next() < 0.5;
    let flip_y = args.rng.next() < 0.5;
    RegimePlatesAddPlate {
        used_names: FxHashSet::default(),
        plates: Vec::new(),
        hotspots: Vec::new(),
        divergent_pairs: FxHashSet::default(),
        rift_axis: None,
        flip_x,
        flip_y,
    }
}

/// `tier` default of `addPlate`: `crustKind === 'continental' ? 'secondary' : 'none'`.
pub fn default_tier(crust_kind: TectonicCrustKind) -> ContinentTier {
    if crust_kind == TectonicCrustKind::Continental {
        ContinentTier::Secondary
    } else {
        ContinentTier::None
    }
}

impl RegimePlatesAddPlate {
    /// `addPlate(cx, cy, crustKind, vx, vy, weight = 1.0, subSeedSpread = 0.22, tier, hemisphere = 0)`;
    /// returns the new plate's index in `plates`.
    #[allow(clippy::too_many_arguments)]
    pub fn add_plate(
        &mut self,
        args: &mut BuildRegimePlatesArgs<'_>,
        cx: f64,
        cy: f64,
        crust_kind: TectonicCrustKind,
        vx: f64,
        vy: f64,
        weight: f64,
        sub_seed_spread: f64,
        tier: ContinentTier,
        hemisphere: i8,
    ) -> usize {
        let r = args.r;
        let rng = &mut *args.rng;
        let id = self.plates.len() as u32 + 1;
        let strike = rng.range(0.0, PI);
        let cos_s = cos(strike);
        let sin_s = sin(strike);
        let mut seeds: Vec<PlateSeed> = vec![PlateSeed { x: cx, y: cy, weight }];
        let half_span = rng.range(sub_seed_spread * 0.55, sub_seed_spread);
        seeds.push(PlateSeed {
            x: cx + cos_s * half_span * r * 0.65,
            y: cy + sin_s * half_span,
            weight: weight * rng.range(0.9, 1.08),
        });
        seeds.push(PlateSeed {
            x: cx - cos_s * half_span * r * 0.65,
            y: cy - sin_s * half_span,
            weight: weight * rng.range(0.9, 1.08),
        });
        if rng.next() < 0.5 {
            let sign = if rng.next() < 0.5 { 1.0 } else { -1.0 };
            let perp = strike + sign * rng.range(1.1, 2.0);
            let rad = rng.range(sub_seed_spread * 0.35, sub_seed_spread * 0.7);
            seeds.push(PlateSeed {
                x: cx + cos(perp) * rad * r * 0.6,
                y: cy + sin(perp) * rad,
                weight: weight * rng.range(0.86, 1.04),
            });
        }

        let name = generate_plate_name(rng, crust_kind, &mut self.used_names);
        let omega = rng.range(-0.14, 0.14);
        let pivot_x = cx + rng.range(-0.2, 0.2) * r;
        let pivot_y = cy + rng.range(-0.2, 0.2);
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
