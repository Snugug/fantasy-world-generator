//! Port of packages/generator/src/city/peri-urban/build-peri-urban-belt.ts.

use super::build_peri_urban_belt_args::PeriUrbanBelt;
use crate::core::{Biome, CityBuildingFootprint, CityLandmarkFeature, CityPeriUrbanBelt, Prng};
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::street_networks::StreetNetworkResult;
use crate::gen::city::walls_and_water::WallsAndWaterResult;

/// Generates an organic, contiguous medieval/early-modern cadastral patchwork of fields, strips,
/// paddies, terraces, orchards, pastures, gardens, hedgerows/walls, and functional farm buildings
/// wrapping directly around a settlement's realized urban fringe, bounded naturally by roads,
/// rivers, rail corridors, and stations.
pub fn build_peri_urban_belt(
    ctx: &CitySiteContext,
    streets: &StreetNetworkResult,
    walls_water: &WallsAndWaterResult,
    landmarks: &[CityLandmarkFeature],
    buildings: &[CityBuildingFootprint],
    rng: &mut Prng,
) -> Option<CityPeriUrbanBelt> {
    let mut belt = PeriUrbanBelt::for_site(ctx, streets, walls_water, landmarks, buildings, rng);
    if matches!(belt.biome, Biome::Ice | Biome::Ocean | Biome::Lake) {
        return None;
    }
    belt.survey_site_and_corridors();
    belt.seed_parcels_and_plan_crops();
    belt.populate_orchard_canopies_part();
    belt.clip_cells_and_reserve_special_uses();
    belt.cluster_a_polys_part();
    belt.lay_out_intramural_plots_part();
    belt.populate_all_parcels();
    belt.emit_peri_urban_haul_lanes();
    if belt.ground_areas.is_empty() && belt.peri_buildings.is_empty() {
        return None;
    }
    let bounds = belt.bounds_part();
    if !bounds[0].is_finite() {
        return None;
    }
    Some(CityPeriUrbanBelt {
        regime: belt.regime,
        bounds_meters: bounds,
        ground_areas: belt.ground_areas,
        water_lines: belt.water_lines,
        enclosures: belt.enclosures,
        buildings: belt.peri_buildings,
        streets: if belt.haul_streets.is_empty() { None } else { Some(belt.haul_streets) },
    })
}
