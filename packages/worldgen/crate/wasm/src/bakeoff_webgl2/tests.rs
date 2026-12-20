//! Native Rust unit tests for Candidate C (`bakeoff_webgl2`): `std140` UBO block consistency,
//! GLSL 300 es shader composition, `ProgramId` & `StencilMode` state table coverage, top-down
//! RGBA row flipping, and `BakeoffFrameStats` JSON formatting.

use web_sys::WebGl2RenderingContext as GL;

use crate::bakeoff_runtime::{PostProcessKind, ShaderFamily, StencilMode};

use super::glsl_common::GLSL_UBO_BLOCKS;
use super::programs::{shader_sources_for, ProgramId, PROGRAM_COUNT};
use super::state::{
    format_stats_json, stencil_spec_for_mode, symbol_stencil_spec, TileTimingSample,
};
use super::targets::flip_rgba_rows_top_down;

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
        let pos = GLSL_UBO_BLOCKS[cursor..].find(token).expect(token);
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
    for token in expected_tile {
        let pos = GLSL_UBO_BLOCKS[cursor..].find(token).expect(token);
        cursor += pos + token.len();
    }
}

#[test]
fn all_programs_compose_with_glsl_300_es_and_ubo_blocks() {
    assert_eq!(ProgramId::ALL.len(), PROGRAM_COUNT);
    for (idx, id) in ProgramId::ALL.iter().enumerate() {
        assert_eq!(id.index(), idx);
        let (vs, fs) = shader_sources_for(*id, false);
        assert!(vs.starts_with("#version 300 es\n"), "vs header for {}", id.name());
        assert!(fs.starts_with("#version 300 es\n"), "fs header for {}", id.name());
        assert!(vs.contains("FrameBlock") && vs.contains("TileDrawBlock"));
        assert!(fs.contains("FrameBlock") && fs.contains("TileDrawBlock"));
    }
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
fn stats_json_emits_expected_bakeoff_frame_stats_schema() {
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
            cpu_prep_ms: 7.25,
            upload_ms: 1.25,
        }],
    );
    assert!(json.contains("\"pendingTiles\":2"));
    assert!(json.contains("\"cachedTiles\":12"));
    assert!(json.contains("\"drawCalls\":45"));
    assert!(json.contains("\"wasmMemoryBytes\":65536"));
    assert!(json.contains("\"trackedGpuBytes\":1048576"));
    assert!(json.contains(
        "\"z\":5,\"x\":16,\"y\":12,\"totalMs\":8.500,\"cpuPrepMs\":7.250,\"uploadMs\":1.250"
    ));
}
