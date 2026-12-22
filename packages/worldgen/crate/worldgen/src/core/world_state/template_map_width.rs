//! Implements `default_map_width_km_for_template` for world state.

use super::compute_world_bounds::LandmassTemplate;

/// Automatic physical map width (km) for each landmass template, calibrated to the
/// cartographic scale of the geography it represents (from a 400 km coral atoll up to
/// a 9,600 km Pangea supercontinent).
pub fn default_map_width_km_for_template(template: LandmassTemplate) -> f64 {
    match template {
        LandmassTemplate::Pangea => 9_600.0,
        LandmassTemplate::Continents | LandmassTemplate::Continent => 6_400.0,
        LandmassTemplate::Fractious => 4_800.0,
        LandmassTemplate::Shattered => 4_000.0,
        LandmassTemplate::Mediterranean | LandmassTemplate::InlandSea => 3_600.0,
        LandmassTemplate::OldWorld => 2_800.0,
        LandmassTemplate::Archipelago => 2_400.0,
        LandmassTemplate::Taklamakan => 2_200.0,
        LandmassTemplate::Peninsula | LandmassTemplate::Isthmus => 1_800.0,
        LandmassTemplate::HighIsland => 1_000.0,
        LandmassTemplate::LowIsland => 900.0,
        LandmassTemplate::Volcano => 600.0,
        LandmassTemplate::Atoll => 400.0,
    }
}
