//! Tectonic regime plate layout and mantle hotspot seeding.

use super::add_plate::{regime_plates_add_plate, RegimePlatesAddPlate};
use super::archipelago_plates::add_archipelago_plates;
use super::build_warp_grid::{Hotspot, InternalPlate, RiftAxis};
use super::continents_plates::add_continents_plates;
use super::mediterranean_plan::MediterraneanPlan;
use super::mediterranean_plates::add_mediterranean_plates;
use super::old_world_plates::add_old_world_plates;
use super::pangea_plates::add_pangea_plates;
use super::regime_plate_layouts::add_fractious_plates;
use super::shattered_plates::add_shattered_plates;
use super::volcano_plates::{add_volcano_plates, VolcanoRegime};
use crate::core::{LandmassTemplate as T, LandmassTemplate, Prng};
use rustc_hash::FxHashSet;

/// Parameters for constructing a tectonic regime's plate layout.
pub struct BuildRegimePlatesArgs<'a> {
    pub template: LandmassTemplate,
    pub span_x: f64,
    pub span_y: f64,
    pub rng: &'a mut Prng,
}

/// Generated plate configuration, mantle hotspots, axis flips, and divergent pairs for a template.
pub struct RegimePlates {
    pub plates: Vec<InternalPlate>,
    pub hotspots: Vec<Hotspot>,
    pub flip_x: bool,
    pub flip_y: bool,
    pub divergent_pairs: FxHashSet<u32>,
    pub rift_axis: Option<RiftAxis>,
    pub mediterranean_plan: Option<MediterraneanPlan>,
    pub volcano_regime: Option<VolcanoRegime>,
}

/// Populates plates for the active landmass template and draws the mantle hotspot count (1–3).
fn populate_regime_plates(
    args: &mut BuildRegimePlatesArgs<'_>,
    ap: &mut RegimePlatesAddPlate,
) -> (u32, Option<VolcanoRegime>) {
    let template = args.template;
    if template == T::Volcano {
        let reg = add_volcano_plates(args, ap);
        return (0, Some(reg));
    }
    if template == T::Continents || template == T::Continent {
        add_continents_plates(args, ap);
    } else if template == T::Pangea {
        add_pangea_plates(args, ap);
    } else if template == T::OldWorld {
        add_old_world_plates(args, ap);
    } else if template == T::Archipelago {
        add_archipelago_plates(args, ap);
        return (0, None);
    } else if template == T::Mediterranean || template == T::InlandSea {
        add_mediterranean_plates(args, ap);
    } else if template == T::Shattered {
        add_shattered_plates(args, ap);
    } else {
        add_fractious_plates(args, ap);
    }
    // Mantle hotspots (1-3 stationary plumes whose trails align with overriding plate drift)
    (args.rng.int(1.0, 3.0) as u32, None)
}

/// Seeds `hs_count` stationary mantle hotspots across the map interior.
fn seed_hotspots(args: &mut BuildRegimePlatesArgs<'_>, ap: &mut RegimePlatesAddPlate, hs_count: u32) {
    let (span_x, span_y) = (args.span_x, args.span_y);
    let rng = &mut *args.rng;
    for _ in 0..hs_count {
        let x = rng.range(0.20, 0.80) * span_x;
        let y = rng.range(0.20, 0.80) * span_y;
        let strength = rng.range(0.72, 1.05);
        let trail_len = rng.range(0.14, 0.25);
        ap.hotspots.push(Hotspot { x, y, strength, trail_len, plate_idx: 0 });
    }
}

/// Builds the tectonic plates, rift metadata, and mantle hotspots for `template`.
pub fn build_regime_plates(template: LandmassTemplate, span_x: f64, span_y: f64, rng: &mut Prng) -> RegimePlates {
    let mut args = BuildRegimePlatesArgs { template, span_x, span_y, rng };
    let mut ap = regime_plates_add_plate(&mut args);
    let (hs_count, volcano_regime) = populate_regime_plates(&mut args, &mut ap);
    seed_hotspots(&mut args, &mut ap, hs_count);
    RegimePlates {
        plates: ap.plates,
        hotspots: ap.hotspots,
        flip_x: ap.flip_x,
        flip_y: ap.flip_y,
        divergent_pairs: ap.divergent_pairs,
        rift_axis: ap.rift_axis,
        mediterranean_plan: ap.mediterranean_plan,
        volcano_regime,
    }
}
