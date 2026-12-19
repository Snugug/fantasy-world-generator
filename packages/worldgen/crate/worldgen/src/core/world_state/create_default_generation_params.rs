//! Create default generation params (`WorldMeta`, `MeshGraph`, `create_default_generation_params`, `create_world_meta`) for world state.

use super::cell_spatial_grid::{find_nearest_cell_in, CellSpatialGrid};
use super::generation_param_types::{WorldGenerationOverrides, WorldGenerationParams};
pub use super::rail_service_types::RailService;
use super::template_map_width::default_map_width_km_for_template;
use crate::core::geo::GeoBounds;
use fmg_js::js_string_enum;
use fmg_js::jsb::{Float32Array, Int32Array, Uint16Array, Uint32Array, Uint8Array};
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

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

#[derive(Serialize, Deserialize, Clone, Debug)]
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
    /// The index of the cell sites, built from `cell_lon`/`cell_lat` on first use; whoever moves
    /// the sites calls `sites_moved`.
    #[serde(skip)]
    pub(crate) sites: OnceLock<CellSpatialGrid>,
}

/// Equal meshes have equal data; whether either has built its site index yet does not matter.
impl PartialEq for MeshGraph {
    fn eq(&self, o: &Self) -> bool {
        self.cell_count == o.cell_count
            && self.vertex_count == o.vertex_count
            && self.cell_lon == o.cell_lon
            && self.cell_lat == o.cell_lat
            && self.vertex_lon == o.vertex_lon
            && self.vertex_lat == o.vertex_lat
            && self.cell_vertex_offsets == o.cell_vertex_offsets
            && self.cell_vertex_ids == o.cell_vertex_ids
            && self.cell_neighbor_offsets == o.cell_neighbor_offsets
            && self.cell_neighbor_ids == o.cell_neighbor_ids
            && self.cell_boundary_flags == o.cell_boundary_flags
            && self.canonical_cell_u == o.canonical_cell_u
            && self.canonical_cell_v == o.canonical_cell_v
    }
}

impl MeshGraph {
    /// The index of the cell sites, for nearest-site queries.
    #[inline]
    pub fn sites(&self) -> &CellSpatialGrid {
        self.sites.get_or_init(|| CellSpatialGrid::build(self))
    }

    /// The cell whose site is nearest (lon, lat) in plain degrees, ties to the lower cell id; `hint`
    /// (any cell, ideally one near the point) only makes the search faster. Cell 0 on an empty mesh.
    pub fn nearest_cell(&self, lon: f64, lat: f64, hint: usize) -> usize {
        if self.cell_count == 0 {
            return 0;
        }
        find_nearest_cell_in(self.sites(), self, lon, lat, hint)
    }

    /// Drops the site index after `cell_lon`/`cell_lat` changed.
    pub fn sites_moved(&mut self) {
        self.sites = OnceLock::new();
    }

    /// The half-edges out of cell `c` (indices into `cell_neighbor_ids`).
    #[inline]
    pub fn half_edges(&self, c: u32) -> std::ops::Range<u32> {
        self.cell_neighbor_offsets[c as usize]..self.cell_neighbor_offsets[c as usize + 1]
    }

    /// The neighbours of cell `c`.
    #[inline]
    pub fn neighbors(&self, c: u32) -> &[u32] {
        let he = self.half_edges(c);
        &self.cell_neighbor_ids[he.start as usize..he.end as usize]
    }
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub surface_elevation_meters: f64,
    pub polygon_rings: Vec<Vec<[f64; 2]>>,
}

pub const GENERATOR_VERSION: &str = "0.1.0";

fn resolve_format_and_rotation(
    overrides: &WorldGenerationOverrides,
) -> (
    super::compute_world_bounds::MapFormatId,
    super::compute_world_bounds::MapOrientation,
    super::compute_world_bounds::MapAspectId,
    u8,
) {
    use super::compute_world_bounds::{decompose_aspect_id, resolve_aspect_id, MapAspectId, MapFormatId, MapOrientation};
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

    (format_id, orientation, aspect_preset, rotation_quarter_turns)
}

fn build_param_key_order(
    overrides: &WorldGenerationOverrides,
) -> Vec<super::generation_param_types::WorldGenerationParamsKey> {
    use super::generation_param_types::{WorldGenerationOverridesKey as O, WorldGenerationParamsKey as K};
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
            O::target_cell_count => K::target_cell_count,
            O::template => K::template,
            O::aspect_preset => K::aspect_preset,
            O::format_id => K::format_id,
            O::orientation => K::orientation,
            O::rotation_quarter_turns => K::rotation_quarter_turns,
            O::map_width_km => K::map_width_km,
            O::climate_band => K::climate_band,
            O::temperature_offset_c => K::temperature_offset_c,
            O::bounds => K::bounds,
            O::polity_count => K::polity_count,
            O::settlement_count => K::settlement_count,
            O::world_tone => K::world_tone,
            O::transport_tech => K::transport_tech,
            O::sea_level_offset_meters => K::sea_level_offset_meters,
            O::rainfall_multiplier => K::rainfall_multiplier,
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
    order
}

/// `createDefaultGenerationParams(overrides = {}, planetRadiusMeters = EARTH_RADIUS_METERS)`.
pub fn create_default_generation_params(overrides: &WorldGenerationOverrides, planet_radius_meters: f64) -> WorldGenerationParams {
    use super::compute_world_bounds::*;
    use super::generation_param_types::*;
    use crate::core::ontology::DEFAULT_WORLD_TONE;
    let (format_id, orientation, aspect_preset, rotation_quarter_turns) = resolve_format_and_rotation(overrides);

    let template = overrides.template.unwrap_or(LandmassTemplate::Continents);
    let map_width_km = overrides.map_width_km.unwrap_or_else(|| default_map_width_km_for_template(template));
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
    let order = build_param_key_order(overrides);

    WorldGenerationParams {
        target_cell_count: overrides.target_cell_count.unwrap_or(DEFAULT_TARGET_CELL_COUNT),
        template,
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
        world_seed: (world_seed as i64 as u32),
        generator_version: GENERATOR_VERSION.to_string(),
        planet_radius_meters,
        bounds: params.bounds.clone(),
        params,
    }
}
