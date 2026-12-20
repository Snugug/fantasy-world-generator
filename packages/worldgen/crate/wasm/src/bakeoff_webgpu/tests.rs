//! Native Rust unit tests for non-GPU Candidate B logic (256-byte row alignment, dynamic UBO
//! offset alignment, zero-copy slice-to-bytes views, bundle cache key/invalidation, pipeline keys).

use std::collections::HashSet;

use crate::bakeoff_runtime::{
    slice_draw_plan, RenderSlot, ShaderFamily, StencilMode, ThemeId, TileKey,
};

use super::bundles::{zoom_visibility_mask, BundleCacheKey};
use super::device::{
    align_up, aligned_rgba_bytes_per_row, dynamic_ubo_stride, f32_slice_as_bytes,
    u32_slice_as_bytes, TILE_UBO_SIZE,
};
use super::pipelines::ScenePipelineKey;

#[test]
fn row_alignment_matches_webgpu_256_byte_requirement() {
    assert_eq!(align_up(0, 256), 0);
    assert_eq!(align_up(1, 256), 256);
    assert_eq!(align_up(256, 256), 256);
    assert_eq!(align_up(257, 256), 512);
    assert_eq!(aligned_rgba_bytes_per_row(1280), 5120);
    assert_eq!(aligned_rgba_bytes_per_row(100), 512);
    assert_eq!(aligned_rgba_bytes_per_row(64), 256);
    assert_eq!(aligned_rgba_bytes_per_row(65), 512);
    assert_eq!(aligned_rgba_bytes_per_row(1280) % 256, 0);
    assert_eq!(aligned_rgba_bytes_per_row(1366) % 256, 0);
}

#[test]
fn dynamic_uniform_stride_respects_256_floor_and_device_limit() {
    assert_eq!(TILE_UBO_SIZE, 192);
    assert_eq!(dynamic_ubo_stride(64), 256);
    assert_eq!(dynamic_ubo_stride(256), 256);
    assert_eq!(dynamic_ubo_stride(512), 512);
}

#[test]
fn slice_to_bytes_helpers_preserve_exact_little_endian_payload() {
    let floats = [1.0_f32, -2.5_f32];
    let fbytes = f32_slice_as_bytes(&floats);
    assert_eq!(fbytes.len(), 8);
    assert_eq!(&fbytes[0..4], &1.0_f32.to_ne_bytes());
    assert_eq!(&fbytes[4..8], &(-2.5_f32).to_ne_bytes());

    let ints = [0x11223344_u32, 0xAABBCCDD_u32];
    let ibytes = u32_slice_as_bytes(&ints);
    assert_eq!(ibytes.len(), 8);
    assert_eq!(&ibytes[0..4], &0x11223344_u32.to_ne_bytes());
    assert_eq!(&ibytes[4..8], &0xAABBCCDD_u32.to_ne_bytes());
}

#[test]
fn bundle_cache_key_invalidates_on_theme_zoom_generation_or_exactness() {
    let plan_clean = slice_draw_plan(ThemeId::CleanAtlas);
    let mask_z5 = zoom_visibility_mask(&plan_clean, 5.0);
    let mask_z145 = zoom_visibility_mask(&plan_clean, 14.5);
    assert_ne!(mask_z5, mask_z145);
    assert_eq!(mask_z5, zoom_visibility_mask(&plan_clean, 5.5));

    let k0 = TileKey::new(5, 10, 12);
    let k1 = TileKey::new(5, 11, 12);
    let slot = |view, data| RenderSlot {
        view,
        data,
        scissor_gl: [0, 0, 100, 100],
        scissor_wgpu: [0, 0, 100, 100],
        matrix_gl: [0.0; 16],
        matrix_wgpu: [0.0; 16],
    };
    let s_exact = vec![slot(k0, k0), slot(k1, k1)];
    let s_fallback = vec![slot(k0, k0), slot(k1, TileKey::new(4, 5, 6))];

    let key_a = BundleCacheKey::build(ThemeId::CleanAtlas, mask_z5, &s_exact, |_| 1);
    let key_same = BundleCacheKey::build(ThemeId::CleanAtlas, mask_z5, &s_exact, |_| 1);
    let key_theme = BundleCacheKey::build(ThemeId::FantasyParchment, mask_z5, &s_exact, |_| 1);
    let key_zoom = BundleCacheKey::build(ThemeId::CleanAtlas, mask_z145, &s_exact, |_| 1);
    let key_gen = BundleCacheKey::build(ThemeId::CleanAtlas, mask_z5, &s_exact, |k| {
        if k == k1 { 2 } else { 1 }
    });
    let key_fb = BundleCacheKey::build(ThemeId::CleanAtlas, mask_z5, &s_fallback, |_| 1);

    assert_eq!(key_a, key_same);
    assert_ne!(key_a, key_theme);
    assert_ne!(key_a, key_zoom);
    assert_ne!(key_a, key_gen);
    assert_ne!(key_a, key_fb);
}

#[test]
fn scene_pipeline_keys_hash_distinctly_across_draw_plan() {
    let mut keys = HashSet::new();
    for theme in [ThemeId::CleanAtlas, ThemeId::FantasyParchment] {
        for pass in slice_draw_plan(theme) {
            keys.insert(ScenePipelineKey {
                shader: pass.shader,
                stencil: pass.stencil,
                symbol_ocean: pass.symbol_ocean_pass,
            });
        }
    }
    assert!(keys.contains(&ScenePipelineKey {
        shader: ShaderFamily::Symbol,
        stencil: StencilMode::None,
        symbol_ocean: Some(true),
    }));
    assert!(keys.contains(&ScenePipelineKey {
        shader: ShaderFamily::Symbol,
        stencil: StencilMode::None,
        symbol_ocean: Some(false),
    }));
    assert_eq!(keys.len(), 16);
}
