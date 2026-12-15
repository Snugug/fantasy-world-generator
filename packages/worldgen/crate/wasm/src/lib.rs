//! WASM entry points. Every world crosses the boundary as JSB bytes (`fmg_js::jsb`), decoded on the
//! JS side by `packages/worldgen/src/jsb.ts`.

use fmg_worldgen::pipeline;
use wasm_bindgen::prelude::*;

#[cfg(feature = "parallel")]
pub use wasm_bindgen_rayon::init_thread_pool;

/// Returns the active Rayon worker thread count (`1` for single-threaded builds).
#[wasm_bindgen]
pub fn thread_pool_size() -> usize {
    fmg_worldgen::parallel_thread_count()
}

fn err(e: impl std::fmt::Display) -> JsError {
    JsError::new(&e.to_string())
}

/// `generateWorld({ worldSeed, ...overrides }, { stopBeforeTransport, onProgress })`.
/// `params` is the JSB of the options object; `on_progress(stageIndex, isEnd)` is called around each
/// stage (may be undefined).
#[wasm_bindgen]
pub fn generate_world(params: &[u8], stop_before_transport: bool, on_progress: Option<js_sys::Function>) -> Result<Vec<u8>, JsError> {
    let mut progress = |index: usize, end: bool| {
        if let Some(f) = &on_progress {
            let _ = f.call2(&JsValue::NULL, &JsValue::from(index as u32), &JsValue::from(end));
        }
    };
    pipeline::generate_world_jsb(params, stop_before_transport, &mut progress).map_err(err)
}

/// `completeTransportNetworks(state)`: returns the finished world.
#[wasm_bindgen]
pub fn complete_transport_networks(state: &[u8]) -> Result<Vec<u8>, JsError> {
    pipeline::complete_transport_networks_jsb(state).map_err(err)
}

/// `rescaleWorldState(state, mapWidthKm)`.
#[wasm_bindgen]
pub fn rescale_world_state(state: &[u8], map_width_km: f64) -> Result<Vec<u8>, JsError> {
    pipeline::rescale_world_state_jsb(state, map_width_km).map_err(err)
}

/// `recomputeWorldClimate(state, { climateBand, temperatureOffsetC })`; `options` is its JSB.
#[wasm_bindgen]
pub fn recompute_world_climate(state: &[u8], options: &[u8]) -> Result<Vec<u8>, JsError> {
    pipeline::recompute_world_climate_jsb(state, options).map_err(err)
}

/// `rotateWorldState(state, quarterTurnsCw)`.
#[wasm_bindgen]
pub fn rotate_world_state(state: &[u8], quarter_turns_cw: u32) -> Result<Vec<u8>, JsError> {
    pipeline::rotate_world_state_jsb(state, quarter_turns_cw).map_err(err)
}

/// `renderTemplatePreviewRgba(template, width, height, seed)`.
#[wasm_bindgen]
pub fn render_template_preview_rgba(template: &[u8], width: u32, height: u32, seed: u32) -> Result<Vec<u8>, JsError> {
    pipeline::render_template_preview_rgba_jsb(template, width, height, seed).map_err(err)
}

/// `generateMarkovWord(namebase, seed, usedNames)`.
#[wasm_bindgen]
pub fn generate_markov_word(namebase: &[u8], seed: u32, used_names: &[u8]) -> Result<String, JsError> {
    pipeline::generate_markov_word_jsb(namebase, seed, used_names).map_err(err)
}

/// A decoded world kept in WASM memory, for the many per-settlement calls of city synthesis
/// (decoding the whole world for every city would cost more than synthesizing it).
#[wasm_bindgen]
pub struct WorldHandle {
    world: pipeline::LoadedWorld,
}

#[wasm_bindgen]
impl WorldHandle {
    #[wasm_bindgen(constructor)]
    pub fn new(state: &[u8]) -> Result<WorldHandle, JsError> {
        Ok(WorldHandle { world: pipeline::LoadedWorld::from_jsb(state).map_err(err)? })
    }

    /// Generates a world and keeps it resident in WASM memory for instant terrain tiling & synthesis.
    pub fn generate(
        params: &[u8],
        stop_before_transport: bool,
        on_progress: Option<js_sys::Function>,
    ) -> Result<WorldHandle, JsError> {
        let mut progress = |index: usize, end: bool| {
            if let Some(f) = &on_progress {
                let _ = f.call2(&JsValue::NULL, &JsValue::from(index as u32), &JsValue::from(end));
            }
        };
        Ok(WorldHandle {
            world: pipeline::LoadedWorld::generate_jsb(params, stop_before_transport, &mut progress).map_err(err)?,
        })
    }

    /// Runs stage 0 (`mesh`, single-threaded) so JS can overlap Rayon worker pool startup with mesh creation.
    pub fn generate_mesh(params: &[u8]) -> Result<WorldHandle, JsError> {
        Ok(WorldHandle { world: pipeline::LoadedWorld::generate_mesh_jsb(params).map_err(err)? })
    }

