//! Synthesize city (`CityStage`, `CityFabric`, `synthesize_settlement_geometry`, `synthesize_settlement_geometry_upto`) for city.

use super::buildings::generate_city_buildings;
use super::city_labels_and_bounds::{feature_bounds_meters, micro_labels};
use super::geom_helpers::CircleOccupancyGrid;
use super::landmarks::place_city_landmarks;
use super::peri_urban::build_peri_urban_belt;
use super::site_context::{build_city_site_context, CityCaches, CitySiteContext};
use super::street_networks::{generate_street_network, StreetNetworkResult};
use super::style_profiles::{city_style_profiles, CityStyleProfile};
use super::walls_and_water::{generate_walls_and_water, WallsAndWaterResult};
use super::wards_and_blocks::{
    append_arboreal_canopy_crowns, build_realized_urban_pad, enforce_outer_sprawl_outside_walls, partition_city_wards,
    WardPartitionResult,
};
use crate::core::{
    create_prng, derive_seed, encode_meter_ring, ArchitecturalStyle, CityBuildingFootprint, CityGroundArea, CityGroundKind,
    CityLandmarkFeature, Prng, RealizedSettlementGeometry, Settlement, WorldState,
};

/// Lazily and deterministically synthesizes street-level geometry (`z10..z20`) for a settlement
/// in quantized local tangent-plane meters (`Int16` at `0.25 m` resolution). `caches` holds the
/// per-world state the TS keeps in module-level caches; use one per world.
pub fn synthesize_settlement_geometry(
    state: &WorldState,
    settlement: &Settlement,
    caches: &CityCaches,
) -> RealizedSettlementGeometry {
    synthesize_settlement_geometry_upto(state, settlement, caches, CityStage::All)
}

/// Debugging aid for the port (not in the TS): the last synthesis step to run. Later steps are
/// skipped (their outputs left empty), so the fields of the steps that ran can be compared with
/// the reference while later modules are unfinished (`fmg-cli city --upto <step>`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum CityStage {
    Ctx,
    Wards,
    Streets,
    Walls,
    Landmarks,
    Connect,
    Buildings,
    Canopy,
    Pad,
    All,
}

impl CityStage {
}

/// The city's ground plan: its wards, its streets, and its walls and water.
pub(super) struct CityFabric {
    pub(super) ward_part: WardPartitionResult,
    pub(super) streets: StreetNetworkResult,
    pub(super) walls_water: WallsAndWaterResult,
}

/// One settlement's synthesis in progress: its site and style, the last step to run, and each
/// step's own random stream.
struct CitySynthesis<'c, 'a> {
    ctx: &'c CitySiteContext<'a>,
    profile: &'static CityStyleProfile,
    upto: CityStage,
    ward_rng: Prng,
    street_rng: Prng,
    wall_rng: Prng,
    landmark_rng: Prng,
    bldg_rng: Prng,
    peri_rng: Prng,
}

/// The ward partition of a city whose wards step did not run.
fn empty_ward_partition() -> WardPartitionResult {
    WardPartitionResult {
        wards: Vec::new(),
        ward_rings: Vec::new(),
        ground_areas: Vec::new(),
        plaza_center: [0.0, 0.0],
        plaza_radius_m: 0.0,
        plaza_ring: Vec::new(),
    }
}

/// The walls and water of a city whose walls step did not run.
fn empty_walls_and_water() -> WallsAndWaterResult {
    WallsAndWaterResult {
        walls: Vec::new(),
        fort_nodes: Vec::new(),
        water_areas: Vec::new(),
        water_lines: Vec::new(),
        wall_radii: Vec::new(),
        water_area_rings: Vec::new(),
    }
}

