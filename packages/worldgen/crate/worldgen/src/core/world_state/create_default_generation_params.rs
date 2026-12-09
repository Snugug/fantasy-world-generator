//! Port of packages/core/src/world-state/create-default-generation-params.ts.

use super::compute_world_bounds::{WorldGenerationOverrides, WorldGenerationParams};
use crate::core::geo::GeoBounds;
use crate::core::ontology::{
    ArchitecturalSphere, Culture, Language, Municipality, Namebase, Polity, Province, Religion, River, Route, Settlement,
};
use crate::core::rail_stations::RailServiceKind;
use crate::core::rural_economy::RuralSite;
use crate::core::tectonics::{TectonicBoundary, TectonicPlate, Volcano};
use fmg_js::{js_ordered_struct, js_string_enum};
use fmg_js::jsb::{Float32Array, Int32Array, Uint16Array, Uint32Array, Uint8Array};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WorldMeta {
    /// `worldSeed >>> 0`.
    pub world_seed: u32,
    pub generator_version: String,
    pub planet_radius_meters: f64,
    pub bounds: GeoBounds,
    pub params: WorldGenerationParams,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MeshGraph {
    pub cell_count: u32,
    pub vertex_count: u32,
    pub cell_lon: Float32Array,
    pub cell_lat: Float32Array,
    pub vertex_lon: Float32Array,
    pub vertex_lat: Float32Array,
    pub cell_vertex_offsets: Uint32Array,
    pub cell_vertex_ids: Uint32Array,
    pub cell_neighbor_offsets: Uint32Array,
    pub cell_neighbor_ids: Uint32Array,
    pub cell_boundary_flags: Uint8Array,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub canonical_cell_u: Option<Float32Array>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub canonical_cell_v: Option<Float32Array>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WorldCells {
    pub elevation_meters: Float32Array,
    pub waterbody_id: Int32Array,
    pub temp_mean_c: Float32Array,
    pub temp_seasonality_c: Float32Array,
    pub precip_mm: Float32Array,
    pub runoff_flux: Float32Array,
    pub biome_id: Uint8Array,
    pub polity_id: Uint16Array,
    pub province_id: Uint16Array,
    pub municipality_id: Uint16Array,
    pub culture_id: Uint16Array,
    /// CSR offsets (length `cellCount + 1`) into `cultureShareIds` / `cultureShareWeights`.
    pub culture_share_offsets: Uint32Array,
    /// Unbounded per-cell living culture IDs, ordered descending by share within each cell's CSR range.
    pub culture_share_ids: Uint16Array,
    /// Quantized shares (`0..255`) corresponding to `cultureShareIds`.
    pub culture_share_weights: Uint8Array,
    /// Precursor or conquered former culture ID on this cell (`0` = none).
    pub substrate_culture_id: Uint16Array,
    /// Ward-Perkins architectural/urban survival strength (`0..255`, `0` = outside substrate footprint).
    pub substrate_strength: Uint8Array,
    pub religion_id: Uint16Array,
    /// CSR offsets (length `cellCount + 1`) into `religionShareIds` / `religionShareWeights`.
    pub religion_share_offsets: Uint32Array,
    /// Unbounded per-cell religion IDs, ordered descending by share within each cell's CSR range.
    pub religion_share_ids: Uint16Array,
    /// Quantized shares (`0..255`) corresponding to `religionShareIds`.
    pub religion_share_weights: Uint8Array,
    /// Tectonic plate ID (`0` on non-tectonic templates, `1..N` on tectonic templates).
    pub plate_id: Uint8Array,
    /// Crust classification (`0` = oceanic, `1` = continental shelf/margin, `2` = continental).
    pub crust_type: Uint8Array,
    /// Quantized seismic hazard intensity (`0..255`, `0` on non-tectonic templates).
    pub seismic_hazard: Uint8Array,
    pub language_id: Uint16Array,
    /// CSR offsets (length `cellCount + 1`) into `languageShareIds` / `languageShareWeights`.
    pub language_share_offsets: Uint32Array,
    /// Unbounded per-cell spoken language IDs, ordered descending by share within each cell's CSR range.
    pub language_share_ids: Uint16Array,
    /// Quantized shares (`0..255`) corresponding to `languageShareIds`.
    pub language_share_weights: Uint8Array,
    /// Macro rural land-use code per cell (`0` = none/wilderness, `1..8` = `RURAL_LAND_USE_CODE`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rural_land_use: Option<Uint8Array>,
    pub pinned_mask: Uint16Array,
}

js_string_enum! {
    /// `Waterbody.kind`.
    pub enum WaterbodyKind {
        Ocean = "ocean",
        FreshwaterLake = "freshwater-lake",
        SaltwaterLake = "saltwater-lake",
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Waterbody {
    pub id: u32,
    pub kind: WaterbodyKind,
    pub surface_elevation_meters: f64,
    pub polygon_rings: Vec<Vec<[f64; 2]>>,
}

js_ordered_struct! {
    /// The generated world. Key order follows JS: `generateWorld` creates every key up to
    /// `ruralSites`; `ruralRoutes` and `railServices` are added later, in whichever order the
    /// stages that write them run (one-go generation plans rail inside the routes stage, before the
    /// rural economy; `completeTransportNetworks` adds it after). Set them with `set_rural_routes`
    /// and `set_rail_services`.
    #[derive(Clone, Debug, PartialEq)]
    pub struct WorldState keys WorldStateKey {
        "meta" req meta: WorldMeta,
        "mesh" req mesh: MeshGraph,
        "cells" req cells: WorldCells,
        "waterbodies" req waterbodies: Vec<Waterbody>,
        "landmassPolygons" req landmass_polygons: Vec<Vec<[f64; 2]>>,
        "rivers" req rivers: Vec<River>,
        "architecturalSpheres" opt architectural_spheres: Vec<ArchitecturalSphere>,
        "tectonicPlates" req tectonic_plates: Vec<TectonicPlate>,
        "tectonicBoundaries" req tectonic_boundaries: Vec<TectonicBoundary>,
        "volcanoes" req volcanoes: Vec<Volcano>,
        "cultures" req cultures: Vec<Culture>,
        "languages" req languages: Vec<Language>,
        "religions" req religions: Vec<Religion>,
        "namebases" req namebases: Vec<Namebase>,
        "polities" req polities: Vec<Polity>,
        "provinces" req provinces: Vec<Province>,
        "municipalities" req municipalities: Vec<Municipality>,
        "settlements" req settlements: Vec<Settlement>,
        "routes" req routes: Vec<Route>,
        "ruralSites" opt rural_sites: Vec<RuralSite>,
        "ruralRoutes" opt rural_routes: Vec<Route>,
        "railServices" opt rail_services: Vec<RailService>,
    }
}

impl WorldState {
    /// `state.ruralRoutes = v` (a new key goes last, as in JS).
    pub fn set_rural_routes(&mut self, v: Vec<Route>) {
        let added = self.rural_routes.is_none();
        self.rural_routes = Some(v);
        if added {
            self.note_added(WorldStateKey::rural_routes);
        }
    }

    /// `state.railServices = v` (a new key goes last, as in JS).
    pub fn set_rail_services(&mut self, v: Vec<RailService>) {
        let added = self.rail_services.is_none();
        self.rail_services = Some(v);
        if added {
            self.note_added(WorldStateKey::rail_services);
        }
    }
}

/// A train service: its trains call at `stationIds` in order, running over the rail routes
/// `routeIds` (one per stretch between consecutive stations). Several services may share a route.
///
/// Key order: an express is created with `pattern` after `trainsPerDay`; `shortWorkings` and
/// `throughPortions` are added later, to all-stations and goods services only.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RailService {
    pub id: u32,
    pub station_ids: Vec<u32>,
    pub route_ids: Vec<u32>,
    /// Passengers or goods; both run over the same track (rail-stations.ts).
    pub kind: RailServiceKind,
    /// Trains a day in each direction, the same both ways (Victorian all-day service, no rush hour).
    pub trains_per_day: f64,
    /// How its trains stop (rail-service-patterns.ts). 'stopping' (the default when absent): an
    /// all-stations service, calling at every station on its routes, `routeIds[k]` joining
    /// `stationIds[k]` and `stationIds[k + 1]`. 'express': a limited-stop passenger service, calling
    /// only at `stationIds` (in order) while running over every stretch in `routeIds`; the stations
    /// on those stretches that are not in `stationIds` it passes without stopping (StationCall
    /// `stops: false`; core `stationsAlongService` lists them).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pattern: Option<RailServicePattern>,
    /// Shorter services folded into this one (rule 1 of rail-service-patterns.ts): each ran over a run
    /// of this service's stations (or that run and one station beyond its end), and is shown as trains
    /// of this line, not as a line of its own. `trainsPerDay` is the trains a day it adds over its own
    /// stretches beyond this service's `trainsPerDay` (0 where this service's trains carry its riders).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub short_workings: Option<Vec<RailShortWorking>>,
    /// Through carriages onto this branch (rule 3 of rail-service-patterns.ts): main-line service
    /// `serviceId`'s trains carry carriages for this branch, detached (slipped) at `junctionId` and
    /// worked on along this service; `trainsPerDay` of that service's trains a day carry one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub through_portions: Option<Vec<RailThroughPortion>>,
}

js_string_enum! {
    /// A train service's stopping pattern (see `RailService.pattern`).
    pub enum RailServicePattern {
        Stopping = "stopping",
        Express = "express",
    }
}

/// A short working folded into its parent line (see `RailService.shortWorkings`).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RailShortWorking {
    /// Every station it calls at, in order (all stations along its routes).
    pub station_ids: Vec<u32>,
    /// Its stretches, `routeIds[k]` joining `stationIds[k]` and `stationIds[k + 1]`.
    pub route_ids: Vec<u32>,
    /// Trains a day each way it adds over its stretches, beyond the parent's.
    pub trains_per_day: f64,
}

/// Through carriages from a main-line service onto a branch (see `RailService.throughPortions`).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RailThroughPortion {
    /// The main-line service (express or all-stations) whose trains carry the carriages.
    pub service_id: u32,
    /// The junction station where the carriages leave the main-line train for the branch.
    pub junction_id: u32,
    /// Trains a day each way, of the main-line service's, carrying a through carriage for the branch.
    pub trains_per_day: f64,
}

pub const GENERATOR_VERSION: &str = "0.1.0";

/// `createDefaultGenerationParams(overrides = {}, planetRadiusMeters = EARTH_RADIUS_METERS)`.
pub fn create_default_generation_params(overrides: &WorldGenerationOverrides, planet_radius_meters: f64) -> WorldGenerationParams {
    use super::compute_world_bounds::*;
    use crate::core::ontology::DEFAULT_WORLD_TONE;
    let mut format_id: MapFormatId = overrides.format_id.unwrap_or(MapFormatId::R16x9);
    let mut orientation: MapOrientation = overrides.orientation.unwrap_or(MapOrientation::Landscape);
    let mut aspect_preset: MapAspectId;

    if overrides.aspect_preset.is_some() && overrides.format_id.is_none() && overrides.orientation.is_none() {
        aspect_preset = overrides.aspect_preset.unwrap();
        let (f, o) = decompose_aspect_id(aspect_preset);
        format_id = f;
        orientation = o;
    } else if overrides.format_id.is_some() || overrides.orientation.is_some() {
        aspect_preset = overrides.aspect_preset.unwrap_or_else(|| resolve_aspect_id(format_id, orientation));
    } else {
        aspect_preset = overrides.aspect_preset.unwrap_or(MapAspectId::R16x9);
    }

    let rotation_quarter_turns: u8;
    if let Some(r) = overrides.rotation_quarter_turns {
        rotation_quarter_turns = (((r % 4.0) + 4.0) % 4.0) as u8;
        orientation = if rotation_quarter_turns % 2 == 1 { MapOrientation::Portrait } else { MapOrientation::Landscape };
        aspect_preset = resolve_aspect_id(format_id, orientation);
    } else {
        rotation_quarter_turns = if orientation == MapOrientation::Portrait { 1 } else { 0 };
    }

    let map_width_km = overrides.map_width_km.unwrap_or(DEFAULT_MAP_WIDTH_KM);
    let climate_band = overrides.climate_band.unwrap_or(ClimateBandId::Temperate);
    let temperature_offset_c = overrides.temperature_offset_c.unwrap_or(0.0);

    let computed_bounds = match &overrides.bounds {
        Some(b) => b.clone(),
        None => compute_world_bounds(WorldBoundsOptions {
            aspect: Some(AspectParam::Id(aspect_preset)),
            map_width_km: Some(map_width_km),
            climate_band: Some(climate_band),
            planet_radius_meters: Some(planet_radius_meters),
            ..Default::default()
        }),
    };

    let tt = overrides.transport_tech.clone().unwrap_or_default();
    let transport_tech = TransportTechParams {
        rail: tt.rail.unwrap_or(DEFAULT_TRANSPORT_TECH.rail),
        airship: tt.airship.unwrap_or(DEFAULT_TRANSPORT_TECH.airship),
        teleportation: tt.teleportation.unwrap_or(DEFAULT_TRANSPORT_TECH.teleportation),
        rail_tunnels: tt.rail_tunnels.unwrap_or(DEFAULT_TRANSPORT_TECH.rail_tunnels),
        rail_maturity: tt.rail_maturity.unwrap_or(DEFAULT_TRANSPORT_TECH.rail_maturity),
    };

    // Key order: the six defaults, then the override keys not among them (in the caller's order),
    // then the trailing keys not yet present.
    use WorldGenerationParamsKey as K;
    let mut order: Vec<K> = vec![
        K::target_cell_count,
        K::template,
        K::polity_count,
        K::settlement_count,
        K::sea_level_offset_meters,
        K::rainfall_multiplier,
    ];
    for k in overrides.keys() {
        let pk = match k {
            WorldGenerationOverridesKey::target_cell_count => K::target_cell_count,
            WorldGenerationOverridesKey::template => K::template,
            WorldGenerationOverridesKey::aspect_preset => K::aspect_preset,
            WorldGenerationOverridesKey::format_id => K::format_id,
            WorldGenerationOverridesKey::orientation => K::orientation,
            WorldGenerationOverridesKey::rotation_quarter_turns => K::rotation_quarter_turns,
            WorldGenerationOverridesKey::map_width_km => K::map_width_km,
            WorldGenerationOverridesKey::climate_band => K::climate_band,
            WorldGenerationOverridesKey::temperature_offset_c => K::temperature_offset_c,
            WorldGenerationOverridesKey::bounds => K::bounds,
            WorldGenerationOverridesKey::polity_count => K::polity_count,
            WorldGenerationOverridesKey::settlement_count => K::settlement_count,
            WorldGenerationOverridesKey::world_tone => K::world_tone,
            WorldGenerationOverridesKey::transport_tech => K::transport_tech,
            WorldGenerationOverridesKey::sea_level_offset_meters => K::sea_level_offset_meters,
            WorldGenerationOverridesKey::rainfall_multiplier => K::rainfall_multiplier,
        };
        if !order.contains(&pk) {
            order.push(pk);
        }
    }
    for pk in [
        K::world_tone,
        K::transport_tech,
        K::aspect_preset,
        K::format_id,
        K::orientation,
        K::rotation_quarter_turns,
        K::map_width_km,
        K::climate_band,
        K::temperature_offset_c,
        K::bounds,
    ] {
        if !order.contains(&pk) {
            order.push(pk);
        }
    }

    WorldGenerationParams {
        target_cell_count: overrides.target_cell_count.unwrap_or(DEFAULT_TARGET_CELL_COUNT),
        template: overrides.template.unwrap_or(LandmassTemplate::Continents),
        polity_count: overrides.polity_count.unwrap_or(8),
        settlement_count: overrides.settlement_count.unwrap_or(SettlementCountParam::Auto),
        sea_level_offset_meters: overrides.sea_level_offset_meters.unwrap_or(0.0),
        rainfall_multiplier: overrides.rainfall_multiplier.unwrap_or(1.0),
        world_tone: Some(overrides.world_tone.unwrap_or(DEFAULT_WORLD_TONE)),
        transport_tech,
        aspect_preset: Some(aspect_preset),
        format_id: Some(format_id),
        orientation: Some(orientation),
        rotation_quarter_turns: Some(rotation_quarter_turns),
        map_width_km: Some(map_width_km),
        climate_band: Some(climate_band),
        temperature_offset_c: Some(temperature_offset_c),
        bounds: computed_bounds,
        key_order: order,
    }
}

/// `createWorldMeta(worldSeed, overrides = {}, planetRadiusMeters = EARTH_RADIUS_METERS)`.
pub fn create_world_meta(world_seed: f64, overrides: &WorldGenerationOverrides, planet_radius_meters: f64) -> WorldMeta {
    let params = create_default_generation_params(overrides, planet_radius_meters);
    WorldMeta {
        world_seed: fmg_js::to_uint32(world_seed),
        generator_version: GENERATOR_VERSION.to_string(),
        planet_radius_meters,
        bounds: params.bounds.clone(),
        params,
    }
}
