//! WASM entry points. Every world crosses the boundary as JSB bytes (`fmg_worldgen::jsb`), decoded on the
//! JS side by `packages/worldgen/src/jsb.ts`.

pub mod bakeoff_runtime;
pub mod bakeoff_webgl2;
pub mod bakeoff_webgl2_gpu;
pub mod bakeoff_webgpu;
pub mod bakeoff_webgpu_gpu;

use fmg_worldgen::bakeoff_tiles::{
    compile_clipped_segments, export_terrain_gpu_tables, GlyphMetricsTable, RawMesh, SliceLayerId,
    SliceTileCache,
};
use fmg_worldgen::pipeline;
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
    bakeoff_slice_cache: Option<SliceTileCache>,
    bakeoff_glyph_atlas: Option<GlyphMetricsTable>,
}

fn set_prop(obj: &js_sys::Object, key: &str, val: JsValue) {
    let _ = js_sys::Reflect::set(obj, &JsValue::from_str(key), &val);
}

fn raw_mesh_to_js(mesh: &RawMesh) -> js_sys::Object {
    let out = js_sys::Object::new();
    set_prop(&out, "vertices", js_sys::Float32Array::from(mesh.vertices.as_slice()).into());
    set_prop(&out, "indices", js_sys::Uint32Array::from(mesh.indices.as_slice()).into());
    out
}

#[wasm_bindgen]
impl WorldHandle {
    #[wasm_bindgen(constructor)]
    pub fn new(state: &[u8]) -> Result<WorldHandle, JsError> {
        Ok(WorldHandle {
            world: pipeline::LoadedWorld::from_jsb(state).map_err(err)?,
            bakeoff_slice_cache: None,
            bakeoff_glyph_atlas: None,
        })
    }

    /// Generates a world and keeps it resident in WASM memory for instant terrain tiling & synthesis.
    pub fn generate(params: &[u8], on_progress: Option<js_sys::Function>) -> Result<WorldHandle, JsError> {
        let mut progress = |index: usize, end: bool| {
            if let Some(f) = &on_progress {
                let _ = f.call2(&JsValue::NULL, &JsValue::from(index as u32), &JsValue::from(end));
            }
        };
        Ok(WorldHandle {
            world: pipeline::LoadedWorld::generate_jsb(params, &mut progress).map_err(err)?,
            bakeoff_slice_cache: None,
            bakeoff_glyph_atlas: None,
        })
    }

    /// Runs stage 0 (`mesh`, single-threaded) so JS can overlap Rayon worker pool startup with mesh creation.
    pub fn generate_mesh(params: &[u8]) -> Result<WorldHandle, JsError> {
        Ok(WorldHandle {
            world: pipeline::LoadedWorld::generate_mesh_jsb(params).map_err(err)?,
            bakeoff_slice_cache: None,
            bakeoff_glyph_atlas: None,
        })
    }