impl<'c, 'a> CitySynthesis<'c, 'a> {
    /// Starts a settlement's synthesis, seeding each step's random stream from the city seed.
    fn new(ctx: &'c CitySiteContext<'a>, settlement: &Settlement, upto: CityStage) -> Self {
        let seed = settlement.city_seed as f64;
        CitySynthesis {
            ctx,
            profile: city_style_profiles(ctx.style),
            upto,
            ward_rng: create_prng(derive_seed(seed, "micro-geometry:wards")),
            street_rng: create_prng(derive_seed(seed, "micro-geometry:streets")),
            wall_rng: create_prng(derive_seed(seed, "micro-geometry:walls")),
            landmark_rng: create_prng(derive_seed(seed, "micro-geometry:landmarks")),
            bldg_rng: create_prng(derive_seed(seed, "micro-geometry:buildings")),
            peri_rng: create_prng(derive_seed(seed, "micro-geometry:peri-urban")),
        }
    }

    /// Partitions the wards, lays the streets and raises the walls, then moves outer sprawl outside the walls.
    fn lay_out_fabric(&mut self) -> CityFabric {
        let (ctx, profile, upto) = (self.ctx, self.profile, self.upto);
        let mut ward_part = if upto >= CityStage::Wards {
            partition_city_wards(ctx, profile, &mut self.ward_rng)
        } else {
            empty_ward_partition()
        };
        let streets = if upto >= CityStage::Streets {
            generate_street_network(ctx, ctx.palimpsest.street_profile(), &mut self.street_rng)
        } else {
            StreetNetworkResult { streets: Vec::new(), raw_lines: Vec::new(), gate_points: Vec::new(), rail_anchor: None, net: None }
        };
        let walls_water = if upto >= CityStage::Walls {
            generate_walls_and_water(ctx, ctx.palimpsest.wall_profile(), &streets, &mut self.wall_rng)
        } else {
            empty_walls_and_water()
        };
        if upto >= CityStage::Walls {
            enforce_outer_sprawl_outside_walls(ctx, &walls_water, &mut ward_part);
        }
        CityFabric { ward_part, streets, walls_water }
    }

    /// Places the landmarks, joins the key ones to the main roads, keeps streets out of ponds, then packs the buildings.
    fn place_structures(&mut self, fabric: &mut CityFabric) -> (Vec<CityLandmarkFeature>, Vec<CityBuildingFootprint>) {
        let (ctx, profile, upto) = (self.ctx, self.profile, self.upto);
        let CityFabric { ward_part, streets, walls_water } = fabric;
        let mut occupancy = CircleOccupancyGrid::new(f64::max(24.0, profile.block_size_m * 0.5));
        let landmarks = if upto >= CityStage::Landmarks {
            place_city_landmarks(ctx, profile, ward_part, streets, walls_water, &mut occupancy, &mut self.landmark_rng)
        } else {
            Vec::new()
        };
        // Ensure every transit hub & major/monumental institution connects directly onto the main paved
        // arterial road network before ordinary buildings are packed around the streets.
        if upto >= CityStage::Connect {
            streets.connect_key_landmarks(ctx, &landmarks);
        }
        clip_streets_outside_ponds(walls_water, streets);
        let buildings = if upto >= CityStage::Buildings {
            generate_city_buildings(
                ctx,
                profile,
                ward_part,
                streets,
                walls_water,
                &mut occupancy,
                &mut self.bldg_rng,
                &landmarks,
            )
        } else {
            Vec::new()
        };
        (landmarks, buildings)
    }

