//! Unit tests for the Studio WebGL2 GPU-First Engine (`bakeoff_webgl2_gpu`): GLSL 300 es
//! composition across all 14 programs, `std140` UBO alignment, 2048-wide 2D data textures,
//! highlight ring RTC geometry, fast 8×8 px `u64` label collision with visibility masks &
//! `DrawnSymbolBox` snapshots, and Stage 1C `stats_json` formatting.

use fmg_worldgen::bakeoff_world_gpu::{
    GpuLabelRecord, StudioLayerId, SYMBOL_KIND_ICON, SYMBOL_KIND_TEXT,
};

use crate::bakeoff_runtime::{lon_lat_to_mercator, CameraState};

use super::engine_invalidate::tile_overlaps_merc_bounds;
use super::highlight_gpu::build_highlight_ring_geometry;
use super::label_cull::{
    label_screen_box, label_zoom_scale, label_zoom_visible, world_symbol_bucket, LabelCullGrid,
    DRAWN_SYMBOL_STRIDE, WORLD_SYMBOL_LAYER_COUNT,
};
use super::programs::{shader_sources_for, ProgramId, PROGRAM_COUNT};
use super::stats::{format_stats_json, TileTimingSample};
use super::terrain_rtt::{
    data_tex_coord, data_tex_height, populate_tile_rtt_uniforms, TerrainRttUniforms, DATA_TEX_MASK,
    DATA_TEX_SHIFT, DATA_TEX_WIDTH,
};
use super::ubo_ring::{align_up, FRAME_UBO_BYTES, TILE_UBO_BYTES};
use crate::bakeoff_runtime::TileKey;

#[test]
fn all_14_glsl_programs_compose_valid_300_es() {
    assert_eq!(PROGRAM_COUNT, 14);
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

    // Verify new studio shader features across HypsometricTint, Polygon, LinePull, and Symbol.
    let (_, hfs) = shader_sources_for(ProgramId::HypsometricTint, false);
    assert!(hfs.contains("hypsometric_ramp") && hfs.contains("fwidth(h)"));

    let (_, poly_fs) = shader_sources_for(ProgramId::Polygon, false);
    assert!(poly_fs.contains("RELIGION_COLORS") && poly_fs.contains("LANGUAGE_COLORS"));
    assert!(poly_fs.contains("CULTURE_COLORS") && poly_fs.contains("LAND_USE_COLORS"));
    assert!(poly_fs.contains("eval_share_hatch"));

    let (_, sym_fs) = shader_sources_for(ProgramId::Symbol, false);
    assert!(sym_fs.contains("is_volc_active") && sym_fs.contains("is_rural_icon"));
    assert!(sym_fs.contains("is_natural_icon") && sym_fs.contains("is_natural_text"));
}

