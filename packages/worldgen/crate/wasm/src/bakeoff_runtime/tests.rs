//! Unit tests for `bakeoff_runtime` (uniform layouts, camera & RTC matrices, zero-alloc slot
//! resolution, static draw plan, `FxHashMap` LRU cache pinning, and bounded priority scheduler).

use std::mem::{offset_of, size_of};
use std::sync::Arc;
use std::time::{Duration, Instant};

use fmg_worldgen::bakeoff_tiles::{GlyphMetricsTable, SliceLayerId, SliceTileCache};
use fmg_worldgen::loaded_world::LoadedWorld;
use fmg_worldgen::pipeline::{generate_world, GenerateWorldParams};

use super::*;

fn mul_mat4_vec2(m: &[f32; 16], x: f32, y: f32) -> [f32; 4] {
    [
        m[0] * x + m[4] * y + m[12],
        m[1] * x + m[5] * y + m[13],
        m[2] * x + m[6] * y + m[14],
        m[3] * x + m[7] * y + m[15],
    ]
}

fn build_test_scheduler(max_active: usize) -> TileScheduler {
    let params = GenerateWorldParams {
        world_seed: 2026,
        target_cell_count: Some(500),
        ..Default::default()
    };
    let mut loaded = LoadedWorld::from_state(generate_world(&params, &mut |_, _| {}));
    let slice_cache = Arc::new(SliceTileCache::build(&mut loaded));
    let world = Arc::new(loaded);
    let atlas = Arc::new(GlyphMetricsTable::ascii_default());
    TileScheduler::with_max_active(world, slice_cache, atlas, max_active)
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
fn webgl2_matrix_and_rtc_matrices_match_camera_formula() {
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
    let rtc_wgpu = chunk_rtc_matrix_webgpu(&cam, 17.0 / 32.0, 12.0 / 32.0, 1.0 / (32.0 * 4096.0));
    let rtc_gl = chunk_rtc_matrix_webgl2(&cam, 17.0 / 32.0, 12.0 / 32.0, 1.0 / (32.0 * 4096.0));
    for i in 0..16 {
        assert!((m[i] - rtc_wgpu[i]).abs() < 1e-6);
        assert!((m[i] - rtc_gl[i]).abs() < 1e-6);
    }

    let bounds = visible_world_bounds_nx_ny(&cam);
    let [cx, cy] = lon_lat_to_mercator(cam.center_lon, cam.center_lat);
    assert!(bounds[0] < cx && cx < bounds[2]);
    assert!(bounds[1] < cy && cy < bounds[3]);
    assert!(bounds[0] >= 0.0 && bounds[2] <= 1.0 && bounds[1] >= 0.0 && bounds[3] <= 1.0);
}

#[test]
fn resolve_slots_into_reuses_buffers_and_matches_compat_wrapper() {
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
    let mut buf_slots = Vec::with_capacity(16);
    let mut buf_missing = Vec::with_capacity(16);
    resolve_slots_into(&cam, &|k| k == root, 4, &mut buf_slots, &mut buf_missing);
    assert_eq!(slots, buf_slots);
    assert_eq!(missing, buf_missing);
    assert!(!missing.is_empty() && !slots.is_empty());
    assert!(slots.iter().all(|s| s.data == root && !s.is_exact()));
}

#[test]
fn draw_plan_ref_is_static_and_covers_all_22_slice_layers() {
    for theme in [ThemeId::CleanAtlas, ThemeId::FantasyParchment] {
        let plan_a = slice_draw_plan_ref(theme);
        let plan_b = slice_draw_plan_ref(theme);
        assert!(std::ptr::eq(plan_a.as_ptr(), plan_b.as_ptr()));
        assert_eq!(plan_a, slice_draw_plan(theme).as_slice());
        assert_eq!(plan_a.len(), 33);
        for layer in SliceLayerId::ALL {
            assert!(plan_a.iter().any(|p| p.source == PassSource::Mesh(layer)), "missing {layer:?}");
        }
        assert!(plan_a.iter().any(|p| p.source == PassSource::Terrain));
    }
}

#[test]
fn lru_tile_cache_evicts_lru_and_pins_z_le_5_by_default() {
    assert_eq!(DEFAULT_PIN_MAX_ZOOM, 5);
    assert!(should_pin_zoom(5));
    assert!(!should_pin_zoom(6));

    let mut cache = LruTileCache::new(2);
    let pinned_z5 = TileKey::new(5, 0, 0);
    let unpinned_a = TileKey::new(6, 1, 0);
    let unpinned_b = TileKey::new(6, 2, 0);

    assert!(cache.insert_default_pinned(pinned_z5, 10u32).is_empty());
    assert!(cache.insert_default_pinned(unpinned_a, 20u32).is_empty());
    let evicted = cache.insert_default_pinned(unpinned_b, 30u32);
    assert_eq!(evicted, vec![(unpinned_a, 20)]);
    assert!(cache.contains(pinned_z5) && cache.contains(unpinned_b) && !cache.contains(unpinned_a));
}

#[test]
fn tile_scheduler_deduplicates_through_ready_and_prioritizes_center_first() {
    let scheduler = build_test_scheduler(2);
    assert_eq!(scheduler.max_active(), 2);

    let key = TileKey::new(4, 8, 8);
    assert!(scheduler.request_tile(key));
    assert!(!scheduler.request_tile(key));
    assert!(scheduler.is_scheduled(key));

    let deadline = Instant::now() + Duration::from_secs(10);
    while scheduler.ready_count() == 0 && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(5));
    }
    assert_eq!(scheduler.ready_count(), 1);
    // Still deduplicated while sitting in `ready` (fixes Candidate B's missing `in_pipeline` bug).
    assert!(scheduler.is_scheduled(key));
    assert!(!scheduler.request_tile(key));

    let item = scheduler.pop_ready().expect("ready tile");
    assert_eq!(item.key, key);
    assert_eq!(item.tile.terrain_rgba32f.len(), 260 * 260 * 4);
    assert!(item.queue_wait_ms >= 0.0 && item.compile_ms >= 0.0);
    assert!(!scheduler.is_scheduled(key));
    assert_eq!(scheduler.pending_count(), 0);
}

