//! Production WebGL2 GPU scene, city scene, lazy overlay, label, and river-taper invariant tests.

use fmg_worldgen::bakeoff_tiles::{GlyphMetricsTable, RawMesh, SliceTileCache, CLIPPED_SEGMENT_FLOATS};
use fmg_worldgen::bakeoff_world_gpu::{
    pack_label_records_bytes, pack_label_records_u32, pack_share_nibbles, service_lane_code, ChunkedLineLayer,
    ChunkedPolyLayer, CityGpuScene, GpuLabelRecord, SceneWarmup, StudioLayerId, WarmScene, WorldGpuCache, WorldGpuLabels, WorldGpuScene,
    WorldTerrainGpuTables, GPU_LABEL_RECORD_WORDS, STUDIO_LAYER_COUNT, SYMBOL_KIND_ICON, SYMBOL_KIND_TEXT,
    WORLD_CHUNK_COUNT, WORLD_CHUNK_SCALE,
};
use fmg_worldgen::core::LandmassTemplate;
use fmg_worldgen::loaded_world::LoadedWorld;
use fmg_worldgen::pipeline::{generate_world, GenerateWorldParams};
use std::sync::{Arc, OnceLock};

fn assert_send_sync<T: Send + Sync>() {}

fn shared_world() -> &'static (LoadedWorld, SliceTileCache, WorldGpuCache, GlyphMetricsTable) {
    static DATA: OnceLock<(LoadedWorld, SliceTileCache, WorldGpuCache, GlyphMetricsTable)> = OnceLock::new();
    DATA.get_or_init(|| {
        let params = GenerateWorldParams {
            world_seed: 2026,
            target_cell_count: Some(4_000),
            template: Some(LandmassTemplate::Continents),
            ..Default::default()
        };
        let state = generate_world(&params, &mut |_, _| {});
        let world = LoadedWorld::from_state(state);
        let slice_cache = SliceTileCache::build(&world);
        let atlas = GlyphMetricsTable::ascii_default();
        let gpu_cache = WorldGpuCache::build(&world, &slice_cache, &atlas);
        (world, slice_cache, gpu_cache, atlas)
    })
}

/// The scene a renderer attaches is the same whether it was warmed on the pool while the caller
/// did other work, or built in one go at attach.
#[test]
fn a_scene_warmed_on_the_pool_is_the_scene_built_at_attach() {
    let (world, _, built, atlas) = shared_world();
    let fresh = Arc::new(LoadedWorld::from_state(world.state.clone()));
    let warm = SceneWarmup::start(Arc::clone(&fresh), Arc::new(atlas.clone())).finish().expect("the pool builds the scene");
    let (warmed, _) = WorldGpuCache::from_warm(&fresh, warm);
    assert_eq!(format!("{:?}", warmed.terrain), format!("{:?}", built.terrain));
    assert_eq!(format!("{:?}", warmed.scene), format!("{:?}", built.scene));
    assert_eq!(format!("{:?}", warmed.labels), format!("{:?}", built.labels));
}

/// The tile caches built alongside a world's last generation stage are the ones its finished
/// state gives: the same tiles and the same scene as that state loaded afresh.
#[test]
fn caches_built_during_the_last_stage_match_the_finished_world() {
    for (template, world_seed) in [(LandmassTemplate::Continents, 7), (LandmassTemplate::Mediterranean, 31337)] {
        let params =
            GenerateWorldParams { world_seed, target_cell_count: Some(4_000), template: Some(template), ..Default::default() };
        let params_jsb = fmg_worldgen::jsb::to_bytes(&params).expect("params encode");
        let mut generated = LoadedWorld::generate_mesh_jsb(&params_jsb).expect("mesh");
        generated.finish_generate(&mut |_, _| {});
        let fresh = LoadedWorld::from_state(generated.state.clone());
        for (z, x, y) in [(0, 0, 0), (3, 4, 3), (5, 16, 15)] {
            assert_eq!(generated.compile_tile_bundle(z, x, y), fresh.compile_tile_bundle(z, x, y), "tile {z}/{x}/{y}");
        }
        let atlas = GlyphMetricsTable::ascii_default();
        let (early, late) = (WarmScene::build(&generated, &atlas), WarmScene::build(&fresh, &atlas));
        assert_eq!(format!("{:?}", early.terrain), format!("{:?}", late.terrain));
        assert_eq!(format!("{:?}", early.scene), format!("{:?}", late.scene));
        assert_eq!(format!("{:?}", early.labels), format!("{:?}", late.labels));
    }
}

