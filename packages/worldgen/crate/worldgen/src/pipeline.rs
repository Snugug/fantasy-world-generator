//! The generator's public entry points as one Rust API, mirroring `@fantasy-maps/generator`:
//! `generateWorld` (world/remap-world-geometry.ts), the world operations and transport completion,
//! each on JSB bytes for the WASM boundary (`fmg-wasm`) and on `WorldState` for native callers.

use crate::core::{
    ClimateBandId, GeoBounds, LandmassTemplate, MapAspectId, MapFormatId, MapOrientation, SettlementCountParam,
    TransportTechOverrides, WorldGenerationOverrides, WorldGenerationOverridesKey, WorldState, WorldTone,
};
use crate::gen::biomes::generate_biomes;
use crate::gen::hydrology::generate_climate_and_hydrology::generate_climate_and_hydrology;
use crate::gen::polities::generate_settlements_and_polities::generate_settlements_and_polities;
use crate::gen::routes::GenerateRoutesOpts;
use crate::gen::settlement_ontology::rebuild_transport_networks::{complete_transport_networks, generate_routes_and_economies};
use crate::gen::topology::generate_topology::generate_topology;
use crate::gen::world::recompute_world_climate::{recompute_world_climate, rescale_world_state, rotate_world_state};
use crate::gen::world::remap_world_geometry::initial_world_state;
use fmg_js::{jsb, js_ordered_struct};
use serde::{Deserialize, Serialize};

js_ordered_struct! {
    /// `WorldGenerationOverrides & { worldSeed: number }`: `generateWorld`'s options, keys in the
    /// caller's order (they are kept in `meta.params`).
    #[derive(Clone, Debug)]
    pub struct GenerateWorldParams keys GenerateWorldParamsKey {
        "worldSeed" req world_seed: u32,
        "targetCellCount" opt target_cell_count: u32,
        "template" opt template: LandmassTemplate,
        "aspectPreset" opt aspect_preset: MapAspectId,
        "formatId" opt format_id: MapFormatId,
        "orientation" opt orientation: MapOrientation,
        "rotationQuarterTurns" opt rotation_quarter_turns: f64,
        "mapWidthKm" opt map_width_km: f64,
        "climateBand" opt climate_band: ClimateBandId,
        "temperatureOffsetC" opt temperature_offset_c: f64,
        "bounds" opt bounds: GeoBounds,
        "polityCount" opt polity_count: u32,
        "settlementCount" opt settlement_count: SettlementCountParam,
        "worldTone" opt world_tone: WorldTone,
        "transportTech" opt transport_tech: TransportTechOverrides,
        "seaLevelOffsetMeters" opt sea_level_offset_meters: f64,
        "rainfallMultiplier" opt rainfall_multiplier: f64,
    }
}

impl GenerateWorldParams {
    /// `const { worldSeed, ...overrides } = options`: the overrides keep their key order.
    pub fn overrides(&self) -> WorldGenerationOverrides {
        use GenerateWorldParamsKey as P;
        use WorldGenerationOverridesKey as O;
        let key_order = self
            .keys()
            .into_iter()
            .filter_map(|k| {
                Some(match k {
                    P::world_seed => return None,
                    P::target_cell_count => O::target_cell_count,
                    P::template => O::template,
                    P::aspect_preset => O::aspect_preset,
                    P::format_id => O::format_id,
                    P::orientation => O::orientation,
                    P::rotation_quarter_turns => O::rotation_quarter_turns,
                    P::map_width_km => O::map_width_km,
                    P::climate_band => O::climate_band,
                    P::temperature_offset_c => O::temperature_offset_c,
                    P::bounds => O::bounds,
                    P::polity_count => O::polity_count,
                    P::settlement_count => O::settlement_count,
                    P::world_tone => O::world_tone,
                    P::transport_tech => O::transport_tech,
                    P::sea_level_offset_meters => O::sea_level_offset_meters,
                    P::rainfall_multiplier => O::rainfall_multiplier,
                })
            })
            .collect();
        WorldGenerationOverrides {
            target_cell_count: self.target_cell_count,
            template: self.template,
            aspect_preset: self.aspect_preset,
            format_id: self.format_id,
            orientation: self.orientation,
            rotation_quarter_turns: self.rotation_quarter_turns,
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
            key_order,
        }
    }
}

/// `GENERATION_STAGES` of world/remap-world-geometry.ts, in order.
pub const GENERATION_STAGES: [&str; 6] = ["mesh", "topology", "climate-hydrology", "biomes", "settlements-polities", "routes-economies"];

