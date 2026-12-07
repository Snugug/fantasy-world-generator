//! Port of packages/core/src/world-state/create-default-generation-params.ts.

use super::compute_world_bounds::WorldGenerationParams;
use crate::core::geo::GeoBounds;
use crate::core::ontology::{
    ArchitecturalSphere, Culture, Language, Municipality, Namebase, Polity, Province, Religion, River, Route, Settlement,
};
use crate::core::rail_stations::RailServiceKind;
use crate::core::rural_economy::RuralSite;
use crate::core::tectonics::{TectonicBoundary, TectonicPlate, Volcano};
use fmg_js::js_string_enum;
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

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WorldState {
    pub meta: WorldMeta,
    pub mesh: MeshGraph,
    pub cells: WorldCells,
    pub waterbodies: Vec<Waterbody>,
    pub landmass_polygons: Vec<Vec<[f64; 2]>>,
    pub rivers: Vec<River>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub architectural_spheres: Option<Vec<ArchitecturalSphere>>,
    pub tectonic_plates: Vec<TectonicPlate>,
    pub tectonic_boundaries: Vec<TectonicBoundary>,
    pub volcanoes: Vec<Volcano>,
    pub cultures: Vec<Culture>,
    pub languages: Vec<Language>,
    pub religions: Vec<Religion>,
    pub namebases: Vec<Namebase>,
    pub polities: Vec<Polity>,
    pub provinces: Vec<Province>,
    pub municipalities: Vec<Municipality>,
    pub settlements: Vec<Settlement>,
    pub routes: Vec<Route>,
    /// Countryside agricultural, extractive, and rural craft/processing sites.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rural_sites: Option<Vec<RuralSite>>,
    /// First-class terrain-routed spur roads linking countryside `ruralSites` to the road network.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rural_routes: Option<Vec<Route>>,
    /// Train services over the rail routes, when rail is on (owner request 2026-11-19).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rail_services: Option<Vec<RailService>>,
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
