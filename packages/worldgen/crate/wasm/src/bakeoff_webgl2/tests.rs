//! Native Rust unit tests for Candidate C (`bakeoff_webgl2`): `std140` UBO block consistency,
//! dynamic UBO ring alignment, trimmed GLSL 300 es shader composition, shared vertex shaders,
//! packed tile geometry rebasing, `R32F` terrain extraction, batched ocean/land symbol pass order,
//! `StencilMode` state table, top-down RGBA row flipping, and full `TileTimingSample` JSON.

use fmg_worldgen::bakeoff_tiles::{
    CompiledSliceTile, RawMesh, SliceLayerId, SLICE_LAYER_COUNT,
};
use web_sys::WebGl2RenderingContext as GL;

use crate::bakeoff_runtime::{slice_draw_plan_ref, PostProcessKind, ShaderFamily, StencilMode, ThemeId};

use super::glsl_common::{GLSL_CITY_PALETTE, GLSL_FRAME_BLOCK, GLSL_TILE_BLOCK};
use super::gpu_tile::{
    extract_terrain_r32f, pack_tile_geometry, TileUploadScratch, TERRAIN_TEXELS,
};
use super::programs::{
    shader_sources_for, ProgramId, VertexShaderId, PROGRAM_COUNT, VERTEX_SHADER_COUNT,
};
use super::render::collect_ordered_passes;
use super::state::{
    format_stats_json, stencil_spec_for_mode, symbol_stencil_spec, TileTimingSample,
};
use super::targets::flip_rgba_rows_top_down;
use super::ubo_ring::{align_up, FRAME_UBO_SIZE, TILE_UBO_SIZE};

#[test]
fn ubo_glsl_blocks_declare_all_std140_fields_in_exact_order() {
    let expected_frame = [
        "layout(std140) uniform FrameBlock",
        "vec2 viewport_size;",
        "float zoom;",
        "float pixel_ratio;",
        "vec2 sun_dir;",
        "float px_per_meter;",
        "float time;",
        "uint theme_mode;",
        "uint _pad0;",
        "float grain_strength;",
        "float vignette_strength;",
        "vec4 ocean_bg_color;",
        "vec4 ocean_color;",
        "vec4 lake_color;",
        "vec4 salt_lake_color;",
        "vec4 shallow_tint;",
    ];
    let mut cursor = 0usize;
    for token in expected_frame {
        let pos = GLSL_FRAME_BLOCK[cursor..].find(token).expect(token);
        cursor += pos + token.len();
    }
    let expected_tile = [
        "layout(std140) uniform TileDrawBlock",
        "mat4 tile_matrix;",
        "vec4 tile_coord;",
        "vec4 params0;",
        "vec4 params1;",
        "vec4 color_a;",
        "vec4 color_b;",
        "vec4 color_c;",
        "vec4 extra;",
        "vec4 _pad1;",
    ];
    cursor = 0;
    for token in expected_tile {
        let pos = GLSL_TILE_BLOCK[cursor..].find(token).expect(token);
        cursor += pos + token.len();
    }
}

#[test]
fn dynamic_ubo_ring_align_up_handles_standard_and_edge_alignments() {
    assert_eq!(FRAME_UBO_SIZE, 128);
    assert_eq!(TILE_UBO_SIZE, 192);
    assert_eq!(align_up(192, 16), 192);
    assert_eq!(align_up(192, 64), 192);
    assert_eq!(align_up(192, 256), 256);
    assert_eq!(align_up(192, 512), 512);
    assert_eq!(align_up(192, 48), 192);
    assert_eq!(align_up(192, 100), 200);
    assert_eq!(align_up(192, 0), 192);
}

