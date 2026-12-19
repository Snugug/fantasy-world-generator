//! Port of packages/generator/src/tectonics/hs-count.ts.

use super::add_plate::RegimePlatesAddPlate;
use super::build_regime_plates_args::BuildRegimePlatesArgs;
use super::continents_plates::add_continents_plates;
use super::pangea_plates::add_pangea_plates;
use super::regime_plate_layouts::{add_fractious_plates, add_old_world_plates, add_shattered_plates};
use crate::core::LandmassTemplate as T;

/// Part of `buildRegimePlates`: `hsCount`.
pub fn regime_plates_hs_count(args: &mut BuildRegimePlatesArgs<'_>, ap: &mut RegimePlatesAddPlate) -> u32 {
    let template = args.template;
    if template == T::Continents || template == T::Continent {
        add_continents_plates(args, ap);
    } else if template == T::Pangea {
        add_pangea_plates(args, ap);
    } else if template == T::OldWorld {
        add_old_world_plates(args, ap);
    } else if template == T::Shattered {
        add_shattered_plates(args, ap);
    } else {
        add_fractious_plates(args, ap);
    }
    // Mantle hotspots (1-3 stationary plumes whose trails align with overriding plate drift)
    args.rng.int(1.0, 3.0) as u32
}
