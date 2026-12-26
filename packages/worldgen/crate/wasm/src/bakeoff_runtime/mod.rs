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
    chunk_rtc_matrix_webgl2, clamp_lat, lon_lat_to_mercator, mercator_to_lon_lat,
    resolve_slots_into, visible_world_bounds_nx_ny, CameraState, RenderSlot, TileKey,
    MAX_MERCATOR_LAT, TILE_EXTENT, TILE_PX,
};
pub use theme::{
    build_frame_uniforms, default_visibility_mask, post_process_for_theme, studio_draw_plan_ref,
    theme_globals,
};
pub use uniforms::{
    FrameUniforms, PostProcessKind, ShaderFamily, StencilMode, StudioPassSpec, ThemeGlobals,
    ThemeId, TileDrawUniforms,
};

use std::sync::Arc;

use fmg_worldgen::bakeoff_tiles::GlyphMetricsTable;

pub fn decode_glyph_atlas(packed_glyph_metrics: &[f32]) -> Arc<GlyphMetricsTable> {
    if packed_glyph_metrics.is_empty() {
        Arc::new(GlyphMetricsTable::ascii_default())
    } else {
        Arc::new(GlyphMetricsTable::from_packed_f32(packed_glyph_metrics))
    }
}