    /// Lays the realized urban pad under the city (for the styles that have one) and splices the regional highways onto it.
    fn add_urban_pad(
        &self,
        settlement: &Settlement,
        fabric: &mut CityFabric,
        landmarks: &[CityLandmarkFeature],
        buildings: &[CityBuildingFootprint],
    ) {
        let (ctx, profile, upto) = (self.ctx, self.profile, self.upto);
        let CityFabric { ward_part, streets, walls_water } = fabric;
        if upto >= CityStage::Pad && (profile.emit_urban_pad || ctx.style == ArchitecturalStyle::NagaAmphibious || ctx.style == ArchitecturalStyle::Nomadic)
        {
            if let Some(pad_poly) = build_realized_urban_pad(ctx, streets, walls_water, landmarks, buildings) {
                super::street_networks::highway_handoff::splice_regional_highway_handoffs(
                    ctx,
                    profile,
                    &pad_poly,
                    &walls_water.water_areas,
                    streets,
                );
                ward_part.ground_areas.insert(
                    0,
                    CityGroundArea {
                        id: 1,
                        kind: CityGroundKind::UrbanPad,
                        ward_id: settlement.wards.first().map(|w| w.id.clone()).unwrap_or_else(|| "ward-0".to_string()),
                        ring: encode_meter_ring(&pad_poly),
                        holes: None,
                        tone: 0,
                        min_zoom: 7,
                        style_index: Some(ctx.style_index),
                        detail_label: None,
                        parcel_form: None,
                        produce_good: None,
                    },
                );
            }
        }
    }
}

/// Clip realized streets cleanly outside any `ArtificialLake` / `Reservoir` (`CityWaterKind::Pond`)
/// basins so zero city streets ever slash across a royal pleasure lake or urban pond!
fn clip_streets_outside_ponds(walls_water: &WallsAndWaterResult, streets: &mut StreetNetworkResult) {
    if !walls_water.water_areas.is_empty() {
        let pond_rings: Vec<Vec<[f64; 2]>> = walls_water
            .water_areas
            .iter()
            .filter(|wa| wa.kind == crate::core::CityWaterKind::Pond && wa.ring.len() >= 6)
            .map(|wa| {
                let n = wa.ring.len() >> 1;
                (0..n)
                    .map(|i| [
                        crate::core::dequantize_city_meters(wa.ring[i * 2] as f64),
                        crate::core::dequantize_city_meters(wa.ring[i * 2 + 1] as f64),
                    ])
                    .collect()
            })
            .collect();
        super::street_networks::sanitize_rail_spurs::clip_encoded_streets_outside_ponds(&mut streets.streets, &pond_rings);
    }
}

/// `synthesize_settlement_geometry`, stopping after `upto`.
pub fn synthesize_settlement_geometry_upto(
    state: &WorldState,
    settlement: &Settlement,
    caches: &CityCaches,
    upto: CityStage,
) -> RealizedSettlementGeometry {
    let ctx = build_city_site_context(state, settlement, caches);
    let mut synthesis = CitySynthesis::new(&ctx, settlement, upto);
    let mut fabric = synthesis.lay_out_fabric();
    let (landmarks, buildings) = synthesis.place_structures(&mut fabric);

    if upto >= CityStage::Canopy {
        append_arboreal_canopy_crowns(&ctx, &mut fabric.ward_part.ground_areas, &buildings, &landmarks, &mut synthesis.ward_rng);
    }
    synthesis.add_urban_pad(settlement, &mut fabric, &landmarks, &buildings);

    let labels = micro_labels(&fabric.ward_part, &landmarks);
    let bounds = feature_bounds_meters(&fabric, &buildings, &landmarks);

    let peri_urban = if upto >= CityStage::All {
        build_peri_urban_belt(&ctx, &fabric.streets, &fabric.walls_water, &landmarks, &buildings, &mut synthesis.peri_rng)
    } else {
        None
    };
    let CityFabric { ward_part, streets, walls_water } = fabric;

    RealizedSettlementGeometry {
        version: 1,
        style: ctx.style,
        style_index: ctx.style_index,
        street_style_index: Some(ctx.palimpsest.street_style_index()),
        wall_style_index: Some(ctx.palimpsest.wall_style_index()),
        scale_band: ctx.scale_band,
        bounds_meters: bounds,
        wards: ward_part.wards,
        ground_areas: ward_part.ground_areas,
        water_areas: walls_water.water_areas,
        water_lines: walls_water.water_lines,
        streets: streets.streets,
        walls: walls_water.walls,
        fort_nodes: walls_water.fort_nodes,
        buildings,
        landmarks,
        labels,
        transit_hubs: Some(ctx.transit_hubs.clone()),
        peri_urban,
    }
}