#[test]
fn world_gpu_types_are_send_sync() {
    assert_send_sync::<LoadedWorld>();
    assert_send_sync::<SliceTileCache>();
    assert_send_sync::<GlyphMetricsTable>();
    assert_send_sync::<WorldGpuCache>();
    assert_send_sync::<WorldTerrainGpuTables>();
    assert_send_sync::<WorldGpuScene>();
    assert_send_sync::<CityGpuScene>();
    assert_send_sync::<WorldGpuLabels>();
}

#[test]
fn glyph_metrics_table_round_trip() {
    let default_table = GlyphMetricsTable::ascii_default();
    assert!(default_table.get('A').is_some());
    assert!(default_table.get(' ').is_some());
    assert!(default_table.get('\u{E001}').is_some());

    let packed = default_table.to_packed_f32();
    let unpacked = GlyphMetricsTable::from_packed_f32(&packed);
    assert_eq!(unpacked.base_font_size, default_table.base_font_size);
    assert_eq!(unpacked.atlas_pad, default_table.atlas_pad);
    for ch in ['A', 'z', '0', ' ', '\u{E000}', '\u{E001}', '\u{E002}', '\u{E003}'] {
        assert_eq!(unpacked.get(ch), default_table.get(ch), "mismatch for glyph {ch:?}");
    }
}

fn assert_valid_chunked_poly(scene: &WorldGpuScene, layer: &ChunkedPolyLayer, name: &str) {
    assert_eq!(layer.vertices.len() % 6, 0, "{name} vertices stride");
    assert_eq!(layer.indices.len() % 3, 0, "{name} indices stride");
    let v_count = (layer.vertices.len() / 6) as u32;
    assert!(layer.vertices.iter().all(|v| v.is_finite()), "{name} finite vertices");
    assert!(layer.indices.iter().all(|&i| i < v_count), "{name} indices in range");
    let mut covered = 0u32;
    for r in &layer.ranges {
        assert!((r.chunk_index as usize) < scene.chunks.len());
        assert_eq!(r.first, covered, "{name} contiguous ranges");
        assert!(r.count > 0 && r.count % 3 == 0);
        covered += r.count;
    }
    assert_eq!(covered as usize, layer.indices.len(), "{name} ranges cover all indices");
}

fn assert_valid_chunked_line(scene: &WorldGpuScene, layer: &ChunkedLineLayer, name: &str) {
    assert_eq!(layer.segments.len() % CLIPPED_SEGMENT_FLOATS, 0, "{name} segment stride");
    assert!(layer.segments.iter().all(|v| v.is_finite()), "{name} finite segments");
    let total_segs = (layer.segments.len() / CLIPPED_SEGMENT_FLOATS) as u32;
    let mut covered = 0u32;
    for r in &layer.ranges {
        assert!((r.chunk_index as usize) < scene.chunks.len());
        assert_eq!(r.first, covered, "{name} contiguous line ranges");
        assert!(r.count > 0);
        covered += r.count;
    }
    assert_eq!(covered, total_segs, "{name} ranges cover all segments");
}

