//! Unit tests for Contender D (`bakeoff_webgl2_gpu`): GLSL 300 es composition across all 13
//! programs, `std140` UBO layouts & alignment math, 2048-wide 2D data texture addressing,
//! fast 8×8 px `u64` bitmask label collision, and Stage 1C `stats_json` formatting.

use fmg_worldgen::bakeoff_world_gpu::GpuLabelRecord;

use crate::bakeoff_runtime::{lon_lat_to_mercator, CameraState};

use super::label_cull::{label_screen_box, label_zoom_scale, label_zoom_visible, LabelCullGrid};
use super::programs::{shader_sources_for, ProgramId, PROGRAM_COUNT};
use super::stats::{format_stats_json, TileTimingSample};
use super::terrain_rtt::{
    data_tex_coord, data_tex_height, TerrainRttUniforms, DATA_TEX_MASK, DATA_TEX_SHIFT,
    DATA_TEX_WIDTH,
};
use super::ubo_ring::{align_up, FRAME_UBO_BYTES, TILE_UBO_BYTES};

#[test]
fn all_13_glsl_programs_compose_valid_300_es() {
    assert_eq!(ProgramId::ALL.len(), PROGRAM_COUNT);
    for manual in [false, true] {
        for id in ProgramId::ALL {
            let (vs, fs) = shader_sources_for(id, manual);
            assert!(vs.starts_with("#version 300 es\n"), "{}: missing GLSL 300 es header in VS", id.name());
            assert!(fs.starts_with("#version 300 es\n"), "{}: missing GLSL 300 es header in FS", id.name());
            assert!(vs.contains("void main()"), "{}: missing main() in VS", id.name());
            assert!(fs.contains("void main()"), "{}: missing main() in FS", id.name());
            if id == ProgramId::TerrainRtt {
                assert!(fs.contains("TerrainRttBlock"));
                assert!(fs.contains("smooth_ground_elevation_from_ids"));
                assert!(fs.contains("eval_volcano"));
                assert!(fs.contains("eval_escarpment"));
                assert!(fs.contains("usampler2D"));
            } else {
                assert!(vs.contains("FrameBlock") && vs.contains("TileDrawBlock"));
            }
        }
    }
}

#[test]
fn line_pull_and_post_use_idiomatic_webgl2_primitives() {
    let (lvs, lfs) = shader_sources_for(ProgramId::LinePull, false);
    assert!(lvs.contains("gl_VertexID") && lvs.contains("pull_segment_vertex"));
    assert!(lvs.contains("flat out vec4 v_fmeta"));
    assert!(lfs.contains("u_overrideBoxes[8]") && lfs.contains("u_overrideCount"));

    let (clvs, clfs) = shader_sources_for(ProgramId::CityLinePull, false);
    assert!(clvs.contains("pull_segment_vertex") && clfs.contains("CITY_PALETTES[idx]"));

    let (svs, sfs) = shader_sources_for(ProgramId::CityPolygonShadow, false);
    assert!(svs.contains("a_pos + tile.params0.xy") && sfs.contains("tile.params0.z"));

    let (_, pfs) = shader_sources_for(ProgramId::CoastalShelf, false);
    assert!(pfs.contains("const vec2 RING1_OFF[8]") && pfs.contains("const vec2 RING3_OFF[8]"));
    assert!(!pfs.contains("cos(ang)"), "post-process should use precomputed 24-tap const offsets");
}

#[test]
fn ubo_sizes_and_ring_alignment_math() {
    assert_eq!(FRAME_UBO_BYTES, 128);
    assert_eq!(TILE_UBO_BYTES, 192);
    assert_eq!(std::mem::size_of::<TerrainRttUniforms>(), 192);
    assert_eq!(align_up(192, 256), 256);
    assert_eq!(align_up(192, 64), 192);
    assert_eq!(align_up(192, 32), 192);
    assert_eq!(align_up(192, 16), 192);
    assert_eq!(align_up(192, 512), 512);
    assert_eq!(align_up(192, 1), 192);
    assert_eq!(align_up(192, 0), 192);
}

