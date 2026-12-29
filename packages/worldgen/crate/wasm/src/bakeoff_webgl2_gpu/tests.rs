//! Unit tests for the Studio WebGL2 GPU-First Engine (`bakeoff_webgl2_gpu`): GLSL 300 es
//! composition across all 14 programs, `std140` UBO alignment, 2048-wide 2D data textures,
//! highlight ring RTC geometry, fast 8×8 px `u64` label collision with visibility masks &
//! and drawn-symbol snapshots.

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
use super::terrain_rtt::{
    data_tex_height, populate_tile_rtt_uniforms, TerrainRttUniforms, DATA_TEX_WIDTH,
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
fn road_tier_width_ladder_preserves_hierarchy_across_zooms() {
    let (lvs, lfs) = shader_sources_for(ProgramId::LinePull, false);
    for needle in [
        "mix(4.10, 4.95, zoom_t)",
        "mix(2.70, 3.30, zoom_t)",
        "mix(2.20, 2.75, zoom_t)",
        "mix(4.80, 5.80, smoothstep(7.2, 13.5, frame.zoom))",
        "mix(3.25, 3.90, smoothstep(7.2, 14.0, frame.zoom))",
        "mix(2.70, 3.25, smoothstep(7.2, 15.0, frame.zoom))",
    ] {
        assert!(lvs.contains(needle), "LINE_PULL_VS missing expected road width ladder term: {needle}");
    }
    assert!(lfs.contains("mix(0.56, 0.62, smoothstep(8.0, 12.0, frame.zoom))"));
    assert!(lfs.contains("eval_cased_dash("));

    let smoothstep = |e0: f32, e1: f32, x: f32| -> f32 {
        let t = ((x - e0) / (e1 - e0)).clamp(0.0, 1.0);
        t * t * (3.0 - 2.0 * t)
    };
    let mix = |a: f32, b: f32, t: f32| a + (b - a) * t;
    let route_px = |cat: u8, z: f32| -> f32 {
        let zt = smoothstep(3.0, 7.0, z);
        let base = match cat {
            3 => mix(4.10, 4.95, zt),
            2 => mix(2.70, 3.30, zt),
            _ => mix(2.20, 2.75, zt),
        };
        let px_per_m = (512.0 * 2.0_f32.powf(z)) / (2.0 * std::f32::consts::PI * 6_371_008.8 * 41.0_f32.to_radians().cos());
        let (meters, floor_px) = match cat {
            3 => (12.0, mix(4.80, 5.80, smoothstep(7.2, 13.5, z))),
            2 => (7.5, mix(3.25, 3.90, smoothstep(7.2, 14.0, z))),
            _ => (4.5, mix(2.70, 3.25, smoothstep(7.2, 15.0, z))),
        };
        mix(base, (meters * px_per_m).max(floor_px), smoothstep(7.0, 8.2, z))
    };

    for step in 12..=36 {
        let z = step as f32 * 0.25; // z = 3.00 ..= 9.00
        let paved = route_px(3, z);
        let cart = route_px(2, z);
        let trail = route_px(1, z);
        assert!(
            paved >= 1.40 * cart,
            "z={z:.2}: paved ({paved:.2}px) must be >= 1.40x cart ({cart:.2}px)"
        );
        assert!(
            cart >= 1.15 * trail,
            "z={z:.2}: cart ({cart:.2}px) must be >= 1.15x trail ({trail:.2}px)"
        );
        assert!(trail >= 2.20, "z={z:.2}: trail ({trail:.2}px) must stay >= 2.20px for crisp casing");
    }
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
fn data_texture_height_holds_every_texel_at_the_shader_row_width() {
    // `dcoord` in `glsl_terrain_rtt.rs` addresses texel `idx` at `(idx & 2047, idx >> 11)`.
    assert_eq!(DATA_TEX_WIDTH, 2048);
    assert_eq!(data_tex_height(0), 1);
    assert_eq!(data_tex_height(1), 1);
    assert_eq!(data_tex_height(2048), 1);
    assert_eq!(data_tex_height(2049), 2);
    assert_eq!(data_tex_height(2_500_000), 1221);
    for idx in [0u32, 1, 2047, 2048, 2049, 4095, 4096, 1_234_567] {
        assert!((idx >> 11) < data_tex_height(idx as usize + 1));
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

/// A label record: anchor `(nx, ny)`, half size in px, `(first index, index count)`,
/// `(min zoom, max zoom)` and `(layer, entity id, symbol kind)`.
fn make_record(
    anchor: (f32, f32),
    half_px: (f32, f32),
    priority: f32,
    category: u32,
    indices: (u32, u32),
    zooms: (f32, f32),
    id: (StudioLayerId, u32, u32),
) -> GpuLabelRecord {
    GpuLabelRecord {
        anchor_nx: anchor.0,
        anchor_ny: anchor.1,
        half_w_px: half_px.0,
        half_h_px: half_px.1,
        priority,
        min_zoom: zooms.0,
        max_zoom: zooms.1,
        category,
        first_index: indices.0,
        index_count: indices.1,
        is_ocean_pass: 0,
        layer_id: id.0 as u32,
        entity_id: id.1,
        symbol_kind: id.2,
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
    let icon = make_record((nx, ny), (6.66, 6.66), 50.0, 14, (0, 6), (0.0, 11.0), (StudioLayerId::CityLabels, 42, SYMBOL_KIND_ICON));
    let name = make_record((nx, ny), (40.0, 12.0), 40.0, 4, (6, 12), (0.0, 14.5), (StudioLayerId::CityLabels, 42, SYMBOL_KIND_TEXT));
    // Lower-priority overlapping city name at same anchor MUST be culled!
    let dup = make_record((nx, ny), (40.0, 12.0), 20.0, 2, (18, 6), (0.0, 14.5), (StudioLayerId::CityLabels, 99, SYMBOL_KIND_TEXT));
    // Hidden volcano layer record MUST be skipped when its visibility bit is 0!
    let hidden_volc = make_record((nx + 0.02, ny), (8.0, 8.0), 99.0, 33, (24, 6), (0.0, 22.0), (StudioLayerId::Volcanoes, 7, SYMBOL_KIND_ICON));

    let src_indices: Vec<u32> = (0..30).collect();
    let vis_city_only = StudioLayerId::CityLabels.bit();
    let mut grid = LabelCullGrid::default();
    grid.clear_drawn();
    grid.reset();
    let mut buckets: [Vec<u32>; WORLD_SYMBOL_LAYER_COUNT] = std::array::from_fn(|_| Vec::new());
    let accepted = grid.cull_world_into(&cam, vis_city_only, &[hidden_volc, icon, name, dup], &src_indices, &mut buckets);

    assert_eq!(accepted, 2, "icon and its name above it should both be accepted while hidden volcano is skipped");
    let city_bucket = world_symbol_bucket(StudioLayerId::CityLabels as u32).unwrap();
    let volc_bucket = world_symbol_bucket(StudioLayerId::Volcanoes as u32).unwrap();
    assert_eq!(buckets[city_bucket], (0..18).collect::<Vec<u32>>());
    assert!(buckets[volc_bucket].is_empty());

    // Verify the 12-float drawn-symbol snapshot.
    let snap = grid.drawn_symbols_packed();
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
    grid.reset();
    for b in &mut buckets { b.clear(); }
    let accepted2 = grid.cull_world_into(&cam, vis_both, &[hidden_volc, icon, name, dup], &src_indices, &mut buckets);
    assert_eq!(accepted2, 3);
    assert_eq!(buckets[volc_bucket], (24..30).collect::<Vec<u32>>());
    assert_eq!(grid.drawn_symbols_packed().len(), 3 * DRAWN_SYMBOL_STRIDE);
}

#[test]
fn label_cull_prevents_pan_flicker_fractional_zoom_flicker_and_micro_overlap() {
    let [cnx, cny] = lon_lat_to_mercator(0.0, 0.0);
    let (nx, ny) = (cnx as f32, cny as f32);

    let mut cap_icon = make_record((nx, ny), (6.66, 6.66), 40.0, 14, (0, 6), (0.0, 11.0), (StudioLayerId::CityLabels, 1, SYMBOL_KIND_ICON));
    cap_icon._pad0 = GpuLabelRecord::pack_meta(1, true, 0);
    let mut cap_text = make_record((nx, ny), (40.0, 12.45), 40.0, 4, (6, 12), (0.0, 14.5), (StudioLayerId::CityLabels, 1, SYMBOL_KIND_TEXT));
    cap_text._pad0 = GpuLabelRecord::pack_meta(4, false, 0);
    cap_text._pad1 = 73.0_f32.to_bits();
    let mut country = make_record((nx, ny), (70.0, 18.65), 100.0, 5, (54, 12), (0.0, 22.0), (StudioLayerId::CountryLabels, 1, SYMBOL_KIND_TEXT));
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
        grid.reset();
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
    grid.reset();
    for b in &mut buckets { b.clear(); }
    grid.cull_world_into(&cam14, vis14, &records, &src_indices, &mut buckets);
    // City text sits above anchor (`ny - ~15px` at z=14); place a ward right on top of city text.
    let ward_ny = ny - (18.0 / (512.0 * 16384.0)) as f32;
    let ward_overlap = make_record((nx, ward_ny), (36.0, 14.0), 50.0, 20, (0, 6), (14.0, 22.0), (StudioLayerId::CityMicroLabels, 10, SYMBOL_KIND_TEXT));
    let ward_clear = make_record((nx, ny + (80.0 / (512.0 * 16384.0)) as f32), (36.0, 14.0), 40.0, 20, (6, 6), (14.0, 22.0), (StudioLayerId::CityMicroLabels, 11, SYMBOL_KIND_TEXT));
    grid.reset();
    let mut micro_out = Vec::new();
    let micro_n = grid.cull_into(&cam14, vis14, &[ward_overlap, ward_clear], &(0..12).collect::<Vec<u32>>(), &mut micro_out);
    assert_eq!(micro_n, 1, "overlapping ward must yield to visible world city name while clear ward survives");
    assert_eq!(micro_out, (6..12).collect::<Vec<u32>>());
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

#[test]
fn label_index_stream_uploads_only_when_the_buffer_would_change() {
    let mut stream = super::label_cull::LabelIndexStream::default();
    assert!(stream.needs_upload(7, &[0, 1, 2]), "first indices must be sent");
    assert!(!stream.needs_upload(7, &[0, 1, 2]), "a still camera sends nothing");
    assert!(!stream.needs_upload(7, &[]), "nothing drawn leaves the buffer alone");
    assert!(!stream.needs_upload(7, &[0, 1, 2]), "the buffer still holds the last indices");
    assert!(stream.needs_upload(7, &[0, 1, 5]), "changed indices must be sent");
    assert!(stream.needs_upload(8, &[0, 1, 5]), "a new buffer holds nothing yet");
}

fn test_smoothstep(e0: f64, e1: f64, x: f64) -> f64 {
    let t = ((x - e0) / (e1 - e0)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

fn test_octave_state(d_merc: f64, z: f64, z_phys: f64) -> (f64, f64, f64) {
    let z_oct = z.floor();
    let s_oct = d_merc * 512.0 * 2.0_f64.powf(z_oct);
    let lock_oct = z_oct.min(z_phys);
    let s_lock = s_oct * 2.0_f64.powf(lock_oct - z_oct);
    let scale_lock = 2.0_f64.powf(z - lock_oct);
    let frac_lock = if z < z_phys { z - z_oct } else { 0.0 };
    (s_lock, scale_lock, frac_lock)
}

fn test_octave_offsets(s_lock: f64, scale_lock: f64, period: f64) -> (f64, f64) {
    let glsl_mod = |x: f64, y: f64| x - y * (x / y).floor();
    let half_p = period * 0.5;
    let u0 = (glsl_mod(s_lock + half_p, period) - half_p) * scale_lock;
    let u1 = (glsl_mod(s_lock, period) - half_p) * scale_lock;
    (u0, u1)
}

fn eval_cased_core_cpu(d_merc: f64, z: f64, period: f64, core_len: f64, core_r: f64) -> f64 {
    let (s_lock, scale_lock, frac_lock) = test_octave_state(d_merc, z, 30.0);
    let (u0, u1) = test_octave_offsets(s_lock, scale_lock, period);
    let odd_t = test_smoothstep(0.28, 0.92, frac_lock);
    let seg0 = (core_len * 0.5 - core_r).max(0.0);
    let c0 = 1.0 - test_smoothstep(core_r - 0.35, core_r + 0.35, (u0.abs() - seg0).max(0.0));
    let odd_len = core_len * 0.35 + (core_len - core_len * 0.35) * odd_t;
    let seg1 = (odd_len * 0.5 - core_r).max(0.0);
    let c1 = (1.0 - test_smoothstep(core_r - 0.35, core_r + 0.35, (u1.abs() - seg1).max(0.0))) * odd_t;
    c0.max(c1)
}

fn eval_tick_cpu(d_merc: f64, z: f64, z_phys: f64, period: f64, inner: f64, outer: f64) -> f64 {
    let (s_lock, scale_lock, frac_lock) = test_octave_state(d_merc, z, z_phys);
    let (u0, u1) = test_octave_offsets(s_lock, scale_lock, period);
    let m0 = 1.0 - test_smoothstep(inner, outer, u0.abs());
    let odd_w = test_smoothstep(0.25, 0.92, frac_lock);
    let m1 = (1.0 - test_smoothstep(inner, outer, u1.abs())) * odd_w;
    m0.max(m1)
}

#[test]
fn line_shaders_use_octave_anchored_patterns() {
    let (lvs, lfs) = shader_sources_for(ProgramId::LinePull, false);
    let (clvs, clfs) = shader_sources_for(ProgramId::CityLinePull, false);

    assert!(lvs.contains("v_lineMetrics = vec2(pv.uv.x * px_per_unit_oct"));
    assert!(clvs.contains("v_lineMetrics = vec2(pv.uv.x * px_per_unit_oct"));

    for (name, fs) in [("LinePull", &lfs), ("CityLinePull", &clfs)] {
        assert!(fs.contains("line_octave_state("), "{name} FS missing line_octave_state");
        assert!(fs.contains("octave_offsets_px("), "{name} FS missing octave_offsets_px");
        assert!(fs.contains("eval_octave_tick("), "{name} FS missing eval_octave_tick");
        assert!(fs.contains("eval_octave_dash("), "{name} FS missing eval_octave_dash");
        assert!(!fs.contains("mod(s_px"), "{name} FS must not wrap s_px with mod()");
        assert!(!fs.contains("fract(s_px"), "{name} FS must not wrap s_px with fract()");
    }
}

#[test]
fn cased_dashes_stay_anchored_without_marching_across_zooms() {
    for &(label, period, core_len, core_r) in &[
        ("cart", 14.0, 14.0 * 0.60, 0.95),
        ("trail", 9.0, 9.0 * 0.46, 0.72),
        ("sea-lane", 14.0, 7.2, 0.72),
    ] {
        let w5 = period / (512.0 * 32.0);
        let dash_center = 137.0 * w5;
        for step in 0..=40 {
            let z = 5.0 + step as f64 * 0.05;
            let v = eval_cased_core_cpu(dash_center, z, period, core_len, core_r);
            assert!(v > 0.99, "{label}: dash center drifted at z={z:.2} (val={v:.3})");
        }
        let mut prev_mid = 0.0_f64;
        for step in 1..20 {
            let z = 5.0 + step as f64 * 0.05;
            let gap = eval_cased_core_cpu(137.32 * w5, z, period, core_len, core_r);
            assert!(gap < 0.05, "{label}: open gap oscillated at z={z:.2} (val={gap:.3})");
            let mid = eval_cased_core_cpu(137.50 * w5, z, period, core_len, core_r);
            assert!(mid + 1e-6 >= prev_mid, "{label}: midpoint oscillated at z={z:.2}");
            prev_mid = mid;
        }
        assert!(prev_mid > 0.99, "{label}: midpoint did not reach 1.0 before next octave");
        for boundary in [6.0_f64, 7.0_f64] {
            for sample in 0..200 {
                let d = (100.0 + sample as f64 * 0.013) * w5;
                let lo = eval_cased_core_cpu(d, boundary - 1e-4, period, core_len, core_r);
                let hi = eval_cased_core_cpu(d, boundary + 1e-4, period, core_len, core_r);
                assert!((lo - hi).abs() < 0.02, "{label}: pop at z={boundary}: {lo:.4} vs {hi:.4}");
            }
        }
    }
}

#[test]
fn rail_ties_stay_anchored_across_macro_and_physical_zooms() {
    let w5_rail = 10.5 / (512.0 * 32.0);
    for step in 0..=40 {
        let z = 5.0 + step as f64 * 0.05;
        let v = eval_tick_cpu(211.0 * w5_rail, z, 30.0, 10.5, 0.70, 1.50);
        assert!(v > 0.99, "macro rail tie drifted at z={z:.2} (val={v:.3})");
    }
    for sample in 0..200 {
        let d = (200.0 + sample as f64 * 0.017) * w5_rail;
        let lo = eval_tick_cpu(d, 5.9999, 30.0, 10.5, 0.70, 1.50);
        let hi = eval_tick_cpu(d, 6.0001, 30.0, 10.5, 0.70, 1.50);
        assert!((lo - hi).abs() < 0.02, "macro rail tie pop at z=6: {lo:.4} vs {hi:.4}");
    }

    let w17_detail = 4.5 / (512.0 * 2.0_f64.powf(17.0));
    for step in 0..=60 {
        let z = 15.0 + step as f64 * 0.075;
        let eff_p = if z >= 17.0 { 4.5 * 2.0_f64.powf(z - 17.0) } else { 4.5 };
        let half = (eff_p * 0.16).max(0.85);
        let v = eval_tick_cpu(96.0 * w17_detail, z, 17.0, 4.5, half - 0.45, half + 0.45);
        assert!(v > 0.99, "detail rail tie drifted at z={z:.2} (val={v:.3})");
    }
    for sample in 0..200 {
        let d = (80.0 + sample as f64 * 0.019) * w17_detail;
        let lo = eval_tick_cpu(d, 16.9999, 17.0, 4.5, 0.40, 1.30);
        let hi = eval_tick_cpu(d, 17.0001, 17.0, 4.5, 0.40, 1.30);
        assert!((lo - hi).abs() < 0.02, "detail rail tie pop at z=17: {lo:.4} vs {hi:.4}");
    }
}
