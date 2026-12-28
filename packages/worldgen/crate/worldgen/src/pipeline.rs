//! Public entry points of the world generator (`generate_world` and world operations), each
//! exposed over JSB bytes for the WASM boundary (`fmg-wasm`) and on `WorldState` for native callers.

use crate::core::{
    ClimateBandId, GeoBounds, LandmassTemplate, MapAspectId, MapFormatId, MapOrientation, SettlementCountParam,
    EditReport, TransportTechOverrides, WorldEdit, WorldGenerationOverrides, WorldState, WorldTone,
};
use crate::gen::biomes::generate_biomes;
use crate::gen::edits::{apply_paint, set_finish_edits};
use crate::gen::hydrology::generate_climate_and_hydrology::generate_climate_and_hydrology;
use crate::gen::polities::generate_settlements_and_polities::generate_settlements_and_polities;
use crate::gen::settlement_ontology::generate_routes_and_economies;
use crate::gen::topology::generate_topology::generate_topology;
use crate::gen::world::recompute_world_climate::{recompute_world_climate, rescale_world_state};
use crate::gen::world::remap_world_geometry::initial_world_state;
use crate::jsb;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// `WorldGenerationOverrides & { worldSeed: number }`: `generateWorld` options.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GenerateWorldParams {
    pub world_seed: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_cell_count: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template: Option<LandmassTemplate>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub aspect_preset: Option<MapAspectId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format_id: Option<MapFormatId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub orientation: Option<MapOrientation>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub landmass_orientation: Option<MapOrientation>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rotation_quarter_turns: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub flip_horizontal: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub flip_vertical: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub map_width_km: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub climate_band: Option<ClimateBandId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub temperature_offset_c: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bounds: Option<GeoBounds>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub polity_count: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub settlement_count: Option<SettlementCountParam>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub world_tone: Option<WorldTone>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transport_tech: Option<TransportTechOverrides>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sea_level_offset_meters: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rainfall_multiplier: Option<f64>,
}

impl GenerateWorldParams {
    /// Extracts `WorldGenerationOverrides` without `world_seed`.
    pub fn overrides(&self) -> WorldGenerationOverrides {
        WorldGenerationOverrides {
            target_cell_count: self.target_cell_count,
            template: self.template,
            aspect_preset: self.aspect_preset,
            format_id: self.format_id,
            orientation: self.orientation,
            landmass_orientation: self.landmass_orientation,
            rotation_quarter_turns: self.rotation_quarter_turns,
            flip_horizontal: self.flip_horizontal,
            flip_vertical: self.flip_vertical,
            map_width_km: self.map_width_km,
            climate_band: self.climate_band,
            temperature_offset_c: self.temperature_offset_c,
            bounds: self.bounds.clone(),
            polity_count: self.polity_count,
            settlement_count: self.settlement_count,
            world_tone: self.world_tone,
            transport_tech: self.transport_tech.clone(),
            sea_level_offset_meters: self.sea_level_offset_meters,
            rainfall_multiplier: self.rainfall_multiplier,
        }
    }
}

/// Flushes global and per-Rayon-thread generation caches so consecutive world builds never retain
/// stale indices or accumulate linear WASM memory across worlds.
pub(crate) fn clear_generation_caches() {
    crate::gen::road_graph::get_route_spatial_cache::clear_route_spatial_cache_global();
    crate::gen::road_graph::river_crossing_index::clear_river_crossing_index_global();
    crate::gen::road_graph::lake_dry_index::clear_lake_polygon_index_global();
    let flush_tls = || {
        crate::gen::road_graph::get_route_spatial_cache::clear_route_spatial_cache_tls();
        crate::gen::road_graph::river_crossing_index::clear_river_crossing_index_tls();
        crate::gen::road_graph::lake_dry_index::clear_lake_polygon_index_tls();
        crate::gen::road_graph::planar_road_graph_state_add_path::clear_cross_seen_tls();
        crate::gen::road_economy::clear_road_economy_tls();
        crate::gen::routes::landmass_index_of::clear_landmass_index_tls();
        crate::gen::routes::find_nearest_drawn_coast_point::clear_ocean_clearance_tls();
        crate::gen::hydrology::clear_hydrology_tls();
        crate::gen::rail::clear_rail_tls();
        crate::dense::clear_dense_pools_tls();
    };
    flush_tls();
    rayon::broadcast(|_| flush_tls());
}

/// The index in `STEPS` of the biome step: a paint record is applied just before it.
pub const BIOME_STEP: usize = 2;

/// The generation steps after the mesh, in order: progress indexes 1 to 5.
pub const STEPS: [fn(&mut WorldState); 5] = [
    generate_topology,
    generate_climate_and_hydrology,
    generate_biomes,
    generate_settlements_and_polities,
    generate_routes_and_economies,
];

/// `generateWorld(options, { onProgress })`. `progress(stageIndex, isEnd)` is called around every
/// stage, like `onProgress`.
pub fn generate_world(params: &GenerateWorldParams, progress: &mut dyn FnMut(usize, bool)) -> WorldState {
    // `createWorldMeta` runs before the 'mesh' stage starts, but it is pure: reporting the start
    // first changes no output.
    generate_painted(params, &[], progress).0
}

