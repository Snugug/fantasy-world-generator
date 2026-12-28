//! WASM entry points. Every world crosses the boundary as JSB bytes (`fmg_worldgen::jsb`), decoded on the
//! JS side by `packages/worldgen/src/jsb.ts`.

pub mod bakeoff_runtime;
pub mod bakeoff_webgl2_gpu;
mod glyph_atlas;
mod world_edits;

use std::rc::Rc;
use std::sync::Arc;

use bakeoff_runtime::decode_glyph_atlas;
use bakeoff_webgl2_gpu::BakeoffWebGl2GpuEngine;
use fmg_worldgen::bakeoff_tiles::SliceTileCache;
use fmg_worldgen::bakeoff_world_gpu::SceneWarmup;
use fmg_worldgen::glyph_atlas::GlyphAtlas;
use fmg_worldgen::pipeline;
use glyph_atlas::GlyphAtlasView;
use wasm_bindgen::prelude::*;

pub use wasm_bindgen_rayon::init_thread_pool;

/// Returns the active Rayon worker thread count (`1` where no pool was started, as in Node: Rayon then
/// runs on the calling thread).
#[wasm_bindgen]
pub fn thread_pool_size() -> usize {
    fmg_worldgen::parallel_thread_count()
}

fn err(e: impl std::fmt::Display) -> JsError {
    JsError::new(&e.to_string())
}