    /// Runs stages 1..=5 (`topology` through `routes-economies`) after `generate_mesh`.
    pub fn finish_generate(&mut self, stop_before_transport: bool, on_progress: Option<js_sys::Function>) {
        let mut progress = |index: usize, end: bool| {
            if let Some(f) = &on_progress {
                let _ = f.call2(&JsValue::NULL, &JsValue::from(index as u32), &JsValue::from(end));
            }
        };
        self.world.finish_generate(stop_before_transport, &mut progress);
    }

    /// Encodes the resident world to JSB bytes.
    pub fn encode_world_jsb(&self) -> Result<Vec<u8>, JsError> {
        self.world.to_jsb().map_err(err)
    }

    /// Encodes the resident world without heavy vector geometry (`landmassPolygons`,
    /// `rivers[i].waterPolygons`, `rivers[i].channels`) for fast first paint.
    pub fn encode_world_light_jsb(&mut self) -> Result<Vec<u8>, JsError> {
        self.world.encode_world_light_jsb().map_err(err)
    }

    /// Returns `[total_river_channels, total_river_water_polygons]` for deferred fingerprinting.
    pub fn deferred_river_counts(&self) -> Vec<u32> {
        self.world.deferred_river_counts()
    }

    /// Encodes only the heavy vector geometry omitted by `encode_world_light_jsb`.
    pub fn encode_heavy_geometry_jsb(&self) -> Result<Vec<u8>, JsError> {
        self.world.encode_heavy_geometry_jsb().map_err(err)
    }

    /// Compiles terrain field + 8 static vector layers + river water/bars + river lines in ONE call.
    pub fn compile_tile_bundle(&mut self, z: u32, x: u32, y: u32) -> Vec<u8> {
        self.world.compile_tile_bundle(z, x, y)
    }

    /// Rasterizes a `260×260` RGBA32F terrain field tile (`[elev, precip, temp, isLand]`) directly in WASM.
    pub fn build_terrain_field_tile(&mut self, z: u32, x: u32, y: u32) -> Vec<f32> {
        self.world.build_terrain_field_tile(z, x, y)
    }

    /// Pre-triangulates all river water polygons in parallel into an 8-byte-aligned LE binary buffer.
    pub fn pre_triangulate_rivers(&self) -> Vec<u8> {
        self.world.pre_triangulate_rivers()
    }

    /// Compiles clipped river water & gravel-bar GPU buffers for tile `(z, x, y)` directly in Rust/Rayon.
    pub fn compile_river_water_tile(&mut self, z: u32, x: u32, y: u32) -> Vec<u8> {
        self.world.compile_river_water_tile(z, x, y)
    }

    /// Compiles clipped & extruded river centerlines for tile `(z, x, y)` directly in Rust/Rayon.
    pub fn compile_river_lines_tile(&mut self, z: u32, x: u32, y: u32) -> Vec<u8> {
        self.world.compile_river_lines_tile(z, x, y)
    }

    /// Compiles all 8 static vector layers (`map-ocean`, `landmass`, `lakes`, `biomes`, `polities`,
    /// `coastlines`, `borders`, `map-frame`) for tile `(z, x, y)` directly in Rust/Rayon.
    pub fn compile_static_vector_tile(&mut self, z: u32, x: u32, y: u32) -> Vec<u8> {
        self.world.compile_static_vector_tile(z, x, y)
    }

    /// Completes transport networks in place on the resident world and returns its JSB bytes.
    pub fn complete_transport_networks(&mut self) -> Result<Vec<u8>, JsError> {
        self.world.complete_transport_networks_jsb().map_err(err)
    }

    /// Generates a Markov word from the resident world's namebase (avoids serializing the Namebase).
    pub fn generate_markov_word_by_id(&self, namebase_id: &str, seed: u32, used_names: &[u8]) -> Result<String, JsError> {
        self.world.generate_markov_word_by_id_jsb(namebase_id, seed, used_names).map_err(err)
    }

    /// `synthesizeSettlementGeometry(state, state.settlements[index])` as JSB.
    pub fn synthesize_settlement_geometry(&mut self, settlement_index: usize) -> Result<Vec<u8>, JsError> {
        self.world.synthesize_settlement_geometry_jsb(settlement_index).map_err(err)
    }

    /// `synthesizeRuralSiteGeometry(state, state.ruralSites[index])` as JSB.
    pub fn synthesize_rural_site_geometry(&mut self, site_index: usize) -> Result<Vec<u8>, JsError> {
        self.world.synthesize_rural_site_geometry_jsb(site_index).map_err(err)
    }
}

/// Fast zero-GC 2D polygon triangulation (`earcut`) in WASM.
#[wasm_bindgen]
pub fn earcut_2d(coords: &[f64], hole_indices: &[u32]) -> Vec<u32> {
    fmg_worldgen::earcut::earcut_2d(coords, hole_indices)
}