#[test]
fn world_gpu_scene_chunks_and_rtc_precision_are_valid() {
    let (_, _, gpu_cache, _) = shared_world();
    let scene = &gpu_cache.scene;
    assert_eq!(scene.chunks.len(), WORLD_CHUNK_COUNT);
    assert_eq!(scene.chunk_scale, WORLD_CHUNK_SCALE as f32);

    assert_valid_chunked_poly(scene, &scene.map_ocean, "map_ocean");
    assert_valid_chunked_poly(scene, &scene.landmass, "landmass");
    assert_valid_chunked_poly(scene, &scene.lakes, "lakes");
    assert_valid_chunked_poly(scene, &scene.polities, "polities");
    assert_valid_chunked_poly(scene, &scene.river_water, "river_water");
    assert_valid_chunked_poly(scene, &scene.river_bars, "river_bars");

    assert_valid_chunked_line(scene, &scene.coastlines, "coastlines");
    assert_valid_chunked_line(scene, &scene.borders, "borders");
    assert_valid_chunked_line(scene, &scene.map_frame, "map_frame");
    assert_valid_chunked_line(scene, &scene.rivers, "rivers");
    assert_valid_chunked_line(scene, &scene.waterfalls, "waterfalls");
    assert_valid_chunked_line(scene, &scene.routes, "routes");
    assert_valid_chunked_line(scene, &scene.rails, "rails");

    assert!(!scene.map_ocean.indices.is_empty());
    assert!(!scene.landmass.indices.is_empty());
    assert!(!scene.polities.indices.is_empty());
    assert!(!scene.coastlines.segments.is_empty());

    let has_full_trails = scene.routes.segments.as_chunks::<CLIPPED_SEGMENT_FLOATS>().0.iter().any(|s| s[7] < 1.5);
    let has_overview_trails = scene.overview.routes.segments.as_chunks::<CLIPPED_SEGMENT_FLOATS>().0.iter().any(|s| s[7] < 1.5);
    assert_eq!(has_overview_trails, has_full_trails, "overview.routes must preserve trails (cat == 1)");

    let [x0, y0, x1, y1] = scene.world_merc_bounds;
    let all_vis = scene.visible_chunks(x0, y0, x1, y1);
    assert!(!all_vis.is_empty());
    let cx = (x0 + x1) * 0.5;
    let cy = (y0 + y1) * 0.5;
    let small_vis = scene.visible_chunks(cx - 0.001, cy - 0.001, cx + 0.001, cy + 0.001);
    assert!(!small_vis.is_empty() && small_vis.len() < all_vis.len());
}

fn assert_valid_raw_mesh(mesh: &RawMesh, stride: usize, name: &str) {
    assert_eq!(mesh.vertices.len() % stride, 0, "{name} stride");
    assert_eq!(mesh.indices.len() % 3, 0, "{name} indices % 3");
    let vc = (mesh.vertices.len() / stride) as u32;
    assert!(mesh.vertices.iter().all(|v| v.is_finite()), "{name} finite");
    assert!(mesh.indices.iter().all(|&i| i < vc), "{name} indices in range");
}

fn assert_city_lines_and_micro_labels(city: &CityGpuScene) {
    for (name, segs) in [
        ("city_streets", &city.city_streets),
        ("city_rail_tracks", &city.city_rail_tracks),
        ("city_walls", &city.city_walls),
        ("city_details", &city.city_details),
        ("city_rail_details", &city.city_rail_details),
        ("city_routes", &city.city_routes),
        ("city_rails", &city.city_rails),
        ("city_rails_through", &city.city_rails_through),
    ] {
        assert_eq!(segs.len() % CLIPPED_SEGMENT_FLOATS, 0, "{name} stride");
        assert!(segs.iter().all(|v| v.is_finite()), "{name} finite");
    }
    assert!(!city.city_details.is_empty(), "capital city must emit detail outlines");
    for seg in city.city_details.as_chunks::<CLIPPED_SEGMENT_FLOATS>().0 {
        let kind = seg[9].round() as i32;
        assert!((20..=23).contains(&kind) || (36..=38).contains(&kind), "city_details lineKind: {kind}");
    }
    for seg in city.city_rail_details.as_chunks::<CLIPPED_SEGMENT_FLOATS>().0 {
        let kind = seg[9].round() as i32;
        assert!(kind == 24 || (26..=34).contains(&kind), "city_rail_details lineKind: {kind}");
    }
    for win in city.micro_labels.windows(2) {
        assert!(win[0].priority >= win[1].priority);
    }
    for r in &city.micro_labels {
        assert_eq!(r.layer_id, StudioLayerId::CityMicroLabels as u32);
        assert_eq!(r.symbol_kind, SYMBOL_KIND_TEXT);
        assert!((r.first_index + r.index_count) as usize <= city.micro_label_mesh.indices.len());
    }
}