/// The JSB bytes of the world held by a snapshot from `WorldHandle::encode_world_snapshot`.
#[wasm_bindgen]
pub fn world_snapshot_to_jsb(snapshot: &[u8]) -> Result<Vec<u8>, JsError> {
    pipeline::LoadedWorld::snapshot_to_jsb(snapshot).map_err(err)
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

/// `renderTemplatePreviewRgba(template, width, height, seed)`.
#[wasm_bindgen]
pub fn render_template_preview_rgba(template: &[u8], width: u32, height: u32, seed: u32) -> Result<Vec<u8>, JsError> {
    pipeline::render_template_preview_rgba_jsb(template, width, height, seed).map_err(err)
}

/// `renderTemplatePreviewOptionsRgba(options)`.
#[wasm_bindgen]
pub fn render_template_preview_options_rgba(options: &[u8]) -> Result<Vec<u8>, JsError> {
    pipeline::render_template_preview_options_rgba_jsb(options).map_err(err)
}

/// `renderTemplatePreviewBatchRgba(options)`.
#[wasm_bindgen]
pub fn render_template_preview_batch_rgba(options: &[u8]) -> Result<Vec<u8>, JsError> {
    pipeline::render_template_preview_batch_rgba_jsb(options).map_err(err)
}

/// `generateMarkovWord(namebase, seed, usedNames)`.
#[wasm_bindgen]
pub fn generate_markov_word(namebase: &[u8], seed: u32, used_names: &[u8]) -> Result<String, JsError> {
    pipeline::generate_markov_word_jsb(namebase, seed, used_names).map_err(err)
}

/// A decoded world kept in WASM memory, shared lock-free (`Arc<LoadedWorld>`) across rendering,
/// spatial hit-testing, summaries, and per-settlement city synthesis.
#[wasm_bindgen]
pub struct WorldHandle {
    world: Arc<pipeline::LoadedWorld>,
    slice_cache: Option<Arc<SliceTileCache>>,
    /// The render scene being built on the pool since `start_render_warmup`.
    warmup: Option<SceneWarmup>,
    /// This world's glyph atlas, built when first asked for.
    glyph_atlas: Option<Rc<GlyphAtlas>>,
    /// Indexes of the edits last given to this world that did not apply.
    orphaned: Vec<u32>,
    /// Whether the last `rename_on_renderer` had to attach the world afresh.
    reattached: bool,
}

#[wasm_bindgen]
impl WorldHandle {
    #[wasm_bindgen(constructor)]
    pub fn new(state: &[u8]) -> Result<WorldHandle, JsError> {
        Ok(WorldHandle {
            world: Arc::new(pipeline::LoadedWorld::from_jsb(state).map_err(err)?),
            slice_cache: None,
            warmup: None,
            glyph_atlas: None,
            orphaned: Vec::new(),
            reattached: false,
        })
    }

    /// Generates a world and keeps it resident in WASM memory for instant rendering & synthesis.
    pub fn generate(params: &[u8], on_progress: Option<js_sys::Function>, edits: Option<Vec<u8>>) -> Result<WorldHandle, JsError> {
        let edits = world_edits::decode_edits(edits.as_deref())?;
        let mut progress = |index: usize, end: bool| {
            if let Some(f) = &on_progress {
                let _ = f.call2(&JsValue::NULL, &JsValue::from(index as u32), &JsValue::from(end));
            }
        };
        let (world, report) = pipeline::LoadedWorld::generate_jsb_with_edits(params, &edits, &mut progress).map_err(err)?;
        Ok(WorldHandle { world: Arc::new(world), slice_cache: None, warmup: None, glyph_atlas: None, orphaned: report.orphaned, reattached: false })
    }

    /// Runs stage 0 (`mesh`, single-threaded) so JS can overlap Rayon worker pool startup with mesh creation.
    pub fn generate_mesh(params: &[u8]) -> Result<WorldHandle, JsError> {
        Ok(WorldHandle {
            world: Arc::new(pipeline::LoadedWorld::generate_mesh_jsb(params).map_err(err)?),
            slice_cache: None,
            warmup: None,
            glyph_atlas: None,
            orphaned: Vec::new(),
            reattached: false,
        })
    }

    /// Runs stages 1..=5 (`topology` through `routes-economies`) after `generate_mesh`.
    /// Then applies the finish edits among `edits` (JSB of a canonical list), before any warm-up.
    pub fn finish_generate(&mut self, on_progress: Option<js_sys::Function>, edits: Option<Vec<u8>>) -> Result<(), JsError> {
        let edits = world_edits::decode_edits(edits.as_deref())?;
        let mut progress = |index: usize, end: bool| {
            if let Some(f) = &on_progress {
                let _ = f.call2(&JsValue::NULL, &JsValue::from(index as u32), &JsValue::from(end));
            }
        };
        let world = Arc::get_mut(&mut self.world)
            .ok_or_else(|| JsError::new("WorldHandle already shared with renderer"))?;
        self.orphaned = world.finish_generate_with_edits(&edits, &mut progress).orphaned;
        self.slice_cache = None;
        self.warmup = None;
        self.glyph_atlas = None;
        Ok(())
    }

    /// Starts building this world's render scene on the Rayon pool and returns at once, so the
    /// build overlaps whatever the caller does before `attach_to_renderer`, which collects it.
    pub fn start_render_warmup(&mut self) {
        if self.slice_cache.is_none() && self.warmup.is_none() {
            let metrics = decode_glyph_atlas(&self.atlas().packed_metrics());
            self.warmup = Some(SceneWarmup::start(Arc::clone(&self.world), metrics));
        }
    }

    fn atlas(&mut self) -> Rc<GlyphAtlas> {
        let world = &self.world;
        let atlas = self.glyph_atlas.get_or_insert_with(|| Rc::new(glyph_atlas::build_atlas(&world.glyph_atlas_charset())));
        Rc::clone(atlas)
    }

    /// The glyph atlas this world's labels and markers are drawn from: every character of its
    /// names. Built on the first call (or by `attach_to_renderer`) and kept.
    pub fn glyph_atlas(&mut self) -> GlyphAtlasView {
        GlyphAtlasView::new(self.atlas())
    }

    /// Attaches this resident `WorldHandle` directly to the Rust WebGL2 GPU-First renderer with
    /// zero `WorldState` duplication, with its glyph atlas. Returns `[min_lon, min_lat, max_lon, max_lat]`.
    pub fn attach_to_renderer(&mut self, engine: &mut BakeoffWebGl2GpuEngine) -> Result<Vec<f64>, JsError> {
        let atlas = self.atlas();
        let (metrics, width, height) = (atlas.packed_metrics(), atlas.width as u32, atlas.height as u32);
        if let Some(warm) = self.warmup.take().and_then(SceneWarmup::finish) {
            self.slice_cache = Some(Arc::clone(&warm.slice_cache));
            return engine.attach_warm_world(Arc::clone(&self.world), warm, &metrics, &atlas.texels, width, height);
        }
        let cache = Arc::clone(self.slice_cache.get_or_insert_with(|| Arc::new(SliceTileCache::build(&self.world))));
        engine.attach_loaded_world(Arc::clone(&self.world), cache, &metrics, &atlas.texels, width, height)
    }

    /// Encodes the resident world to JSB bytes.
    pub fn encode_world_jsb(&self) -> Result<Vec<u8>, JsError> {
        self.world.to_jsb().map_err(err)
    }

    /// The resident world as a snapshot (`fmg_worldgen::snapshot`): packed, not yet compressed.
    pub fn encode_world_snapshot(&self) -> Result<Vec<u8>, JsError> {
        self.world.to_snapshot().map_err(err)
    }

    /// Encodes the resident world without heavy vector geometry (`landmassPolygons`,
    /// `rivers[i].waterPolygons`, `rivers[i].channels`) for fast first paint.
    pub fn encode_world_light_jsb(&mut self) -> Result<Vec<u8>, JsError> {
        if let Some(world) = Arc::get_mut(&mut self.world) {
            world.encode_world_light_jsb().map_err(err)
        } else {
            self.world.to_jsb().map_err(err)
        }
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
    pub fn compile_tile_bundle(&self, z: u32, x: u32, y: u32) -> Vec<u8> {
        self.world.compile_tile_bundle(z, x, y)
    }

    /// Executes pure-Rust spatial hit-testing on the resident world and returns JSB `HitTestResult`.
    pub fn hit_test_jsb(&self, lon: f64, lat: f64, zoom: f64) -> Result<Vec<u8>, JsError> {
        self.world.hit_test_jsb(lon, lat, zoom).map_err(err)
    }

    /// Unique non-ASCII characters across world polity, settlement, ward, river, volcano, and rural names.
    pub fn world_extra_chars(&self) -> String {
        self.world.world_extra_chars()
    }

    /// Generates a Markov word from the resident world's namebase (avoids serializing the Namebase).
    pub fn generate_markov_word_by_id(&self, namebase_id: &str, seed: u32, used_names: &[u8]) -> Result<String, JsError> {
        self.world.generate_markov_word_by_id_jsb(namebase_id, seed, used_names).map_err(err)
    }

    /// `synthesizeSettlementGeometry(state, state.settlements[index])` as JSB.
    pub fn synthesize_settlement_geometry(&self, settlement_index: usize) -> Result<Vec<u8>, JsError> {
        self.world.synthesize_settlement_geometry_jsb(settlement_index).map_err(err)
    }

    /// `{ naturalLandmarks, lakeNames, lakeOutlines, volcanoSacredReligionIds }` as JSB.
    pub fn natural_landmarks_jsb(&self) -> Result<Vec<u8>, JsError> {
        self.world.natural_landmarks_jsb().map_err(err)
    }

    /// `Record<polityId, PolityGeoSummary>` as JSB.
    pub fn polity_geo_jsb(&self) -> Result<Vec<u8>, JsError> {
        self.world.polity_geo_jsb().map_err(err)
    }

    /// `Record<"polity:<id>" | "province:<id>" | "municipality:<id>", TerritoryGeographySummary>` as JSB.
    pub fn territory_geography_jsb(&self) -> Result<Vec<u8>, JsError> {
        self.world.territory_geography_jsb().map_err(err)
    }

    /// Interior country-label anchors as `[polityId, lon, lat, ...]`.
    pub fn polity_label_anchors(&self) -> Vec<f64> {
        self.world.polity_label_anchors()
    }

    /// Interior province-label anchors as `[provinceId, lon, lat, ...]`.
    pub fn province_label_anchors(&self) -> Vec<f64> {
        self.world.province_label_anchors()
    }

    /// Interior municipality-label anchors as `[municipalityId, lon, lat, ...]`.
    pub fn municipality_label_anchors(&self) -> Vec<f64> {
        self.world.municipality_label_anchors()
    }

    /// Ward and landmark positions of `state.settlements[index]` from its geometry's
    /// `[wards, landmarks]` JSB, as JSB `{ wards, landmarks }`.
    pub fn city_a11y_jsb(&self, settlement_index: usize, geometry: &[u8]) -> Result<Vec<u8>, JsError> {
        self.world.city_a11y_jsb(settlement_index, geometry).map_err(err)
    }

    /// `synthesizeRuralSiteGeometry(state, state.ruralSites[index])` as JSB.
    pub fn synthesize_rural_site_geometry(&self, site_index: usize) -> Result<Vec<u8>, JsError> {
        self.world.synthesize_rural_site_geometry_jsb(site_index).map_err(err)
    }

    /// Renders a single template preview reusing this resident world's mesh/elevations when matching.
    pub fn render_template_preview_rgba(&self, options: &[u8]) -> Result<Vec<u8>, JsError> {
        self.world.render_template_preview_rgba_jsb(options).map_err(err)
    }

    /// Renders a parallel batch of template previews reusing this resident world's mesh/elevations.
    pub fn render_template_preview_batch_rgba(&self, options: &[u8]) -> Result<Vec<u8>, JsError> {
        self.world.render_template_preview_batch_rgba_jsb(options).map_err(err)
    }
}

/// Fill triangles of many polygons in one call (see `fmg_worldgen::polygon_fill::fill_polygons`).
#[wasm_bindgen]
pub fn fill_polygons(coords: &[f64], ring_ends: &[u32], polygon_ends: &[u32]) -> Vec<u32> {
    fmg_worldgen::polygon_fill::fill_polygons(coords, ring_ends, polygon_ends)
}