#[test]
fn data_texture_2d_bitshift_addressing_round_trips() {
    assert_eq!(DATA_TEX_WIDTH, 1u32 << DATA_TEX_SHIFT);
    assert_eq!(DATA_TEX_MASK, DATA_TEX_WIDTH - 1);
    assert_eq!(data_tex_height(0), 1);
    assert_eq!(data_tex_height(1), 1);
    assert_eq!(data_tex_height(2048), 1);
    assert_eq!(data_tex_height(2049), 2);
    assert_eq!(data_tex_height(2_500_000), 1221);

    for idx in [0u32, 1, 2047, 2048, 2049, 4095, 4096, 1_234_567] {
        let (x, y) = data_tex_coord(idx);
        assert!(x < DATA_TEX_WIDTH);
        assert_eq!(y * DATA_TEX_WIDTH + x, idx);
        assert!(y < data_tex_height(idx as usize + 1));
    }
}

fn test_camera(zoom: f64) -> CameraState {
    CameraState {
        center_lon: 0.0,
        center_lat: 0.0,
        zoom,
        width_px: 1280.0,
        height_px: 720.0,
        dpr: 1.0,
        planet_radius_m: 6_371_000.0,
    }
}

fn make_record(
    nx: f32,
    ny: f32,
    hw: f32,
    hh: f32,
    prio: f32,
    cat: u32,
    first_index: u32,
    index_count: u32,
    min_zoom: f32,
    max_zoom: f32,
) -> GpuLabelRecord {
    GpuLabelRecord {
        anchor_nx: nx,
        anchor_ny: ny,
        half_w_px: hw,
        half_h_px: hh,
        priority: prio,
        min_zoom,
        max_zoom,
        category: cat,
        first_index,
        index_count,
        is_ocean_pass: 0,
        _pad: 0,
    }
}

#[test]
fn label_cull_respects_priority_and_non_self_colliding_city_icon_text() {
    let cam = test_camera(5.0);
    let [cnx, cny] = lon_lat_to_mercator(0.0, 0.0);
    let (nx, ny) = (cnx as f32, cny as f32);

    // Capital icon (cat 14) + capital name (cat 4) at exact same anchor MUST both survive!
    let icon = make_record(nx, ny, 6.66, 6.66, 50.0, 14, 0, 6, 0.0, 11.0);
    let name = make_record(nx, ny, 40.0, 12.0, 40.0, 4, 6, 12, 0.0, 14.5);
    // Lower-priority overlapping city name at same anchor MUST be culled!
    let dup = make_record(nx, ny, 40.0, 12.0, 20.0, 2, 18, 6, 0.0, 14.5);
    // Off-screen label MUST be culled!
    let offscreen = make_record(0.01, 0.01, 20.0, 10.0, 99.0, 5, 24, 6, 0.0, 22.0);

    let src_indices: Vec<u32> = (0..30).collect();
    let mut grid = LabelCullGrid::default();
    grid.reset(cam.width_px, cam.height_px);
    let mut out = Vec::new();
    let accepted = grid.cull_into(&cam, &[offscreen, icon, name, dup], &src_indices, &mut out);

    assert_eq!(accepted, 2, "icon and its name above it should both be accepted");
    assert_eq!(out, (0..18).collect::<Vec<u32>>());

    let ibox = label_screen_box(&icon, 640.0, 360.0, 5.0);
    let nbox = label_screen_box(&name, 640.0, 360.0, 5.0);
    assert!(nbox[3] <= ibox[1], "city name box should lie cleanly above icon box");
    assert!(label_zoom_scale(5, 8.0) > 1.3);
    assert!(!label_zoom_visible(&icon, 12.0));
    assert!(label_zoom_visible(&name, 12.0));
}

#[test]
fn stats_json_emits_stage_1c_schema() {
    let samples = [TileTimingSample {
        z: 5,
        x: 15,
        y: 16,
        total_ms: 0.42,
        gpu_compute_ms: Some(0.42),
        cpu_prep_ms: None,
        upload_ms: 0.0,
    }];
    let json = format_stats_json(0, 12, 87, 67_108_864, 14_500_000, &samples);
    assert!(json.contains("\"pendingTiles\":0"));
    assert!(json.contains("\"cachedTiles\":12"));
    assert!(json.contains("\"drawCalls\":87"));
    assert!(json.contains("\"wasmMemoryBytes\":67108864"));
    assert!(json.contains("\"trackedGpuBytes\":14500000"));
    assert!(json.contains("\"gpuComputeMs\":0.420"));
    assert!(json.contains("\"uploadMs\":0.000"));
}