#[test]
fn all_programs_compose_with_trimmed_glsl_300_es_and_shared_vertex_shaders() {
    assert_eq!(ProgramId::ALL.len(), PROGRAM_COUNT);
    assert_eq!(VertexShaderId::ALL.len(), VERTEX_SHADER_COUNT);
    assert_eq!(
        ProgramId::TerrainHillshade.vertex_shader_id(),
        ProgramId::TerrainParchment.vertex_shader_id()
    );
    assert_eq!(
        ProgramId::RiverWater.vertex_shader_id(),
        ProgramId::RiverBar.vertex_shader_id()
    );
    assert_eq!(
        ProgramId::CoastalShelf.vertex_shader_id(),
        ProgramId::ParchmentGrain.vertex_shader_id()
    );
    for (idx, id) in ProgramId::ALL.iter().enumerate() {
        assert_eq!(id.index(), idx);
        let (vs, fs) = shader_sources_for(*id, false);
        assert!(vs.starts_with("#version 300 es\n"), "vs header for {}", id.name());
        assert!(fs.starts_with("#version 300 es\n"), "fs header for {}", id.name());
    }
    // Post-process shaders omit TileDrawBlock and use precomputed direction tables (zero cos/sin).
    for post in [ProgramId::CoastalShelf, ProgramId::ParchmentGrain] {
        let (vs, fs) = shader_sources_for(post, false);
        assert!(!vs.contains("TileDrawBlock") && !vs.contains("FrameBlock"));
        assert!(fs.contains("FrameBlock") && !fs.contains("TileDrawBlock"));
        assert!(fs.contains("RING0_DIRS") && fs.contains("RING1_DIRS") && fs.contains("RING2_DIRS"));
        assert!(!fs.contains("cos(") && !fs.contains("sin("));
    }
    // City polygon omits unused rail/border line helpers and uses const palette arrays + flat meta.
    let (cp_vs, cp_fs) = shader_sources_for(ProgramId::CityPolygon, false);
    assert!(cp_vs.contains("flat out vec4 v_fmeta;"));
    assert!(cp_fs.contains("flat in vec4 v_fmeta;"));
    assert!(!cp_fs.contains("eval_rail_detail") && !cp_fs.contains("eval_border_line"));
    assert!(GLSL_CITY_PALETTE.contains("const vec3 CITY_GROUND[27]") && !GLSL_CITY_PALETTE.contains("switch"));

    // Symbol shader culls visibility in vertex stage and uses flat v_sdfParams.
    let (sym_vs, sym_fs) = shader_sources_for(ProgramId::Symbol, false);
    assert!(sym_vs.contains("symbol_is_visible") && sym_vs.contains("flat out vec4 v_sdfParams;"));
    assert!(sym_fs.contains("flat in vec4 v_sdfParams;") && !sym_fs.contains("FrameBlock"));

    // Line shader splits flat fmeta from smooth aaBand; CityLine uses flat v_fmeta.
    let (line_vs, line_fs) = shader_sources_for(ProgramId::Line, false);
    assert!(line_vs.contains("flat out vec2 v_fmeta;") && line_vs.contains("out vec3 v_aaBand;"));
    assert!(line_fs.contains("flat in vec2 v_fmeta;") && line_fs.contains("in vec3 v_aaBand;"));
    let (cl_vs, cl_fs) = shader_sources_for(ProgramId::CityLine, false);
    assert!(cl_vs.contains("flat out vec4 v_fmeta;") && cl_fs.contains("flat in vec4 v_fmeta;"));

    let (_, fs_hw) = shader_sources_for(ProgramId::TerrainHillshade, false);
    let (_, fs_manual) = shader_sources_for(ProgramId::TerrainHillshade, true);
    assert!(fs_hw.contains("#define USE_MANUAL_BILINEAR 0"));
    assert!(fs_manual.contains("#define USE_MANUAL_BILINEAR 1"));
}

#[test]
fn program_id_maps_every_shader_family_and_post_process() {
    let families = [
        (ShaderFamily::TerrainHillshade, ProgramId::TerrainHillshade),
        (ShaderFamily::TerrainParchment, ProgramId::TerrainParchment),
        (ShaderFamily::Polygon, ProgramId::Polygon),
        (ShaderFamily::RiverWater, ProgramId::RiverWater),
        (ShaderFamily::RiverBar, ProgramId::RiverBar),
        (ShaderFamily::Line, ProgramId::Line),
        (ShaderFamily::CityPolygon, ProgramId::CityPolygon),
        (ShaderFamily::CityLine, ProgramId::CityLine),
        (ShaderFamily::Symbol, ProgramId::Symbol),
    ];
    for (f, p) in families {
        assert_eq!(ProgramId::from_shader_family(f), p);
    }
    assert_eq!(
        ProgramId::from_post_process(PostProcessKind::CoastalShelf),
        ProgramId::CoastalShelf
    );
    assert_eq!(
        ProgramId::from_post_process(PostProcessKind::ParchmentGrain),
        ProgramId::ParchmentGrain
    );
}