#[test]
fn city_gpu_scene_is_lazy_single_triangulated_and_valid() {
    let (world, slice_cache, gpu_cache, atlas) = shared_world();
    let (cap_lon, cap_lat) = slice_cache.capital_coord();
    let cap_idx = slice_cache
        .settlements
        .iter()
        .position(|s| (s.lon - cap_lon).abs() < 1e-9 && (s.lat - cap_lat).abs() < 1e-9)
        .expect("capital settlement found");

    assert!(!gpu_cache.is_city_compiled(cap_idx));
    let city = gpu_cache.resolve_city_scene(world, slice_cache, atlas, cap_idx).expect("capital CityGpuScene compiles");
    assert!(gpu_cache.is_city_compiled(cap_idx));
    assert_eq!(city.settlement_index, cap_idx);
    assert!(city.merc_per_meter > 0.0 && city.radius_merc > 0.0);

    assert_valid_raw_mesh(&city.city_ground, 6, "city_ground");
    assert_valid_raw_mesh(&city.city_rail_ground, 6, "city_rail_ground");
    assert_valid_raw_mesh(&city.city_water, 6, "city_water");
    assert_valid_raw_mesh(&city.city_buildings, 6, "city_buildings");
    assert_valid_raw_mesh(&city.micro_label_mesh, 10, "micro_label_mesh");
    assert!(!city.city_ground.is_empty() && !city.city_buildings.is_empty() && !city.city_streets.is_empty());

    for v in city.city_buildings.vertices.as_chunks::<6>().0 {
        assert!((v[4] - 20.0).abs() > 0.5, "city_buildings must not contain duplicated shadow triangles");
    }
    let (mut cursor, mut total_shadow_indices) = (city.shadow_ranges[0].first_index, 0u32);
    for (k, r) in city.shadow_ranges.iter().enumerate() {
        assert_eq!(r.height_class, (k + 1) as u8);
        assert_eq!(r.first_index, cursor);
        assert_eq!(r.index_count % 3, 0);
        assert!((r.offset_local - city.shadow_offset_local * (k + 1) as f32).abs() < 1e-5);
        cursor += r.index_count;
        total_shadow_indices += r.index_count;
    }
    assert!(total_shadow_indices > 0 && (cursor as usize) <= city.city_buildings.indices.len());
    assert_city_lines_and_micro_labels(&city);
}

#[test]
fn world_gpu_labels_are_sorted_and_packable() {
    let (_, _, gpu_cache, _) = shared_world();
    let labels = &gpu_cache.labels;
    assert_valid_raw_mesh(&labels.mesh, 10, "world_labels");
    assert!(!labels.records.is_empty());
    assert_eq!(std::mem::size_of::<GpuLabelRecord>(), GPU_LABEL_RECORD_WORDS * 4);

    for win in labels.records.windows(2) {
        assert!(
            win[0].priority >= win[1].priority,
            "labels must be sorted in descending priority order: {} < {}",
            win[0].priority,
            win[1].priority
        );
    }
    for r in &labels.records {
        assert!(r.anchor_nx.is_finite() && r.anchor_ny.is_finite());
        assert!(r.half_w_px > 0.0 && r.half_h_px > 0.0);
        assert!(r.index_count > 0 && r.index_count % 6 == 0);
        assert!((r.first_index + r.index_count) as usize <= labels.mesh.indices.len());
    }
    let words = labels.pack_records_u32();
    let bytes = labels.pack_records_bytes();
    assert_eq!(words.len(), labels.records.len() * GPU_LABEL_RECORD_WORDS);
    assert_eq!(bytes.len(), words.len() * 4);
    assert_eq!(pack_label_records_u32(&labels.records), words);
    assert_eq!(pack_label_records_bytes(&labels.records), bytes);
}

