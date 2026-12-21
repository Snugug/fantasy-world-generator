//! Shared Rust worker runtime for the Pure-Rust GPU-First WebGL2 renderer (`bakeoff_webgl2_gpu`):
//! camera projection, RTC chunk matrices & zero-alloc coverage resolution, exact std140 uniform
//! layouts, static Clean Atlas / Fantasy Parchment draw plans, and `FxHashMap`-backed LRU caching.

pub mod cache;
pub mod camera;
pub mod slots;
pub mod studio_palettes;
pub mod studio_plan;
pub mod studio_visibility;
pub mod theme;
pub mod uniforms;

#[cfg(test)]
mod tests;

pub use cache::{
    should_pin_zoom, LruTileCache, DEFAULT_PIN_MAX_ZOOM, DEFAULT_TILE_CACHE_CAPACITY,
};
pub use camera::{
    chunk_rtc_matrix_webgl2, clamp_lat, lon_lat_to_mercator, mercator_to_lon_lat, resolve_slots,
    resolve_slots_into, visible_world_bounds_nx_ny, CameraState, RenderSlot, TileKey,
    MAX_MERCATOR_LAT, TILE_EXTENT, TILE_PX,
};
pub use theme::{
    build_frame_uniforms, default_visibility_mask, post_process_for_theme, slice_draw_plan,
    slice_draw_plan_ref, studio_draw_plan_ref, theme_globals, LayerPassSpec,
};
pub use uniforms::{
    FrameUniforms, PassSource, PostProcessKind, ShaderFamily, StencilMode, StudioPassSpec,
    ThemeGlobals, ThemeId, TileDrawUniforms,
};

use std::sync::Arc;

use fmg_worldgen::bakeoff_tiles::{GlyphMetricsTable, SliceTileCache};
use fmg_worldgen::loaded_world::LoadedWorld;
use wasm_bindgen::prelude::*;

pub fn decode_glyph_atlas(packed_glyph_metrics: &[f32]) -> Arc<GlyphMetricsTable> {
    if packed_glyph_metrics.is_empty() {
        Arc::new(GlyphMetricsTable::ascii_default())
    } else {
        Arc::new(GlyphMetricsTable::from_packed_f32(packed_glyph_metrics))
    }
}

/// Shared prepared world + `SliceTileCache` generated during `worldGenMs` so the renderer builds
/// the full-world SDF glyph atlas (`extra_chars()`) while overlapping GLSL shader compilation
/// with world generation.
#[wasm_bindgen]
pub struct BakeoffPreparedWorld {
    world: Option<Arc<LoadedWorld>>,
    cache: Option<Arc<SliceTileCache>>,
}

#[wasm_bindgen]
impl BakeoffPreparedWorld {
    /// Generates a world from `GenerateWorldParams` JSB bytes and builds shared tile caches
    /// (including `ensure_tile_caches()`, WITHOUT capital pre-synthesis).
    pub fn generate(params_jsb: &[u8]) -> Result<BakeoffPreparedWorld, JsError> {
        let mut world = LoadedWorld::generate_jsb(params_jsb, &mut |_, _| {})
            .map_err(|e| JsError::new(&e))?;
        let cache = Arc::new(SliceTileCache::build(&mut world));
        Ok(Self {
            world: Some(Arc::new(world)),
            cache: Some(cache),
        })
    }

    /// Unique non-ASCII characters across world polity, city, river, and settlement names.
    pub fn extra_chars(&self) -> String {
        self.cache
            .as_ref()
            .map(|c| c.world_extra_chars().to_string())
            .unwrap_or_default()
    }

    /// Returns `[capital_lon, capital_lat]` for the largest rail-connected capital.
    pub fn capital_coords(&self) -> Vec<f64> {
        self.cache
            .as_ref()
            .map(|c| {
                let (lon, lat) = c.capital_coord();
                vec![lon, lat]
            })
            .unwrap_or_else(|| vec![0.0, 0.0])
    }
}

impl BakeoffPreparedWorld {
    /// Consumes the inner `Arc<LoadedWorld>` and `Arc<SliceTileCache>` for engine attachment.
    pub fn take_parts(&mut self) -> Result<(Arc<LoadedWorld>, Arc<SliceTileCache>), String> {
        let world = self
            .world
            .take()
            .ok_or_else(|| "BakeoffPreparedWorld already consumed".to_string())?;
        let cache = self
            .cache
            .take()
            .ok_or_else(|| "BakeoffPreparedWorld cache already consumed".to_string())?;
        Ok((world, cache))
    }
}