#[test]
fn pack_tile_geometry_concatenates_poly_and_wide_buffers_with_rebased_indices() {
    let mut meshes: [RawMesh; SLICE_LAYER_COUNT] = std::array::from_fn(|_| RawMesh::default());
    // Two polygon layers (6 f32/vert): 3 verts + 4 verts.
    meshes[SliceLayerId::MapOcean.index()] = RawMesh {
        vertices: vec![1.0; 3 * 6],
        indices: vec![0, 1, 2],
    };
    meshes[SliceLayerId::Landmass.index()] = RawMesh {
        vertices: vec![2.0; 4 * 6],
        indices: vec![0, 1, 2, 0, 2, 3],
    };
    // One line + one symbol layer (both 10 f32/vert): 4 verts + 4 verts.
    meshes[SliceLayerId::Rivers.index()] = RawMesh {
        vertices: vec![3.0; 4 * 10],
        indices: vec![0, 1, 2, 2, 1, 3],
    };
    meshes[SliceLayerId::CityLabels.index()] = RawMesh {
        vertices: vec![4.0; 4 * 10],
        indices: vec![0, 1, 2],
    };

    let tile = CompiledSliceTile { z: 5, x: 1, y: 2, terrain_rgba32f: Vec::new(), meshes };
    let mut scratch = TileUploadScratch::default();
    let slices = pack_tile_geometry(&tile, &mut scratch);

    assert_eq!(scratch.poly_verts.len(), 7 * 6);
    assert_eq!(scratch.wide_verts.len(), 8 * 10);
    assert_eq!(
        scratch.indices,
        vec![0, 1, 2, 3, 4, 5, 3, 5, 6, 0, 1, 2, 2, 1, 3, 4, 5, 6]
    );

    let s_ocean = slices[SliceLayerId::MapOcean.index()].unwrap();
    assert!(!s_ocean.is_wide && s_ocean.index_offset_bytes == 0 && s_ocean.index_count == 3);
    let s_land = slices[SliceLayerId::Landmass.index()].unwrap();
    assert!(!s_land.is_wide && s_land.index_offset_bytes == 12 && s_land.index_count == 6);
    let s_river = slices[SliceLayerId::Rivers.index()].unwrap();
    assert!(s_river.is_wide && s_river.index_offset_bytes == 36 && s_river.index_count == 6);
    let s_label = slices[SliceLayerId::CityLabels.index()].unwrap();
    assert!(s_label.is_wide && s_label.index_offset_bytes == 60 && s_label.index_count == 3);
    assert!(slices[SliceLayerId::Polities.index()].is_none());
}

#[test]
fn extract_terrain_r32f_packs_only_elevation_red_channel() {
    let mut rgba = vec![0.0f32; TERRAIN_TEXELS * 4];
    for i in 0..TERRAIN_TEXELS {
        rgba[i * 4] = i as f32 * 0.5;
        rgba[i * 4 + 1] = 999.0;
        rgba[i * 4 + 2] = -42.0;
        rgba[i * 4 + 3] = 1.0;
    }
    let mut out = Vec::new();
    extract_terrain_r32f(&rgba, &mut out);
    assert_eq!(out.len(), TERRAIN_TEXELS);
    assert_eq!(out[0], 0.0);
    assert_eq!(out[123], 61.5);
    assert_eq!(out[TERRAIN_TEXELS - 1], (TERRAIN_TEXELS - 1) as f32 * 0.5);
}