#[test]
fn studio_layer_id_covers_all_49_layers_with_roundtrip_and_unique_bits() {
    assert_eq!(STUDIO_LAYER_COUNT, 49);
    assert_eq!(StudioLayerId::ALL.len(), 49);
    let mut mask = 0u64;
    for (idx, &layer) in StudioLayerId::ALL.iter().enumerate() {
        assert_eq!(layer.index(), idx);
        let bit = layer.bit();
        assert_eq!(bit, 1u64 << idx);
        assert_eq!(mask & bit, 0, "duplicate bit for {layer:?}");
        mask |= bit;
        assert_eq!(StudioLayerId::from_id(layer.as_str()), Some(layer));
    }
    assert_eq!(mask, (1u64 << 49) - 1);
    assert_eq!(StudioLayerId::from_id("nonexistent-layer"), None);
    assert_eq!(StudioLayerId::MapOcean.as_str(), "map-ocean");
    assert_eq!(StudioLayerId::RuralSites.as_str(), "rural-sites");
}

#[test]
fn share_nibble_packing_is_lossless_in_f32_and_matches_shader_unpack() {
    let quant: [u8; 16] = [10, 0, 3, 7, 1, 9, 2, 0, 5, 4, 8, 6, 0, 1, 2, 10];
    let [w0, w1, w2] = pack_share_nibbles(&quant);
    let m0 = (w0 as f32).round() as u32;
    let m1 = (w1 as f32).round() as u32;
    let m2 = (w2 as f32).round() as u32;
    assert_eq!((m0, m1, m2), (w0, w1, w2));
    for (i, &expected) in quant.iter().enumerate() {
        let nib = if i < 5 {
            (m0 >> (i * 4)) & 15
        } else if i < 10 {
            (m1 >> ((i - 5) * 4)) & 15
        } else {
            (m2 >> ((i - 10) * 4)) & 15
        };
        assert_eq!(nib as u8, expected, "nibble {i} mismatch");
    }
}

fn assert_poly_overlay_valid(gpu: &WorldGpuCache, world: &LoadedWorld, layer: StudioLayerId) {
    let mesh = gpu.resolve_poly_overlay(world, layer).expect("poly overlay resolves");
    assert!(gpu.is_overlay_compiled(layer));
    assert_valid_chunked_poly(&gpu.scene, &mesh, layer.as_str());
    if matches!(
        layer,
        StudioLayerId::Biomes
            | StudioLayerId::Provinces
            | StudioLayerId::Municipalities
            | StudioLayerId::Religions
            | StudioLayerId::Languages
            | StudioLayerId::Cultures
    ) {
        assert!(!mesh.indices.is_empty(), "{layer:?} should produce polygons");
    }
    if matches!(layer, StudioLayerId::Religions | StudioLayerId::Languages | StudioLayerId::Cultures) {
        for v in mesh.vertices.as_chunks::<6>().0 {
            let (m0, m1, m2) = (v[3].round() as u32, v[4].round() as u32, v[5].round() as u32);
            assert!(m0 > 0 || m1 > 0 || m2 > 0, "{layer:?} share vertex must have >= 1 active nibble");
        }
    }
}

