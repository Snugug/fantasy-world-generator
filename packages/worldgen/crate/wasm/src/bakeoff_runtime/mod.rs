//! Shared Rust worker runtime for the Issue #55 Pure-Rust 2×2 rendering bake-off (Candidates A,
//! B, C & D): camera projection, RTC chunk matrices & zero-alloc coverage resolution, exact
//! WGSL/std140 uniform layouts, static Clean Atlas / Fantasy Parchment draw plans, bounded
//! center-first `rayon::spawn` tile scheduling, and `FxHashMap`-backed LRU tile caching.

pub mod cache;
pub mod camera;
pub mod scheduler;
mod scheduler_queue;
pub mod slots;
pub mod theme;
pub mod uniforms;

#[cfg(test)]
mod tests;

pub use cache::{
    should_pin_zoom, LruTileCache, DEFAULT_PIN_MAX_ZOOM, DEFAULT_TILE_CACHE_CAPACITY,
};
pub use camera::{
    chunk_rtc_matrix_webgl2, chunk_rtc_matrix_webgpu, clamp_lat, lon_lat_to_mercator,
    mercator_to_lon_lat, resolve_slots, resolve_slots_into, visible_world_bounds_nx_ny,
    CameraState, RenderSlot, TileKey, MAX_MERCATOR_LAT, TILE_EXTENT, TILE_PX,
};
pub use scheduler::{now_ms, ReadyTile, TileScheduler};
pub use theme::{
    build_frame_uniforms, post_process_for_theme, slice_draw_plan, slice_draw_plan_ref,
    theme_globals, LayerPassSpec,
};
pub use uniforms::{
    FrameUniforms, PassSource, PostProcessKind, ShaderFamily, StencilMode, ThemeGlobals, ThemeId,
    TileDrawUniforms,
};

use std::sync::Arc;

use fmg_worldgen::bakeoff_tiles::{GlyphMetricsTable, SliceTileCache};
use fmg_worldgen::loaded_world::LoadedWorld;

fn decode_glyph_atlas(packed_glyph_metrics: &[f32]) -> Arc<GlyphMetricsTable> {
    if packed_glyph_metrics.is_empty() {
        Arc::new(GlyphMetricsTable::ascii_default())
    } else {
        Arc::new(GlyphMetricsTable::from_packed_f32(packed_glyph_metrics))
    }
}

/// Generates a world from `GenerateWorldParams` JSB bytes, initializes all tile caches and
/// `SliceTileCache`, and wraps everything in a `TileScheduler`.
pub fn init_bakeoff_scheduler_from_params(
    params_jsb: &[u8],
    packed_glyph_metrics: &[f32],
) -> Result<TileScheduler, String> {
    let mut world = LoadedWorld::generate_jsb(params_jsb, &mut |_, _| {})?;
    let cache = Arc::new(SliceTileCache::build(&mut world));
    let atlas = decode_glyph_atlas(packed_glyph_metrics);
    Ok(TileScheduler::new(Arc::new(world), cache, atlas))
}

/// Decodes an existing `WorldState` JSB payload into a `TileScheduler`.
pub fn init_bakeoff_scheduler_from_state(
    state_jsb: &[u8],
    packed_glyph_metrics: &[f32],
) -> Result<TileScheduler, String> {
    let mut world = LoadedWorld::from_jsb(state_jsb)?;
    let cache = Arc::new(SliceTileCache::build(&mut world));
    let atlas = decode_glyph_atlas(packed_glyph_metrics);
    Ok(TileScheduler::new(Arc::new(world), cache, atlas))
}
