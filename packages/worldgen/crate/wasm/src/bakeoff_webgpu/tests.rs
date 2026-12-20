//! Native Rust unit tests for non-GPU Candidate B logic (256-byte row alignment, dynamic UBO
//! offset alignment & coalescing slot allocator, zero-copy slice-to-bytes views, packed single-buffer
//! geometry + `r32float` terrain extraction, zoom visibility masks, and precompiled pipeline keys).

use std::collections::HashSet;

use fmg_worldgen::bakeoff_tiles::{CompiledSliceTile, RawMesh, SliceLayerId, SLICE_LAYER_COUNT};

use crate::bakeoff_runtime::{
    slice_draw_plan_ref, ShaderFamily, StencilMode, ThemeId,
};

use super::bundles::zoom_visibility_mask;
use super::device::{
    align_up, aligned_rgba_bytes_per_row, dynamic_ubo_stride, f32_slice_as_bytes,
    u32_slice_as_bytes, TILE_UBO_SIZE,
};
use super::gpu_tile::{
    compute_tile_pass_slots, extract_terrain_r32f, pack_tile_geometry, TERRAIN_TEX_DIM,
};
use super::pipelines::{all_scene_pipeline_keys, ScenePipelineKey};
use super::ubo_ring::{coalesce_slot_runs, UboSlotAllocator, INITIAL_UBO_RING_SLOTS};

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
    assert_eq!(INITIAL_UBO_RING_SLOTS, 512);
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
fn extract_terrain_r32f_packs_only_red_channel_for_4x_bandwidth_savings() {
    let texels = (TERRAIN_TEX_DIM as usize) * (TERRAIN_TEX_DIM as usize);
    let mut rgba = vec![0.0_f32; texels * 4];
    for i in 0..texels {
        rgba[i * 4] = i as f32 * 0.25;
        rgba[i * 4 + 1] = -999.0;
        rgba[i * 4 + 2] = 42.0;
        rgba[i * 4 + 3] = 1.0;
    }
    let mut out = Vec::new();
    extract_terrain_r32f(&rgba, &mut out);
    assert_eq!(out.len(), texels);
    assert_eq!(std::mem::size_of_val(out.as_slice()), 270_400);
    assert_eq!(out[0], 0.0);
    assert_eq!(out[1234], 1234.0 * 0.25);
    assert_eq!(out[texels - 1], (texels - 1) as f32 * 0.25);
}

#[test]
fn pack_tile_geometry_combines_layers_into_single_4byte_aligned_buffer() {
    let mut meshes: [RawMesh; SLICE_LAYER_COUNT] = std::array::from_fn(|_| RawMesh::default());
    meshes[SliceLayerId::MapOcean.index()] = RawMesh {
        vertices: vec![1.0, 2.0, 3.0, 4.0, 5.0, 6.0],
        indices: vec![0, 1, 2],
    };
    meshes[SliceLayerId::Rivers.index()] = RawMesh {
        vertices: vec![7.0, 8.0, 9.0, 10.0],
        indices: vec![0, 1, 2, 2, 1, 3],
    };
    let tile = CompiledSliceTile { z: 5, x: 10, y: 12, terrain_rgba32f: Vec::new(), meshes };
    let mut packed = Vec::new();
    let (ranges, total) = pack_tile_geometry(&tile, &mut packed);

    assert_eq!(total as usize, packed.len());
    assert_eq!(total % 4, 0);
    let ocean = ranges[SliceLayerId::MapOcean.index()].expect("map ocean range");
    let river = ranges[SliceLayerId::Rivers.index()].expect("rivers range");
    assert!(ranges[SliceLayerId::CityBuildings.index()].is_none());
    assert_eq!(ocean.vb_offset % 4, 0);
    assert_eq!(ocean.ib_offset % 4, 0);
    assert_eq!(ocean.vb_size, 24);
    assert_eq!(ocean.ib_size, 12);
    assert_eq!(ocean.index_count, 3);
    assert_eq!(river.vb_offset, 36);
    assert_eq!(river.vb_size, 16);
    assert_eq!(river.ib_offset, 52);
    assert_eq!(river.ib_size, 24);
    assert_eq!(river.index_count, 6);
    assert_eq!(total, 76);

    let (pass_local, ubo_count) = compute_tile_pass_slots(&ranges);
    // Terrain (1) + MapOcean (1) + Rivers (1) = 3 slots!
    assert_eq!(ubo_count, 3);
    let clean = slice_draw_plan_ref(ThemeId::CleanAtlas);
    let parch = slice_draw_plan_ref(ThemeId::FantasyParchment);
    assert_eq!(clean.len(), parch.len());
    for (a, b) in clean.iter().zip(parch.iter()) {
        assert_eq!(a.source, b.source);
    }
    let active_passes: usize = pass_local.iter().filter(|&&v| v != u8::MAX).count();
    assert_eq!(active_passes, 3);
}

#[test]
fn ubo_slot_allocator_reuses_and_coalesces_freed_blocks() {
    let mut alloc = UboSlotAllocator::default();
    let (b0, hw0) = alloc.allocate(10);
    let (b1, hw1) = alloc.allocate(8);
    let (b2, hw2) = alloc.allocate(6);
    assert_eq!((b0, hw0), (0, 10));
    assert_eq!((b1, hw1), (10, 18));
    assert_eq!((b2, hw2), (18, 24));

    alloc.free(10, 8);
    let (b3, hw3) = alloc.allocate(5);
    assert_eq!((b3, hw3), (10, 24));

    alloc.free(18, 6);
    // Remaining hole [15..18) + freed tail [18..24) coalesce and shrink high_water back to 15!
    assert_eq!(alloc.high_water(), 15);
    alloc.free(0, 10);
    alloc.free(10, 5);
    assert_eq!(alloc.high_water(), 0);
}

#[test]
fn coalesce_slot_runs_merges_adjacent_and_preserves_gaps() {
    let mut runs = vec![(20, 5), (0, 10), (10, 4), (24, 6), (40, 2)];
    coalesce_slot_runs(&mut runs);
    assert_eq!(runs, vec![(0, 14), (20, 10), (40, 2)]);
}

#[test]
fn zoom_mask_and_all_scene_pipeline_keys_cover_both_themes() {
    let plan_clean = slice_draw_plan_ref(ThemeId::CleanAtlas);
    let mask_z5 = zoom_visibility_mask(plan_clean, 5.0);
    let mask_z145 = zoom_visibility_mask(plan_clean, 14.5);
    assert_ne!(mask_z5, mask_z145);
    assert_eq!(mask_z5, zoom_visibility_mask(plan_clean, 5.5));

    let keys = all_scene_pipeline_keys();
    let set: HashSet<ScenePipelineKey> = keys.iter().copied().collect();
    assert_eq!(keys.len(), 16);
    assert_eq!(set.len(), 16);
    assert!(set.contains(&ScenePipelineKey {
        shader: ShaderFamily::Symbol,
        stencil: StencilMode::None,
        symbol_ocean: Some(true),
    }));
    assert!(set.contains(&ScenePipelineKey {
        shader: ShaderFamily::Symbol,
        stencil: StencilMode::None,
        symbol_ocean: Some(false),
    }));
}