fn assert_line_overlay_valid(gpu: &WorldGpuCache, world: &LoadedWorld, layer: StudioLayerId) {
    let lines = gpu.resolve_line_overlay(world, layer).expect("line overlay resolves");
    assert!(gpu.is_overlay_compiled(layer));
    assert_valid_chunked_line(&gpu.scene, &lines, layer.as_str());
    if layer == StudioLayerId::Cells {
        assert!(!lines.segments.is_empty(), "cells wireframe must be non-empty");
    }
    if layer == StudioLayerId::RailServices && !lines.segments.is_empty() {
        for seg in lines.segments.as_chunks::<CLIPPED_SEGMENT_FLOATS>().0 {
            assert!((8..=10).contains(&(seg[7].round() as i32)));
            assert!((0..10).contains(&(seg[8].round() as i32)));
            assert!(seg[9] > 999_999.5);
        }
    }
    if layer == StudioLayerId::Teleportation && !lines.segments.is_empty() {
        assert!(lines.segments.as_chunks::<CLIPPED_SEGMENT_FLOATS>().0.iter().any(|seg| seg[7] > 7.5));
    }
}

#[test]
fn lazy_world_overlays_have_zero_startup_cost_and_valid_geometry() {
    let (world, slice_cache, _, atlas) = shared_world();
    let fresh_world = LoadedWorld::from_state(world.state.clone());
    let fresh_gpu = WorldGpuCache::build(&fresh_world, slice_cache, atlas);

    let poly_overlays = [
        StudioLayerId::Biomes,
        StudioLayerId::Provinces,
        StudioLayerId::Municipalities,
        StudioLayerId::Religions,
        StudioLayerId::Languages,
        StudioLayerId::Cultures,
        StudioLayerId::LandUse,
        StudioLayerId::SeismicZones,
    ];
    let line_overlays = [
        StudioLayerId::ProvinceBorders,
        StudioLayerId::MunicipalityBorders,
        StudioLayerId::FaultLines,
        StudioLayerId::RailServices,
        StudioLayerId::Airships,
        StudioLayerId::Teleportation,
        StudioLayerId::Cells,
    ];

    for &layer in poly_overlays.iter().chain(line_overlays.iter()) {
        assert!(!fresh_gpu.is_overlay_compiled(layer), "{layer:?} must NOT be pre-compiled");
    }
    assert!(fresh_gpu.resolve_poly_overlay(&fresh_world, StudioLayerId::Rivers).is_none());
    assert!(fresh_gpu.resolve_line_overlay(&fresh_world, StudioLayerId::Biomes).is_none());

    for &layer in &poly_overlays {
        assert_poly_overlay_valid(&fresh_gpu, &fresh_world, layer);
    }
    for &layer in &line_overlays {
        assert_line_overlay_valid(&fresh_gpu, &fresh_world, layer);
    }
    assert_eq!(service_lane_code(1, 0.0, 2, 0, false), 1_000_250.0);
    assert_eq!(service_lane_code(2, -0.5, 2, 1, false), 2_010_249.0);
}

#[test]
fn world_gpu_labels_populate_all_world_symbol_layers_with_metadata() {
    let (world, _, gpu_cache, _) = shared_world();
    let labels = &gpu_cache.labels;
    let mut counts = [0usize; STUDIO_LAYER_COUNT];
    for r in &labels.records {
        assert!((r.layer_id as usize) < STUDIO_LAYER_COUNT);
        assert!(r.symbol_kind == SYMBOL_KIND_TEXT || r.symbol_kind == SYMBOL_KIND_ICON);
        counts[r.layer_id as usize] += 1;
    }

    assert!(counts[StudioLayerId::CountryLabels.index()] > 0, "country-labels");
    assert!(counts[StudioLayerId::CityLabels.index()] > 0, "city-labels");
    if !world.state.provinces.is_empty() {
        assert!(counts[StudioLayerId::ProvinceLabels.index()] > 0, "province-labels");
    }
    if !world.state.municipalities.is_empty() {
        assert!(counts[StudioLayerId::MunicipalityLabels.index()] > 0, "municipality-labels");
    }
    assert!(counts[StudioLayerId::NaturalLandmarks.index()] > 0, "natural-landmarks");
    if !world.state.volcanoes.is_empty() {
        assert!(counts[StudioLayerId::Volcanoes.index()] > 0, "volcanoes");
    }
    if !world.state.waterfalls.as_deref().unwrap_or(&[]).is_empty() {
        assert!(counts[StudioLayerId::WaterfallLabels.index()] > 0, "waterfall-labels");
        assert!(!gpu_cache.scene.waterfalls.segments.is_empty(), "eager scene.waterfalls");
    }
    let has_mines = world.state.rural_sites.as_deref().unwrap_or(&[]).iter().any(|s| s.category == fmg_worldgen::core::RuralSiteCategory::Mining);
    let has_rural = world.state.rural_sites.as_deref().unwrap_or(&[]).iter().any(|s| s.category != fmg_worldgen::core::RuralSiteCategory::Mining);
    if has_mines {
        assert!(counts[StudioLayerId::MinesQuarries.index()] > 0, "mines-quarries");
    }
    if has_rural {
        assert!(counts[StudioLayerId::RuralSites.index()] > 0, "rural-sites");
    }
}