    /// Runs stages 1..=5 (`topology` through `routes-economies`) after `generate_mesh`.
    pub fn finish_generate(&mut self, on_progress: Option<js_sys::Function>) {
        let mut progress = |index: usize, end: bool| {
            if let Some(f) = &on_progress {
                let _ = f.call2(&JsValue::NULL, &JsValue::from(index as u32), &JsValue::from(end));
            }
        };
        self.world.finish_generate(&mut progress);
        self.bakeoff_slice_cache = None;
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

    /// Generates a Markov word from the resident world's namebase (avoids serializing the Namebase).
    pub fn generate_markov_word_by_id(&self, namebase_id: &str, seed: u32, used_names: &[u8]) -> Result<String, JsError> {
        self.world.generate_markov_word_by_id_jsb(namebase_id, seed, used_names).map_err(err)
    }

    /// `synthesizeSettlementGeometry(state, state.settlements[index])` as JSB.
    pub fn synthesize_settlement_geometry(&mut self, settlement_index: usize) -> Result<Vec<u8>, JsError> {
        self.world.synthesize_settlement_geometry_jsb(settlement_index).map_err(err)
    }

    /// `{ naturalLandmarks, lakeNames, lakeOutlines, volcanoSacredReligionIds }` as JSB.
    pub fn natural_landmarks_jsb(&mut self) -> Result<Vec<u8>, JsError> {
        self.world.natural_landmarks_jsb().map_err(err)
    }

    /// `Record<polityId, PolityGeoSummary>` as JSB.
    pub fn polity_geo_jsb(&self) -> Result<Vec<u8>, JsError> {
        self.world.polity_geo_jsb().map_err(err)
    }

    /// `Record<"polity:<id>" | "province:<id>" | "municipality:<id>", TerritoryGeographySummary>` as JSB.
    pub fn territory_geography_jsb(&mut self) -> Result<Vec<u8>, JsError> {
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
    pub fn synthesize_rural_site_geometry(&mut self, site_index: usize) -> Result<Vec<u8>, JsError> {
        self.world.synthesize_rural_site_geometry_jsb(site_index).map_err(err)
    }

    /// Initializes tile caches + `SliceTileCache` + glyph metrics for Candidate A and returns
    /// `[capital_lon, capital_lat, bounds_min_lon, bounds_min_lat, bounds_max_lon, bounds_max_lat]`.
    pub fn bakeoff_init_slice_cache(&mut self, packed_glyph_metrics: &[f32]) -> Vec<f64> {
        let cache = SliceTileCache::build(&mut self.world);
        let (cap_lon, cap_lat) = cache.capital_coord();
        let atlas = if packed_glyph_metrics.is_empty() {
            GlyphMetricsTable::ascii_default()
        } else {
            GlyphMetricsTable::from_packed_f32(packed_glyph_metrics)
        };
        self.bakeoff_slice_cache = Some(cache);
        self.bakeoff_glyph_atlas = Some(atlas);
        let b = &self.world.state.meta.bounds;
        vec![cap_lon, cap_lat, b.min_lon, b.min_lat, b.max_lon, b.max_lat]
    }

    /// Exports immutable world-level terrain tables as flat JS TypedArrays for Candidate A's
    /// one-time WebGPU `terrain_compute.wgsl` storage buffer upload.
    pub fn bakeoff_export_terrain_gpu_tables(&mut self) -> js_sys::Object {
        self.world.ensure_tile_caches();
        let t = export_terrain_gpu_tables(&self.world);
        let out = js_sys::Object::new();
        set_prop(&out, "bounds", js_sys::Float32Array::from(&t.bounds[..]).into());
        set_prop(&out, "cellCount", JsValue::from(t.cell_count));
        set_prop(&out, "realCellCount", JsValue::from(t.real_cell_count));
        set_prop(&out, "decayScale", JsValue::from(t.decay_scale));
        set_prop(&out, "avgSpacing", JsValue::from(t.avg_spacing));
        set_prop(&out, "planetRadiusMeters", JsValue::from(self.world.state.meta.planet_radius_meters));
        set_prop(&out, "cellData", js_sys::Float32Array::from(t.cell_data.as_slice()).into());
        set_prop(&out, "triIndices", js_sys::Uint32Array::from(t.tri_indices.as_slice()).into());
        set_prop(&out, "gridOffsets", js_sys::Uint32Array::from(t.grid_offsets.as_slice()).into());
        set_prop(&out, "gridTris", js_sys::Uint32Array::from(t.grid_tris.as_slice()).into());
        set_prop(&out, "volcanoSpecs", js_sys::Float32Array::from(t.volcano_specs.as_slice()).into());
        set_prop(&out, "escarpments", js_sys::Float32Array::from(t.escarpments.as_slice()).into());
        out
    }

    /// Compiles Candidate A's per-tile polygons, symbols, and 16-float clipped line segments:
    /// `{ polygons, symbols, lineSegments }`.
    pub fn bakeoff_compile_clipped_segments(&mut self, z: u32, x: u32, y: u32) -> js_sys::Object {
        if self.bakeoff_slice_cache.is_none() {
            self.bakeoff_slice_cache = Some(SliceTileCache::build(&mut self.world));
        }
        let atlas = self.bakeoff_glyph_atlas.get_or_insert_with(GlyphMetricsTable::ascii_default);
        let cache = self.bakeoff_slice_cache.as_ref().unwrap();
        let bundle = compile_clipped_segments(&self.world, cache, atlas, z, x, y);

        let polygons = js_sys::Object::new();
        for layer in SliceLayerId::POLYGON_LAYERS {
            let mesh = &bundle.cpu_meshes[layer.index()];
            if !mesh.is_empty() {
                set_prop(&polygons, layer.as_str(), raw_mesh_to_js(mesh).into());
            }
        }
        let symbols = js_sys::Object::new();
        for layer in SliceLayerId::SYMBOL_LAYERS {
            let mesh = &bundle.cpu_meshes[layer.index()];
            if !mesh.is_empty() {
                set_prop(&symbols, layer.as_str(), raw_mesh_to_js(mesh).into());
            }
        }
        let line_segments = js_sys::Object::new();
        for layer in SliceLayerId::LINE_LAYERS {
            let segs = bundle.line_segments_for(layer);
            if !segs.is_empty() {
                set_prop(&line_segments, layer.as_str(), js_sys::Float32Array::from(segs).into());
            }
        }

        let out = js_sys::Object::new();
        set_prop(&out, "polygons", polygons.into());
        set_prop(&out, "symbols", symbols.into());
        set_prop(&out, "lineSegments", line_segments.into());
        out
    }
}

/// Fill triangles of many polygons in one call (see `fmg_worldgen::polygon_fill::fill_polygons`).
#[wasm_bindgen]
pub fn fill_polygons(coords: &[f64], ring_ends: &[u32], polygon_ends: &[u32]) -> Vec<u32> {
    fmg_worldgen::polygon_fill::fill_polygons(coords, ring_ends, polygon_ends)
}