#[test]
fn ordered_passes_batch_all_ocean_symbols_before_land_symbols() {
    let plan = slice_draw_plan_ref(ThemeId::CleanAtlas);
    let ordered = collect_ordered_passes(plan, 15.0, true);
    let sym_flags: Vec<bool> = ordered.iter().filter_map(|p| p.symbol_ocean_pass).collect();
    assert_eq!(sym_flags, vec![true, true, true, false, false, false]);
    let ocean_ids: Vec<&str> = ordered
        .iter()
        .filter(|p| p.symbol_ocean_pass == Some(true))
        .map(|p| p.id)
        .collect();
    let land_ids: Vec<&str> = ordered
        .iter()
        .filter(|p| p.symbol_ocean_pass == Some(false))
        .map(|p| p.id)
        .collect();
    assert_eq!(ocean_ids, vec!["country-labels", "city-labels", "city-micro-labels"]);
    assert_eq!(land_ids, vec!["country-labels", "city-labels", "city-micro-labels"]);
}

#[test]
fn stencil_table_matches_all_six_two_bit_modes_and_symbol_passes() {
    assert!(!stencil_spec_for_mode(StencilMode::None).enabled);
    let write = stencil_spec_for_mode(StencilMode::WriteMask);
    assert_eq!(
        (write.enabled, write.func, write.ref_val, write.write_mask),
        (true, GL::ALWAYS, 0x01, 0xff)
    );
    let clear = stencil_spec_for_mode(StencilMode::ClearMask);
    assert_eq!((clear.func, clear.ref_val, clear.write_mask), (GL::ALWAYS, 0x00, 0xff));
    let test = stencil_spec_for_mode(StencilMode::TestMask);
    assert_eq!(
        (test.func, test.ref_val, test.read_mask, test.write_mask),
        (GL::EQUAL, 0x01, 0x01, 0x00)
    );
    let ww = stencil_spec_for_mode(StencilMode::WriteWaterMask);
    assert_eq!(
        (ww.func, ww.ref_val, ww.read_mask, ww.write_mask),
        (GL::EQUAL, 0x03, 0x01, 0x02)
    );
    let tw = stencil_spec_for_mode(StencilMode::TestWaterMask);
    assert_eq!(
        (tw.func, tw.ref_val, tw.read_mask, tw.write_mask),
        (GL::EQUAL, 0x03, 0x03, 0x00)
    );

    let sym_ocean = symbol_stencil_spec(true);
    let sym_land = symbol_stencil_spec(false);
    assert_eq!((sym_ocean.ref_val, sym_ocean.read_mask, sym_ocean.write_mask), (0x00, 0x01, 0x00));
    assert_eq!((sym_land.ref_val, sym_land.read_mask, sym_land.write_mask), (0x01, 0x01, 0x00));
}

#[test]
fn flip_rgba_rows_top_down_reverses_rows_preserving_pixel_order() {
    let mut buf = vec![
        1, 2, 3, 4, 5, 6, 7, 8,
        9, 10, 11, 12, 13, 14, 15, 16,
        17, 18, 19, 20, 21, 22, 23, 24,
    ];
    flip_rgba_rows_top_down(&mut buf, 2, 3);
    assert_eq!(
        buf,
        vec![
            17, 18, 19, 20, 21, 22, 23, 24,
            9, 10, 11, 12, 13, 14, 15, 16,
            1, 2, 3, 4, 5, 6, 7, 8,
        ]
    );
    let mut single = vec![42, 43, 44, 45];
    flip_rgba_rows_top_down(&mut single, 1, 1);
    assert_eq!(single, vec![42, 43, 44, 45]);
}

#[test]
fn stats_json_emits_full_tile_timing_sample_schema() {
    let json = format_stats_json(
        2,
        12,
        45,
        65_536,
        1_048_576,
        &[TileTimingSample {
            z: 5,
            x: 16,
            y: 12,
            total_ms: 8.5,
            queue_wait_ms: 0.75,
            compile_ms: 6.5,
            cpu_prep_ms: 6.5,
            upload_ms: 1.25,
        }],
    );
    assert!(json.contains("\"pendingTiles\":2"));
    assert!(json.contains("\"cachedTiles\":12"));
    assert!(json.contains("\"drawCalls\":45"));
    assert!(json.contains("\"wasmMemoryBytes\":65536"));
    assert!(json.contains("\"trackedGpuBytes\":1048576"));
    assert!(json.contains(
        "\"z\":5,\"x\":16,\"y\":12,\"totalMs\":8.500,\"queueWaitMs\":0.750,\"compileMs\":6.500,\"cpuPrepMs\":6.500,\"uploadMs\":1.250"
    ));
}