#[test]
fn static_world_polys_preserve_exact_unclipped_triangles_with_zero_subtile_seams() {
    let (world, _, gpu_cache, _) = shared_world();
    let sc = world.static_vector_tile_cache().expect("static_vector_tile_cache");
    let scene = &gpu_cache.scene;

    assert_eq!(scene.map_ocean.indices.len() / 3, sc.map_ocean.iter_world_triangles().len());
    assert_eq!(scene.map_ocean.indices.len() / 3, 2, "map_ocean must remain 2 exact unsplit triangles");
    assert_eq!(scene.landmass.indices.len() / 3, sc.landmass.iter_world_triangles().len());
    assert_eq!(scene.lakes.indices.len() / 3, sc.lakes.iter_world_triangles().len());
    assert_eq!(scene.polities.indices.len() / 3, sc.polities.iter_world_triangles().len());
}

#[test]
fn lazy_overlay_chunk_bounds_cull_independently_of_eager_chunks() {
    let (world, _, gpu_cache, _) = shared_world();
    let scene = &gpu_cache.scene;
    let [x0, y0, x1, y1] = scene.world_merc_bounds;

    let empty_eager_chunks: Vec<_> = scene
        .chunks
        .iter()
        .map(|c| fmg_worldgen::bakeoff_world_gpu::WorldChunkMeta {
            min_nx: f32::INFINITY,
            min_ny: f32::INFINITY,
            max_nx: f32::NEG_INFINITY,
            max_ny: f32::NEG_INFINITY,
            ..*c
        })
        .collect();

    for layer in [StudioLayerId::Biomes, StudioLayerId::SeismicZones] {
        let poly = gpu_cache.resolve_poly_overlay(world, layer).expect("poly overlay resolves");
        for r in &poly.ranges {
            assert!(r.rtc_bounds.iter().all(|v| v.is_finite()));
            assert!(r.rtc_bounds[0] <= r.rtc_bounds[2] && r.rtc_bounds[1] <= r.rtc_bounds[3]);
        }
        let vis = poly.visible_ranges(&empty_eager_chunks, x0, y0, x1, y1);
        assert_eq!(vis.len(), poly.ranges.len(), "{layer:?} must cull via its own chunk bounds");
    }

    let faults = gpu_cache.resolve_line_overlay(world, StudioLayerId::FaultLines).expect("fault-lines resolves");
    for r in &faults.ranges {
        assert!(r.rtc_bounds.iter().all(|v| v.is_finite()));
        assert!(r.rtc_bounds[0] <= r.rtc_bounds[2] && r.rtc_bounds[1] <= r.rtc_bounds[3]);
    }
    let vis_faults = faults.visible_ranges(&empty_eager_chunks, x0, y0, x1, y1);
    assert_eq!(vis_faults.len(), faults.ranges.len(), "fault-lines must cull via its own chunk bounds");
}