/// `generateWorld(options, { stopBeforeTransport, onProgress })`. `progress(stageIndex, isEnd)` is
/// called around every stage, like `onProgress`.
pub fn generate_world(params: &GenerateWorldParams, stop_before_transport: bool, progress: &mut dyn FnMut(usize, bool)) -> WorldState {
    // `createWorldMeta` runs before the 'mesh' stage starts, but it is pure: reporting the start
    // first changes no output.
    progress(0, false);
    let mut state = initial_world_state(params.world_seed as f64, &params.overrides());
    progress(0, true);
    let stages: [fn(&mut WorldState); 4] = [
        generate_topology,
        generate_climate_and_hydrology,
        generate_biomes,
        generate_settlements_and_polities,
    ];
    for (i, run) in stages.iter().enumerate() {
        progress(i + 1, false);
        run(&mut state);
        progress(i + 1, true);
    }
    progress(5, false);
    generate_routes_and_economies(&mut state, GenerateRoutesOpts { transport: Some(!stop_before_transport) });
    progress(5, true);
    state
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

/// `generateWorld` on JSB options, giving the JSB world.
pub fn generate_world_jsb(params: &[u8], stop_before_transport: bool, progress: &mut dyn FnMut(usize, bool)) -> Result<Vec<u8>, String> {
    let params: GenerateWorldParams = decode(params, "generateWorld options")?;
    encode(&generate_world(&params, stop_before_transport, progress), "world")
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

/// `rotateWorldState` on a JSB world.
pub fn rotate_world_state_jsb(state: &[u8], quarter_turns_cw: u32) -> Result<Vec<u8>, String> {
    let mut s: WorldState = decode(state, "world")?;
    rotate_world_state(&mut s, quarter_turns_cw as i32);
    encode(&s, "world")
}

/// `completeTransportNetworks` on a JSB world.
pub fn complete_transport_networks_jsb(state: &[u8]) -> Result<Vec<u8>, String> {
    let mut s: WorldState = decode(state, "world")?;
    complete_transport_networks(&mut s);
    encode(&s, "world")
}

/// Renders a `(width × height × 4)` RGBA preview of a landmass template's procedural heightmap.
pub fn render_template_preview_rgba_jsb(template: &[u8], width: u32, height: u32, seed: u32) -> Result<Vec<u8>, String> {
    let tmpl: LandmassTemplate = decode(template, "template")?;
    Ok(crate::gen::topology::render_template_preview_rgba(tmpl, width, height, seed))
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
        regime_titles: fmg_js::JsObject::default(),
        pinned: None,
    };
    let used_vec: Vec<String> = decode(used_names, "usedNames")?;
    let mut rng = crate::core::create_prng(seed);
    let mut used: crate::gen::naming::NameSet = used_vec.into_iter().collect();
    Ok(crate::gen::naming::generate_markov_word(&base, &mut rng, Some(&mut used)))
}

/// A decoded world kept for repeated per-settlement synthesis, with the per-world caches the TS
/// keeps at module level (`CityCaches`), so they live exactly as long as the world they describe.
pub struct LoadedWorld {
    pub state: WorldState,
    caches: crate::gen::city::CityCaches,
}

impl LoadedWorld {
    pub fn from_jsb(bytes: &[u8]) -> Result<Self, String> {
        Ok(LoadedWorld { state: decode(bytes, "world")?, caches: crate::gen::city::CityCaches::new() })
    }

    /// `synthesizeSettlementGeometry(state, state.settlements[index])`.
    pub fn synthesize_settlement_geometry_jsb(&mut self, index: usize) -> Result<Vec<u8>, String> {
        let settlement = self.state.settlements.get(index).ok_or_else(|| format!("no settlement at index {index}"))?;
        let geometry = crate::gen::city::synthesize_city::synthesize_settlement_geometry(&self.state, settlement, &self.caches);
        encode(&geometry, "settlement geometry")
    }

    /// `synthesizeRuralSiteGeometry(state, state.ruralSites[index])`.
    pub fn synthesize_rural_site_geometry_jsb(&mut self, index: usize) -> Result<Vec<u8>, String> {
        let site = self.state.rural_sites.as_deref().unwrap_or(&[]).get(index).ok_or_else(|| format!("no rural site at index {index}"))?;
        let geometry = crate::gen::rural_site_geometry::synthesize_rural_site_geometry(&self.state, site);
        encode(&geometry, "rural site geometry")
    }
}
