//! Verification glue (not a port of a TS file): runs `build_peri_urban_belt` on street lines, walls,
//! landmarks and buildings dumped by `harness/peri-probe.ts`, so the belt can be checked before the
//! street and building ports land. Used by `src/bin/peri-probe.rs`.

use super::build_peri_urban_belt::build_peri_urban_belt;
use crate::core::{
    create_prng, derive_seed, CityBuildingFootprint, CityLandmarkFeature, CityPeriUrbanBelt, CityStreetTier, CityWallSegment,
    Settlement, WorldState,
};
use crate::gen::city::geom_helpers::Pt;
use crate::gen::city::site_context::{build_city_site_context, CityCaches};
use crate::gen::city::street_networks::{RawStreetLine, StreetNetworkResult};
use crate::gen::city::walls_and_water::WallsAndWaterResult;

#[allow(clippy::too_many_arguments)]
pub fn probe_peri_urban_belt(
    state: &WorldState,
    settlement: &Settlement,
    caches: &CityCaches,
    raw_lines: Vec<(CityStreetTier, Vec<Pt>, f64)>,
    walls: Vec<CityWallSegment>,
    landmarks: &[CityLandmarkFeature],
    buildings: &[CityBuildingFootprint],
) -> Option<CityPeriUrbanBelt> {
    let ctx = build_city_site_context(state, settlement, caches);
    let streets = StreetNetworkResult {
        streets: Vec::new(),
        raw_lines: raw_lines
            .into_iter()
            .map(|(tier, pts, width_m)| RawStreetLine { tier, pts, width_m, freight: None, rail_crossing: None, carries: None })
            .collect(),
        gate_points: Vec::new(),
        rail_anchor: None,
        net: None,
    };
    let walls_water = WallsAndWaterResult {
        walls,
        fort_nodes: Vec::new(),
        water_areas: Vec::new(),
        water_lines: Vec::new(),
        wall_radii: Vec::new(),
        water_area_rings: Vec::new(),
    };
    let mut rng = create_prng(derive_seed(settlement.city_seed as f64, "micro-geometry:peri-urban"));
    build_peri_urban_belt(&ctx, &streets, &walls_water, landmarks, buildings, &mut rng)
}