#[test]
fn river_segments_pack_per_vertex_interpolated_taper_and_mouth_blend() {
    let (_, _, gpu_cache, _) = shared_world();
    let unpack_width = |packed: f32, end1: bool| -> f32 {
        let p = (packed + 0.5) as u32;
        let q = if end1 { (p >> 12) & 4095 } else { p & 4095 };
        2.0_f32.powf((q as f32) * (16.0 / 4095.0))
    };
    let unpack_unit = |packed: f32, end1: bool| -> f32 {
        let p = (packed + 0.5) as u32;
        let q = if end1 { (p >> 12) & 4095 } else { p & 4095 };
        (q as f32) / 4095.0
    };

    for (name, layer) in [("rivers", &gpu_cache.scene.rivers), ("overview.rivers", &gpu_cache.scene.overview.rivers)] {
        assert!(!layer.segments.is_empty(), "{name} non-empty");
        let mut saw_taper = false;
        let mut saw_blend_ramp = false;
        for seg in layer.segments.as_chunks::<CLIPPED_SEGMENT_FLOATS>().0 {
            let flags = seg[14].round() as u32;
            assert_ne!(flags & 4, 0, "{name} must set SEG_FLAG_INTERP_SCALARS");
            let (w0, w1) = (unpack_width(seg[8], false), unpack_width(seg[8], true));
            let (b0, b1) = (unpack_unit(seg[9], false), unpack_unit(seg[9], true));
            assert!(w0 >= 1.0 && w1 >= 1.0 && (0.0..=1.0).contains(&b0) && (0.0..=1.0).contains(&b1));
            if (w1 - w0).abs() > 0.1 {
                saw_taper = true;
            }
            if (b1 - b0).abs() > 0.01 {
                saw_blend_ramp = true;
            }
        }
        assert!(saw_taper, "{name} should preserve distinct per-vertex river width taper");
        assert!(saw_blend_ramp, "{name} should preserve distinct per-vertex mouthBlend gradient");
    }
}

#[test]
fn concurrent_rayon_spawn_all_atoll_cities_782171_never_stalls() {
    use std::sync::mpsc::channel;
    use std::time::{Duration, Instant};

    let params = GenerateWorldParams {
        world_seed: 782171,
        target_cell_count: Some(32_000),
        template: Some(LandmassTemplate::Atoll),
        ..Default::default()
    };
    let state = generate_world(&params, &mut |_, _| {});
    let jsb = LoadedWorld::from_state(state).to_jsb().expect("to_jsb");
    let pool = rayon::ThreadPoolBuilder::new().num_threads(8).build().expect("pool");
    let atlas = Arc::new(GlyphMetricsTable::ascii_default());

    for round in 0..8 {
        let world = Arc::new(LoadedWorld::from_jsb(&jsb).expect("from_jsb"));
        let slice_cache = Arc::new(SliceTileCache::build(&world));
        let world_gpu = Arc::new(WorldGpuCache::build_from_cached(&world, &slice_cache, &atlas));
        let n = slice_cache.settlements.len();
        let (tx, rx) = channel();
        let t0 = Instant::now();
        for idx in 0..n {
            let (w, sc, at, wg, tx) = (
                Arc::clone(&world),
                Arc::clone(&slice_cache),
                Arc::clone(&atlas),
                Arc::clone(&world_gpu),
                tx.clone(),
            );
            pool.spawn(move || {
                let res = wg.resolve_city_scene(&w, &sc, &at, idx);
                let _ = tx.send((idx, res.is_some()));
            });
        }
        drop(tx);
        let mut done = 0usize;
        while done < n {
            match rx.recv_timeout(Duration::from_secs(10)) {
                Ok((_, ok)) => {
                    assert!(ok, "round {round}: city scene compilation must succeed");
                    done += 1;
                }
                Err(_) => panic!("round {round}: stalled with {done}/{n} cities done after {:?}", t0.elapsed()),
            }
        }
        assert_eq!(done, n);
    }
}