#[test]
fn line_pull_and_post_use_idiomatic_webgl2_primitives() {
    let (lvs, lfs) = shader_sources_for(ProgramId::LinePull, false);
    assert!(lvs.contains("gl_VertexID") && lvs.contains("pull_segment_vertex"));
    assert!(lvs.contains("flat out vec4 v_fmeta"));
    assert!(lvs.contains("v_fmeta = vec4(pv.fmeta.xyz, 0.0)"));
    assert!(lvs.contains("SERVICE_BAND_M") && lvs.contains("is_waterfall"));
    assert!(lfs.contains("u_overrideBoxes[8]") && lfs.contains("u_overrideCount"));
    assert!(lfs.contains("eval_rail_service") && lfs.contains("eval_waterfall"));
    assert!(lfs.contains("eval_airship") && lfs.contains("eval_teleport"));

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
    assert_eq!(std::mem::size_of::<TerrainRttUniforms>(), 240);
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

#[test]
fn highlight_ring_triangulates_and_packs_closed_mitered_segments() {
    assert!(build_highlight_ring_geometry(&[]).is_none());
    assert!(build_highlight_ring_geometry(&[0.0, 0.0, 1.0, 0.0]).is_none());

    let square = [0.0, 0.0, 0.1, 0.0, 0.1, 0.1, 0.0, 0.1, 0.0, 0.0];
    let geom = build_highlight_ring_geometry(&square).expect("valid square ring");
    assert_eq!(geom.fill_vertices.len(), 4 * 6);
    assert_eq!(geom.fill_indices.len(), 6);
    assert_eq!(geom.stroke_segments.len(), 4 * 16);
    // Every segment should enable both prev+next miters (flags == 3.0).
    for seg in geom.stroke_segments.as_chunks::<16>().0 {
        assert_eq!(seg[14], 3.0);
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

#[allow(clippy::too_many_arguments)]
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
    layer: StudioLayerId,
    entity_id: u32,
    symbol_kind: u32,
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
        layer_id: layer as u32,
        entity_id,
        symbol_kind,
        _pad0: 0,
        _pad1: 0,
    }
}

#[test]
fn label_cull_respects_visibility_mask_priority_and_records_drawn_snapshot() {
    let cam = test_camera(5.0);
    let [cnx, cny] = lon_lat_to_mercator(0.0, 0.0);
    let (nx, ny) = (cnx as f32, cny as f32);

    // Capital icon (cat 14) + capital name (cat 4) at exact same anchor MUST both survive!
    let icon = make_record(nx, ny, 6.66, 6.66, 50.0, 14, 0, 6, 0.0, 11.0, StudioLayerId::CityLabels, 42, SYMBOL_KIND_ICON);
    let name = make_record(nx, ny, 40.0, 12.0, 40.0, 4, 6, 12, 0.0, 14.5, StudioLayerId::CityLabels, 42, SYMBOL_KIND_TEXT);
    // Lower-priority overlapping city name at same anchor MUST be culled!
    let dup = make_record(nx, ny, 40.0, 12.0, 20.0, 2, 18, 6, 0.0, 14.5, StudioLayerId::CityLabels, 99, SYMBOL_KIND_TEXT);
    // Hidden volcano layer record MUST be skipped when its visibility bit is 0!
    let hidden_volc = make_record(nx + 0.02, ny, 8.0, 8.0, 99.0, 33, 24, 6, 0.0, 22.0, StudioLayerId::Volcanoes, 7, SYMBOL_KIND_ICON);

    let src_indices: Vec<u32> = (0..30).collect();
    let vis_city_only = StudioLayerId::CityLabels.bit();
    let mut grid = LabelCullGrid::default();
    grid.clear_drawn();
    grid.reset(cam.width_px, cam.height_px);
    let mut buckets: [Vec<u32>; WORLD_SYMBOL_LAYER_COUNT] = std::array::from_fn(|_| Vec::new());
    let accepted = grid.cull_world_into(&cam, vis_city_only, &[hidden_volc, icon, name, dup], &src_indices, &mut buckets);

    assert_eq!(accepted, 2, "icon and its name above it should both be accepted while hidden volcano is skipped");
    let city_bucket = world_symbol_bucket(StudioLayerId::CityLabels as u32).unwrap();
    let volc_bucket = world_symbol_bucket(StudioLayerId::Volcanoes as u32).unwrap();
    assert_eq!(buckets[city_bucket], (0..18).collect::<Vec<u32>>());
    assert!(buckets[volc_bucket].is_empty());

    // Verify 12-float DrawnSymbolBox snapshot.
    let snap = grid.pack_drawn_symbols_f32();
    assert_eq!(snap.len(), 2 * DRAWN_SYMBOL_STRIDE);
    assert_eq!(snap[8], 14.0);
    assert_eq!(snap[9], StudioLayerId::CityLabels as u32 as f32);
    assert_eq!(snap[10], 42.0);
    assert_eq!(snap[11], SYMBOL_KIND_ICON as f32);
    assert_eq!(snap[DRAWN_SYMBOL_STRIDE + 8], 4.0);
    assert_eq!(snap[DRAWN_SYMBOL_STRIDE + 11], SYMBOL_KIND_TEXT as f32);

    let ibox = label_screen_box(&icon, 640.0, 360.0, 5.0);
    let nbox = label_screen_box(&name, 640.0, 360.0, 5.0);
    assert!(nbox[3] <= ibox[1], "city name box should lie cleanly above icon box");
    assert!(label_zoom_scale(5, 8.0) > 1.3);
    assert!(!label_zoom_visible(&icon, 12.0));
    assert!(label_zoom_visible(&name, 12.0));

    // Re-run with Volcanoes enabled: volcano must now survive into its bucket and snapshot!
    let vis_both = StudioLayerId::CityLabels.bit() | StudioLayerId::Volcanoes.bit();
    grid.clear_drawn();
    grid.reset(cam.width_px, cam.height_px);
    for b in &mut buckets { b.clear(); }
    let accepted2 = grid.cull_world_into(&cam, vis_both, &[hidden_volc, icon, name, dup], &src_indices, &mut buckets);
    assert_eq!(accepted2, 3);
    assert_eq!(buckets[volc_bucket], (24..30).collect::<Vec<u32>>());
    assert_eq!(grid.drawn_symbols().len(), 3);
}

#[test]
fn label_cull_prevents_pan_flicker_fractional_zoom_flicker_and_micro_overlap() {
    let [cnx, cny] = lon_lat_to_mercator(0.0, 0.0);
    let (nx, ny) = (cnx as f32, cny as f32);

    let mut cap_icon = make_record(nx, ny, 6.66, 6.66, 40.0, 14, 0, 6, 0.0, 11.0, StudioLayerId::CityLabels, 1, SYMBOL_KIND_ICON);
    cap_icon._pad0 = GpuLabelRecord::pack_meta(1, true, 0);
    let mut cap_text = make_record(nx, ny, 40.0, 12.45, 40.0, 4, 6, 12, 0.0, 14.5, StudioLayerId::CityLabels, 1, SYMBOL_KIND_TEXT);
    cap_text._pad0 = GpuLabelRecord::pack_meta(4, false, 0);
    cap_text._pad1 = 73.0_f32.to_bits();
    let mut country = make_record(nx, ny, 70.0, 18.65, 100.0, 5, 54, 12, 0.0, 22.0, StudioLayerId::CountryLabels, 1, SYMBOL_KIND_TEXT);
    country._pad0 = GpuLabelRecord::pack_meta(5, false, 0);
    country._pad1 = 124.0_f32.to_bits();
    let records = [country, cap_icon, cap_text];
    let src_indices: Vec<u32> = (0..120).collect();
    let vis = StudioLayerId::CityLabels.bit() | StudioLayerId::CountryLabels.bit();

    let mut grid = LabelCullGrid::default();
    let mut buckets: [Vec<u32>; WORLD_SYMBOL_LAYER_COUNT] = std::array::from_fn(|_| Vec::new());

    // Panning across sub-pixel and multi-pixel camera centers at z=6.4..6.7 must keep exact same surviving indices.
    let mut baseline_city = Vec::new();
    let mut baseline_country = Vec::new();
    for (z, dlon, dlat) in [(6.4, 0.0, 0.0), (6.4, 0.13, -0.07), (6.5, 0.0, 0.0), (6.6, -0.09, 0.05), (6.7, 0.04, 0.04)] {
        let mut cam = test_camera(z);
        cam.center_lon = dlon;
        cam.center_lat = dlat;
        grid.clear_drawn();
        grid.reset(cam.width_px, cam.height_px);
        for b in &mut buckets { b.clear(); }
        let accepted = grid.cull_world_into(&cam, vis, &records, &src_indices, &mut buckets);
        assert_eq!(accepted, 3, "all 3 symbols must survive at z={z}, pan=({dlon},{dlat})");
        let city_b = world_symbol_bucket(StudioLayerId::CityLabels as u32).unwrap();
        let country_b = world_symbol_bucket(StudioLayerId::CountryLabels as u32).unwrap();
        // Country title must pick shift slot 1 (indices 66..78) to dodge the capital star!
        assert_eq!(buckets[country_b], (66..78).collect::<Vec<u32>>());
        if baseline_city.is_empty() {
            baseline_city = buckets[city_b].clone();
            baseline_country = buckets[country_b].clone();
        } else {
            assert_eq!(buckets[city_b], baseline_city);
            assert_eq!(buckets[country_b], baseline_country);
        }
    }

    // At z=14.2, city micro-label overlapping surviving city text must be culled cleanly.
    let cam14 = test_camera(14.2);
    let vis14 = vis | StudioLayerId::CityMicroLabels.bit();
    grid.clear_drawn();
    grid.reset(cam14.width_px, cam14.height_px);
    for b in &mut buckets { b.clear(); }
    grid.cull_world_into(&cam14, vis14, &records, &src_indices, &mut buckets);
    // City text sits above anchor (`ny - ~15px` at z=14); place a ward right on top of city text.
    let ward_ny = ny - (18.0 / (512.0 * 16384.0)) as f32;
    let ward_overlap = make_record(nx, ward_ny, 36.0, 14.0, 50.0, 20, 0, 6, 14.0, 22.0, StudioLayerId::CityMicroLabels, 10, SYMBOL_KIND_TEXT);
    let ward_clear = make_record(nx, ny + (80.0 / (512.0 * 16384.0)) as f32, 36.0, 14.0, 40.0, 20, 6, 6, 14.0, 22.0, StudioLayerId::CityMicroLabels, 11, SYMBOL_KIND_TEXT);
    grid.reset(cam14.width_px, cam14.height_px);
    let mut micro_out = Vec::new();
    let micro_n = grid.cull_into(&cam14, vis14, &[ward_overlap, ward_clear], &(0..12).collect::<Vec<u32>>(), &mut micro_out);
    assert_eq!(micro_n, 1, "overlapping ward must yield to visible world city name while clear ward survives");
    assert_eq!(micro_out, (6..12).collect::<Vec<u32>>());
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

#[test]
fn terrain_rtt_high_zoom_z18_coordinates_have_zero_staircase_quantization() {
    let key = TileKey::new(18, 138_211, 95_402);
    let mut u = TerrainRttUniforms {
        bounds: [0.0; 4],
        tri_grid: [0.0; 4],
        scale_info: [0.0; 4],
        volc_t0: [0.0; 4],
        volc_t1: [0.0; 4],
        volc_union_y: [0.0; 4],
        bounds_ny: [0.0; 4],
        tile_origin: [0.0; 4],
        tile_steps: [0.0; 4],
        tile_merc: [0.0; 4],
        tile_info: [0; 4],
        grid_bases0: [0; 4],
        grid_bases1: [0; 4],
        grid_bases2: [0; 4],
        counts_flags: [0; 4],
    };
    populate_tile_rtt_uniforms(&mut u, key);

    let inv_scale = 1.0 / (1u64 << key.z) as f64;
    let cp_lon = u.tile_origin[0] - 0.125_f32;
    let cp_lat = u.tile_origin[1] + 0.085_f32;
    let mut prev_dvx = f32::NEG_INFINITY;
    let mut prev_dvy = f32::INFINITY;
    for g in 120..=140 {
        let uv = (g as f32) - 130.0_f32;
        let off_lon = u.tile_origin[2] + uv * u.tile_steps[0];
        let off_lat = u.tile_origin[3] + uv * (u.tile_steps[1] + uv * u.tile_steps[2]);

        // Exact GLSL f32 offset relative to a nearby Voronoi cell center `cp`.
        let dvx = (u.tile_origin[0] - cp_lon) + off_lon;
        let dvy = (u.tile_origin[1] - cp_lat) + off_lat;
        assert!(dvx > prev_dvx, "adjacent z=18 X texels must stay strictly distinct at g={g}");
        assert!(dvy < prev_dvy, "adjacent z=18 Y texels must stay strictly distinct at g={g}");
        if prev_dvx.is_finite() {
            let step_x = (dvx - prev_dvx) as f64;
            let expected_x = 360.0 * inv_scale / 256.0;
            assert!((step_x - expected_x).abs() < 1e-7, "X staircase drift at g={g}: {step_x} vs {expected_x}");
        }
        prev_dvx = dvx;
        prev_dvy = dvy;

        // Verify parity against exact f64 Mercator coordinates.
        let nx_ref = (f64::from(key.x) + (f64::from(g) - 1.5) / 256.0) * inv_scale;
        let ny_ref = (f64::from(key.y) + (f64::from(g) - 1.5) / 256.0) * inv_scale;
        let lon_ref = nx_ref * 360.0 - 180.0;
        let lat_ref = (std::f64::consts::PI - 2.0 * std::f64::consts::PI * ny_ref)
            .sinh()
            .atan()
            .to_degrees();
        let lon_gpu = f64::from(u.tile_origin[0]) + f64::from(off_lon);
        let lat_gpu = f64::from(u.tile_origin[1]) + f64::from(off_lat);
        assert!((lon_gpu - lon_ref).abs() < 1e-6, "lon err at g={g}");
        assert!((lat_gpu - lat_ref).abs() < 1e-6, "lat err at g={g}");
    }
}

#[test]
fn region_invalidation_tile_overlap_matches_mercator_footprints() {
    let bounds = [0.26, 0.26, 0.49, 0.49];
    assert!(tile_overlaps_merc_bounds(TileKey::new(0, 0, 0), bounds));
    assert!(tile_overlaps_merc_bounds(TileKey::new(2, 1, 1), bounds));
    assert!(!tile_overlaps_merc_bounds(TileKey::new(2, 0, 0), bounds));
    assert!(!tile_overlaps_merc_bounds(TileKey::new(2, 2, 2), bounds));
}
