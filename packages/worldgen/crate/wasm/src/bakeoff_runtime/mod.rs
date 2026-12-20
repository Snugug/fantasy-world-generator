//! Shared Rust worker runtime for the Issue #55 Phase 1 rendering bake-off (Candidates B & C):
//! camera projection & coverage resolution, exact WGSL/std140 uniform layouts, Clean Atlas /
//! Fantasy Parchment slice draw plans, non-blocking `rayon::spawn` tile scheduling, and bounded
//! LRU tile caching.

pub mod camera;
pub mod scheduler;
pub mod theme;
pub mod uniforms;

pub use camera::{
    clamp_lat, lon_lat_to_mercator, mercator_to_lon_lat, resolve_slots, CameraState, RenderSlot,
    TileKey, MAX_MERCATOR_LAT, TILE_EXTENT, TILE_PX,
};
pub use scheduler::{LruTileCache, ReadyTile, TileScheduler, DEFAULT_TILE_CACHE_CAPACITY};
pub use theme::{
    build_frame_uniforms, post_process_for_theme, slice_draw_plan, theme_globals, LayerPassSpec,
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
/// `SliceTileCache`, and wraps everything in a `TileScheduler` ready for Candidates B & C.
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

#[cfg(test)]
mod tests {
    use super::*;
    use fmg_worldgen::bakeoff_tiles::SliceLayerId;
    use fmg_worldgen::pipeline::{generate_world, GenerateWorldParams};
    use std::mem::{offset_of, size_of};
    use std::time::{Duration, Instant};

    fn mul_mat4_vec2(m: &[f32; 16], x: f32, y: f32) -> [f32; 4] {
        [
            m[0] * x + m[4] * y + m[12],
            m[1] * x + m[5] * y + m[13],
            m[2] * x + m[6] * y + m[14],
            m[3] * x + m[7] * y + m[15],
        ]
    }

    #[test]
    fn frame_uniforms_exact_128_byte_wgsl_layout() {
        assert_eq!(size_of::<FrameUniforms>(), 128);
        assert_eq!(offset_of!(FrameUniforms, viewport_size), 0);
        assert_eq!(offset_of!(FrameUniforms, zoom), 8);
        assert_eq!(offset_of!(FrameUniforms, pixel_ratio), 12);
        assert_eq!(offset_of!(FrameUniforms, sun_dir), 16);
        assert_eq!(offset_of!(FrameUniforms, px_per_meter), 24);
        assert_eq!(offset_of!(FrameUniforms, time), 28);
        assert_eq!(offset_of!(FrameUniforms, theme_mode), 32);
        assert_eq!(offset_of!(FrameUniforms, _pad0), 36);
        assert_eq!(offset_of!(FrameUniforms, grain_strength), 40);
        assert_eq!(offset_of!(FrameUniforms, vignette_strength), 44);
        assert_eq!(offset_of!(FrameUniforms, ocean_bg_color), 48);
        assert_eq!(offset_of!(FrameUniforms, ocean_color), 64);
        assert_eq!(offset_of!(FrameUniforms, lake_color), 80);
        assert_eq!(offset_of!(FrameUniforms, salt_lake_color), 96);
        assert_eq!(offset_of!(FrameUniforms, shallow_tint), 112);
    }

    #[test]
    fn tile_draw_uniforms_exact_192_byte_wgsl_layout() {
        assert_eq!(size_of::<TileDrawUniforms>(), 192);
        assert_eq!(offset_of!(TileDrawUniforms, tile_matrix), 0);
        assert_eq!(offset_of!(TileDrawUniforms, tile_coord), 64);
        assert_eq!(offset_of!(TileDrawUniforms, params0), 80);
        assert_eq!(offset_of!(TileDrawUniforms, params1), 96);
        assert_eq!(offset_of!(TileDrawUniforms, color_a), 112);
        assert_eq!(offset_of!(TileDrawUniforms, color_b), 128);
        assert_eq!(offset_of!(TileDrawUniforms, color_c), 144);
        assert_eq!(offset_of!(TileDrawUniforms, extra), 160);
        assert_eq!(offset_of!(TileDrawUniforms, _pad1), 176);
    }

    #[test]
    fn webgpu_matrix_maps_unit_tile_to_native_top_down_ndc() {
        let cam = CameraState {
            center_lon: 0.0,
            center_lat: 0.0,
            zoom: 0.0,
            width_px: 512.0,
            height_px: 512.0,
            dpr: 1.0,
            planet_radius_m: 6_371_008.8,
        };
        let m = cam.tile_matrix_webgpu(TileKey::new(0, 0, 0));
        let tl = mul_mat4_vec2(&m, 0.0, 0.0);
        let br = mul_mat4_vec2(&m, 4096.0, 4096.0);
        assert!((tl[0] - (-1.0)).abs() < 1e-6 && (tl[1] - 1.0).abs() < 1e-6 && tl[2].abs() < 1e-6);
        assert!((br[0] - 1.0).abs() < 1e-6 && (br[1] - (-1.0)).abs() < 1e-6 && br[2].abs() < 1e-6);
    }

    #[test]
    fn webgl2_matrix_matches_camera_ts_formula() {
        let cam = CameraState {
            center_lon: 12.5,
            center_lat: 37.25,
            zoom: 5.4,
            width_px: 1280.0,
            height_px: 720.0,
            dpr: 2.0,
            planet_radius_m: 6_371_008.8,
        };
        let coord = TileKey::new(5, 17, 12);
        let m = cam.tile_matrix_webgl2(coord);

        let wp = 512.0 * 2.0_f64.powf(cam.zoom);
        let tile_scale = 32.0;
        let tile_screen_px = wp / tile_scale;
        let [cx, cy] = lon_lat_to_mercator(cam.center_lon, cam.center_lat);
        let ox = (coord.x as f64 / tile_scale - cx) * wp + cam.width_px * 0.5;
        let oy = (coord.y as f64 / tile_scale - cy) * wp + cam.height_px * 0.5;
        let expected = [
            ((tile_screen_px / 4096.0) * (2.0 / cam.width_px)) as f32,
            (-(tile_screen_px / 4096.0) * (2.0 / cam.height_px)) as f32,
            ((ox / cam.width_px) * 2.0 - 1.0) as f32,
            (1.0 - (oy / cam.height_px) * 2.0) as f32,
        ];
        assert!((m[0] - expected[0]).abs() < 1e-6);
        assert!((m[5] - expected[1]).abs() < 1e-6);
        assert!((m[12] - expected[2]).abs() < 1e-6);
        assert!((m[13] - expected[3]).abs() < 1e-6);
    }

    #[test]
    fn resolve_slots_falls_back_to_ancestor_and_reports_missing() {
        let cam = CameraState {
            center_lon: 0.0,
            center_lat: 0.0,
            zoom: 2.0,
            width_px: 512.0,
            height_px: 512.0,
            dpr: 1.0,
            planet_radius_m: 6_371_008.8,
        };
        let root = TileKey::new(0, 0, 0);
        let (slots, missing) = resolve_slots(&cam, &|k| k == root, 4);
        assert!(!missing.is_empty());
        assert!(!slots.is_empty());
        assert!(slots.iter().all(|s| s.data == root && !s.is_exact()));
    }

    #[test]
    fn draw_plan_covers_all_22_slice_layers_and_synchronized_rail_passes() {
        for theme in [ThemeId::CleanAtlas, ThemeId::FantasyParchment] {
            let plan = slice_draw_plan(theme);
            assert_eq!(plan.len(), 33);
            for layer in SliceLayerId::ALL {
                assert!(plan.iter().any(|p| p.source == PassSource::Mesh(layer)), "missing {layer:?}");
            }
            assert!(plan.iter().any(|p| p.source == PassSource::Terrain));
            let rail_passes: Vec<(&str, f32)> = plan
                .iter()
                .filter(|p| p.id == "city-rail-tracks" || p.id == "rails")
                .map(|p| (p.id, p.road_pass))
                .collect();
            assert_eq!(
                rail_passes,
                vec![
                    ("city-rail-tracks", 4.0),
                    ("rails", 4.0),
                    ("city-rail-tracks", 5.0),
                    ("rails", 5.0),
                    ("city-rail-tracks", 6.0),
                    ("rails", 6.0),
                ]
            );
        }
    }

    #[test]
    fn lru_tile_cache_evicts_least_recently_used_entry() {
        let mut cache = LruTileCache::new(2);
        let k0 = TileKey::new(4, 0, 0);
        let k1 = TileKey::new(4, 1, 0);
        let k2 = TileKey::new(4, 2, 0);

        assert!(cache.insert(k0, 10u32).is_empty());
        assert!(cache.insert(k1, 20u32).is_empty());
        assert_eq!(cache.get(k0), Some(&10));
        let evicted = cache.insert(k2, 30u32);
        assert_eq!(evicted, vec![(k1, 20)]);
        assert!(cache.contains(k0) && cache.contains(k2) && !cache.contains(k1));
    }

    #[test]
    fn tile_scheduler_deduplicates_and_delivers_via_rayon_spawn() {
        let params = GenerateWorldParams {
            world_seed: 2026,
            target_cell_count: Some(500),
            ..Default::default()
        };
        let mut loaded = LoadedWorld::from_state(generate_world(&params, &mut |_, _| {}));
        let slice_cache = Arc::new(SliceTileCache::build(&mut loaded));
        let world = Arc::new(loaded);
        let atlas = Arc::new(GlyphMetricsTable::ascii_default());
        let scheduler = TileScheduler::new(world, slice_cache, atlas);

        let key = TileKey::new(4, 8, 8);
        assert!(scheduler.request_tile(key));
        assert!(!scheduler.request_tile(key));

        let deadline = Instant::now() + Duration::from_secs(10);
        let mut delivered = Vec::new();
        while delivered.is_empty() && Instant::now() < deadline {
            delivered.extend(scheduler.drain_ready(4));
            if delivered.is_empty() {
                std::thread::sleep(Duration::from_millis(5));
            }
        }
        assert_eq!(delivered.len(), 1);
        assert_eq!(delivered[0].key, key);
        assert_eq!(delivered[0].tile.terrain_rgba32f.len(), 260 * 260 * 4);
        assert_eq!(scheduler.pending_count(), 0);
    }
}