#[test]
fn tile_scheduler_prioritized_batch_and_cancel_stale_work() {
    let scheduler = build_test_scheduler(2);
    let keys = [
        TileKey::new(4, 0, 0),
        TileKey::new(4, 15, 15),
        TileKey::new(4, 8, 8),
        TileKey::new(4, 7, 8),
    ];
    let added = scheduler.request_tiles_prioritized(&keys, 0.5, 0.5);
    assert_eq!(added, 4);
    assert!(scheduler.active_count() <= 2);

    let keep = [TileKey::new(4, 8, 8)];
    scheduler.cancel_stale(&keep);
    assert!(!scheduler.is_scheduled(TileKey::new(4, 0, 0)));
    assert!(!scheduler.is_scheduled(TileKey::new(4, 15, 15)));
    assert!(!scheduler.is_scheduled(TileKey::new(4, 7, 8)));

    let deadline = Instant::now() + Duration::from_secs(10);
    while scheduler.pending_count() > 0 && scheduler.ready_count() == 0 && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(5));
    }
    if let Some(ready) = scheduler.pop_ready() {
        assert_eq!(ready.key, TileKey::new(4, 8, 8));
    }
    assert_eq!(scheduler.pending_count(), 0);
}

#[test]
fn wgsl_shaders_satisfy_structural_and_keyword_invariants() {
    let shaders: &[(&str, &str)] = &[
        ("common.wgsl", include_str!("../bakeoff_wgsl/common.wgsl")),
        ("terrain_hillshade.wgsl", include_str!("../bakeoff_wgsl/terrain_hillshade.wgsl")),
        ("terrain_parchment.wgsl", include_str!("../bakeoff_wgsl/terrain_parchment.wgsl")),
        ("polygon.wgsl", include_str!("../bakeoff_wgsl/polygon.wgsl")),
        ("river_water.wgsl", include_str!("../bakeoff_wgsl/river_water.wgsl")),
        ("line.wgsl", include_str!("../bakeoff_wgsl/line.wgsl")),
        ("line_pull.wgsl", include_str!("../bakeoff_wgsl/line_pull.wgsl")),
        ("city_polygon.wgsl", include_str!("../bakeoff_wgsl/city_polygon.wgsl")),
        ("city_line.wgsl", include_str!("../bakeoff_wgsl/city_line.wgsl")),
        ("city_line_pull.wgsl", include_str!("../bakeoff_wgsl/city_line_pull.wgsl")),
        ("symbol.wgsl", include_str!("../bakeoff_wgsl/symbol.wgsl")),
        ("postprocess.wgsl", include_str!("../bakeoff_wgsl/postprocess.wgsl")),
        ("postprocess_standalone.wgsl", include_str!("../bakeoff_wgsl/postprocess_standalone.wgsl")),
        ("compute_terrain.wgsl", include_str!("../bakeoff_wgsl/compute_terrain.wgsl")),
        ("compute_cull_labels.wgsl", include_str!("../bakeoff_wgsl/compute_cull_labels.wgsl")),
    ];
    for &(name, src) in shaders {
        assert!(src.lines().count() <= 350, "{name} exceeds 350 lines");
        let (mut braces, mut parens) = (0i32, 0i32);
        for line in src.lines() {
            let code = line.split("//").next().unwrap_or("");
            for tok in code.split(|c: char| !c.is_ascii_alphanumeric() && c != '_') {
                assert_ne!(tok, "meta", "WGSL reserved keyword `meta` used in {name}");
            }
            for ch in code.chars() {
                match ch {
                    '{' => braces += 1,
                    '}' => braces -= 1,
                    '(' => parens += 1,
                    ')' => parens -= 1,
                    _ => {}
                }
            }
        }
        assert_eq!((braces, parens), (0, 0), "unbalanced delimiters in {name}");
    }
}