/// `generate_world` with the paint record among `edits` applied before the biome step.
fn generate_painted(
    params: &GenerateWorldParams,
    edits: &[WorldEdit],
    progress: &mut dyn FnMut(usize, bool),
) -> (WorldState, EditReport) {
    progress(0, false);
    let mut state = initial_world_state(params.world_seed as f64, &params.overrides());
    progress(0, true);
    let mut report = EditReport::default();
    for (i, run) in STEPS.iter().enumerate() {
        progress(i + 1, false);
        if i == BIOME_STEP {
            report = apply_paint(&mut state, edits);
        }
        run(&mut state);
        if i + 1 == STEPS.len() {
            clear_generation_caches();
        }
        progress(i + 1, true);
    }
    (state, report)
}

/// `generate_world` with `edits`: the paint record is applied before the biome step, and the
/// finish edits (the renames) to the finished world. With no edits it is `generate_world`.
pub fn generate_world_with_edits(
    params: &GenerateWorldParams,
    edits: &[WorldEdit],
    progress: &mut dyn FnMut(usize, bool),
) -> (WorldState, EditReport) {
    let (mut state, mut report) = generate_painted(params, edits, progress);
    if !edits.is_empty() {
        report.orphaned.extend(set_finish_edits(&mut state, edits).orphaned);
    }
    (state, report)
}

/// The options object of `recomputeWorldClimate`.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct ClimateUpdate {
    #[serde(default)]
    pub climate_band: Option<ClimateBandId>,
    #[serde(default)]
    pub temperature_offset_c: Option<f64>,
}

fn decode<T: for<'de> Deserialize<'de>>(bytes: &[u8], what: &str) -> Result<T, String> {
    jsb::from_bytes(bytes).map_err(|e| format!("{what}: decode: {e}"))
}

fn encode<T: Serialize>(value: &T, what: &str) -> Result<Vec<u8>, String> {
    jsb::to_bytes(value).map_err(|e| format!("{what}: encode: {e}"))
}

/// `rescaleWorldState` on a JSB world.
pub fn rescale_world_state_jsb(state: &[u8], map_width_km: f64) -> Result<Vec<u8>, String> {
    let mut s: WorldState = decode(state, "world")?;
    rescale_world_state(&mut s, map_width_km);
    encode(&s, "world")
}

/// `recomputeWorldClimate` on a JSB world and JSB options.
pub fn recompute_world_climate_jsb(state: &[u8], options: &[u8]) -> Result<Vec<u8>, String> {
    let mut s: WorldState = decode(state, "world")?;
    let o: ClimateUpdate = decode(options, "recomputeWorldClimate options")?;
    recompute_world_climate(&mut s, o.climate_band, o.temperature_offset_c);
    encode(&s, "world")
}

/// Renders a `(width × height × 4)` RGBA preview of a landmass template's procedural heightmap.
pub fn render_template_preview_rgba_jsb(template: &[u8], width: u32, height: u32, seed: u32) -> Result<Vec<u8>, String> {
    let tmpl: LandmassTemplate = decode(template, "template")?;
    Ok(crate::gen::topology::render_template_preview_rgba(tmpl, width, height, seed))
}

/// Renders a single template preview from full JSB `TemplatePreviewOptions`.
pub fn render_template_preview_options_rgba_jsb(options: &[u8]) -> Result<Vec<u8>, String> {
    let opts: crate::gen::topology::TemplatePreviewOptions = decode(options, "templatePreviewOptions")?;
    Ok(crate::gen::topology::render_template_preview_with_options(&opts, None))
}

/// Renders a parallel batch of template previews from JSB `TemplatePreviewBatchOptions`.
pub fn render_template_preview_batch_rgba_jsb(options: &[u8]) -> Result<Vec<u8>, String> {
    let opts: crate::gen::topology::TemplatePreviewBatchOptions = decode(options, "templatePreviewBatchOptions")?;
    Ok(crate::gen::topology::render_template_preview_batch(&opts, None))
}

/// Minimal `Namebase` fields needed by `generate_markov_word`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MarkovNamebaseInput {
    #[serde(default)]
    words: Vec<String>,
    #[serde(default = "default_min_len")]
    min_length: u32,
    #[serde(default = "default_max_len")]
    max_length: u32,
    #[serde(default)]
    repeatable_letters: String,
}

fn default_min_len() -> u32 { 4 }
fn default_max_len() -> u32 { 10 }

/// Generates a Markov word from a `Namebase` using a deterministic seed and optional used-word set.
pub fn generate_markov_word_jsb(namebase: &[u8], seed: u32, used_names: &[u8]) -> Result<String, String> {
    let input: MarkovNamebaseInput = decode(namebase, "namebase")?;
    let base = crate::core::Namebase {
        id: String::new(),
        name: String::new(),
        architectural_style_hint: None,
        words: input.words,
        min_length: input.min_length,
        max_length: input.max_length,
        repeatable_letters: input.repeatable_letters,
        state_suffix_rules: Vec::new(),
        regime_titles: BTreeMap::new(),
        pinned: None,
    };
    let used_vec: Vec<String> = decode(used_names, "usedNames")?;
    let mut rng = crate::core::create_prng(seed);
    let mut used: crate::gen::naming::NameSet = used_vec.into_iter().collect();
    Ok(crate::gen::naming::generate_markov_word(&base, &mut rng, Some(&mut used)))
}

pub use crate::loaded_world::LoadedWorld;
