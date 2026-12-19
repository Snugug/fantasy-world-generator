//! Build regime plates (`RegimePlates`, `build_regime_plates`) for tectonics.

use super::add_plate::regime_plates_add_plate;
use super::build_regime_plates_args::BuildRegimePlatesArgs;
use super::build_warp_grid::{Hotspot, InternalPlate, RiftAxis};
use super::hs_count::regime_plates_hs_count;
use super::seed_hotspots::regime_plates_seed_hotspots;
use crate::core::{LandmassTemplate, Prng};
use rustc_hash::FxHashSet;

pub struct RegimePlates {
    pub plates: Vec<InternalPlate>,
    pub hotspots: Vec<Hotspot>,
    pub flip_x: bool,
    pub flip_y: bool,
    pub divergent_pairs: FxHashSet<u32>,
    pub rift_axis: Option<RiftAxis>,
}

pub fn build_regime_plates(template: LandmassTemplate, r: f64, rng: &mut Prng) -> RegimePlates {
    let mut args = BuildRegimePlatesArgs { template, r, rng };
    let mut ap = regime_plates_add_plate(&mut args);
    let hs_count = regime_plates_hs_count(&mut args, &mut ap);
    regime_plates_seed_hotspots(&mut args, &mut ap, hs_count);
    RegimePlates {
        plates: ap.plates,
        hotspots: ap.hotspots,
        flip_x: ap.flip_x,
        flip_y: ap.flip_y,
        divergent_pairs: ap.divergent_pairs,
        rift_axis: ap.rift_axis,
    }
}
