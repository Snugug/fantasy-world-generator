//! Integration tests for `fmg_worldgen::bakeoff_tiles`:
//! representative 22-layer tile compilation, overview + dense rail capital tiles,
//! vertex/index buffer invariants, thread-safe determinism, and Candidate A GPU tables.

use fmg_worldgen::bakeoff_tiles::{
    compile_clipped_segments, compile_slice_tile, compile_slice_tile_cancellable, export_terrain_gpu_tables,
    CompiledSliceTile, GlyphMetricsTable, LayerKind, RawMesh, SliceLayerId, SliceTileCache,
    CLIPPED_SEGMENT_FLOATS, LINE_LAYER_COUNT, SLICE_LAYER_COUNT,
};
use fmg_worldgen::core::geo::lon_lat_to_mercator_normalized;
use fmg_worldgen::core::LandmassTemplate;
use fmg_worldgen::loaded_world::LoadedWorld;
use fmg_worldgen::pipeline::{generate_world, GenerateWorldParams};
use std::sync::atomic::AtomicBool;
use std::sync::OnceLock;

fn assert_send_sync<T: Send + Sync>() {}

fn shared_test_world() -> &'static (LoadedWorld, SliceTileCache) {
    static WORLD: OnceLock<(LoadedWorld, SliceTileCache)> = OnceLock::new();
    WORLD.get_or_init(|| {
        let params = GenerateWorldParams {
            world_seed: 2026,
            target_cell_count: Some(4_000),
            template: Some(LandmassTemplate::Continents),
            ..Default::default()
        };
        let state = generate_world(&params, &mut |_, _| {});
        let mut world = LoadedWorld::from_state(state);
        let cache = SliceTileCache::build(&mut world);
        (world, cache)
    })
}

fn assert_valid_mesh(layer: SliceLayerId, mesh: &RawMesh) {
    let stride = layer.floats_per_vertex();
    assert_eq!(
        mesh.vertices.len() % stride,
        0,
        "layer {:?} vertex float count {} not divisible by stride {stride}",
        layer,
        mesh.vertices.len()
    );
    assert_eq!(
        mesh.indices.len() % 3,
        0,
        "layer {:?} index count {} not divisible by 3",
        layer,
        mesh.indices.len()
    );
    let v_count = (mesh.vertices.len() / stride) as u32;
    for &idx in &mesh.indices {
        assert!(
            idx < v_count,
            "layer {:?} index {idx} out of bounds for vertex count {v_count}",
            layer
        );
    }
    for (i, &val) in mesh.vertices.iter().enumerate() {
        assert!(val.is_finite(), "layer {:?} vertex float[{i}] is non-finite: {val}", layer);
    }
}

fn assert_valid_tile(tile: &CompiledSliceTile) {
    assert_eq!(tile.terrain_rgba32f.len(), 260 * 260 * 4);
    for (i, &v) in tile.terrain_rgba32f.iter().enumerate() {
        assert!(v.is_finite(), "terrain_rgba32f[{i}] non-finite: {v}");
    }
    for layer in SliceLayerId::ALL {
        assert_valid_mesh(layer, tile.mesh(layer));
    }
}

#[test]
fn types_and_sync_invariants() {
    assert_send_sync::<LoadedWorld>();
    assert_send_sync::<SliceTileCache>();
    assert_send_sync::<GlyphMetricsTable>();
    assert_eq!(SLICE_LAYER_COUNT, 22);
    assert_eq!(SliceLayerId::ALL.len(), SLICE_LAYER_COUNT);
    assert_eq!(SliceLayerId::POLYGON_LAYERS.len(), 10);
    assert_eq!(SliceLayerId::LINE_LAYERS.len(), 9);
    assert_eq!(SliceLayerId::SYMBOL_LAYERS.len(), 3);
    assert_eq!(LINE_LAYER_COUNT, 9);
    assert_eq!(CLIPPED_SEGMENT_FLOATS, 16);

    for (idx, layer) in SliceLayerId::ALL.iter().enumerate() {
        assert_eq!(layer.index(), idx);
        let expected_stride = match layer.kind() {
            LayerKind::Polygon => 6,
            LayerKind::Line | LayerKind::Symbol => 10,
        };
        assert_eq!(layer.floats_per_vertex(), expected_stride);
        assert!(!layer.as_str().is_empty());
    }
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

#[test]
fn overview_tile_compiles_with_valid_buffers() {
    let (world, cache) = shared_test_world();
    let atlas = GlyphMetricsTable::ascii_default();
    let b = &world.state.meta.bounds;
    let [nx, ny] = lon_lat_to_mercator_normalized((b.min_lon + b.max_lon) * 0.5, (b.min_lat + b.max_lat) * 0.5);
    let z = 5u32;
    let scale = (1u64 << z) as f64;
    let x = ((nx * scale).floor() as u32).min((1 << z) - 1);
    let y = ((ny * scale).floor() as u32).min((1 << z) - 1);

    let tile = compile_slice_tile(world, cache, &atlas, z, x, y);
    assert_eq!((tile.z, tile.x, tile.y), (z, x, y));
    assert_valid_tile(&tile);

    assert!(!tile.mesh(SliceLayerId::MapOcean).is_empty(), "MapOcean should be populated at z=5");
    assert!(!tile.mesh(SliceLayerId::Landmass).is_empty(), "Landmass should be populated at z=5");
    assert!(!tile.mesh(SliceLayerId::Polities).is_empty(), "Polities should be populated at z=5");
    assert!(
        !tile.mesh(SliceLayerId::Routes).is_empty()
            || !tile.mesh(SliceLayerId::Borders).is_empty()
            || !tile.mesh(SliceLayerId::Rivers).is_empty(),
        "overview tile should have vector line features"
    );
    // City layers must stay empty below z=7
    assert!(tile.mesh(SliceLayerId::CityGround).is_empty());
    assert!(tile.mesh(SliceLayerId::CityBuildings).is_empty());
    assert!(tile.mesh(SliceLayerId::CityStreets).is_empty());
}

#[test]
fn dense_capital_tile_compiles_city_and_transit_layers() {
    let (world, cache) = shared_test_world();
    let atlas = GlyphMetricsTable::ascii_default();
    let (lon, lat) = cache.capital_coord();
    let b = &world.state.meta.bounds;
    assert!(lon >= b.min_lon && lon <= b.max_lon);
    assert!(lat >= b.min_lat && lat <= b.max_lat);

    let z = 14u32;
    let (x, y) = cache.capital_tile_coord(z);
    let tile = compile_slice_tile(world, cache, &atlas, z, x, y);
    assert_valid_tile(&tile);

    assert!(!tile.mesh(SliceLayerId::CityGround).is_empty(), "capital z=14 tile should have CityGround");
    assert!(!tile.mesh(SliceLayerId::CityBuildings).is_empty(), "capital z=14 tile should have CityBuildings");
    assert!(!tile.mesh(SliceLayerId::CityStreets).is_empty(), "capital z=14 tile should have CityStreets");
}

#[test]
fn tile_compilation_is_deterministic_across_rayon_threads() {
    let (world, cache) = shared_test_world();
    let atlas = GlyphMetricsTable::ascii_default();
    let z = 14u32;
    let (x, y) = cache.capital_tile_coord(z);

    let (t1, t2) = rayon::join(
        || compile_slice_tile(world, cache, &atlas, z, x, y),
        || compile_slice_tile(world, cache, &atlas, z, x, y),
    );
    assert_eq!(t1.terrain_rgba32f, t2.terrain_rgba32f);
    for layer in SliceLayerId::ALL {
        assert_eq!(t1.mesh(layer), t2.mesh(layer), "non-deterministic mesh for layer {:?}", layer);
    }
}

#[test]
fn terrain_gpu_tables_and_clipped_segments_are_valid() {
    let (world, cache) = shared_test_world();
    let atlas = GlyphMetricsTable::ascii_default();
    let tables = export_terrain_gpu_tables(world);

    assert!(tables.real_cell_count > 0);
    assert!(tables.cell_count >= tables.real_cell_count);
    assert!(tables.decay_scale > 0.0 && tables.avg_spacing > 0.0);
    assert_eq!(tables.cell_data.len(), tables.cell_count as usize * 8);
    assert!(tables.cell_data.iter().all(|v| v.is_finite()));

    assert_eq!(tables.tri_indices.len() % 3, 0);
    let tri_count = (tables.tri_indices.len() / 3) as u32;
    assert!(tri_count > 0);
    assert!(tables.tri_indices.iter().all(|&i| i < tables.cell_count));

    assert_eq!(tables.grid_offsets.len(), 64 * 64 + 1);
    assert_eq!(*tables.grid_offsets.last().unwrap() as usize, tables.grid_tris.len());
    for win in tables.grid_offsets.windows(2) {
        assert!(win[0] <= win[1], "grid_offsets must be monotonic");
    }
    assert!(tables.grid_tris.iter().all(|&ti| ti < tri_count));
    assert_eq!(tables.volcano_specs.len() % 16, 0);
    assert_eq!(tables.escarpments.len() % 16, 0);

    // Check ClippedSegmentsBundle against compile_slice_tile at capital z=14
    let z = 14u32;
    let (x, y) = cache.capital_tile_coord(z);
    let full = compile_slice_tile(world, cache, &atlas, z, x, y);
    let segs = compile_clipped_segments(world, cache, &atlas, z, x, y);

    for layer in SliceLayerId::POLYGON_LAYERS {
        assert_eq!(&segs.cpu_meshes[layer.index()], full.mesh(layer));
    }
    for layer in SliceLayerId::SYMBOL_LAYERS {
        assert_eq!(&segs.cpu_meshes[layer.index()], full.mesh(layer));
    }
    for (slot, layer) in SliceLayerId::LINE_LAYERS.iter().enumerate() {
        assert!(segs.cpu_meshes[layer.index()].is_empty());
        let data = segs.line_segments_for(*layer);
        assert_eq!(data.len(), segs.line_segments[slot].len());
        assert_eq!(data.len() % CLIPPED_SEGMENT_FLOATS, 0);
        assert!(data.iter().all(|v| v.is_finite()));
        if !full.mesh(*layer).is_empty() {
            assert!(!data.is_empty(), "expected clipped segments for non-empty line layer {:?}", layer);
        }
    }
}

#[test]
fn cancellation_lazy_capital_and_extra_chars_invariants() {
    // Fresh world to verify NO capital pre-synthesis happens during SliceTileCache::build
    let params = GenerateWorldParams {
        world_seed: 2027,
        target_cell_count: Some(2_000),
        template: Some(LandmassTemplate::Continents),
        ..Default::default()
    };
    let state = generate_world(&params, &mut |_, _| {});
    let mut world = LoadedWorld::from_state(state);
    let cache = SliceTileCache::build(&mut world);

    for (i, s) in world.state.settlements.iter().enumerate() {
        if s.realized_geometry.is_none() {
            assert!(
                !cache.is_settlement_cached(i),
                "settlement {i} must not be pre-synthesized in SliceTileCache::build"
            );
        }
    }

    assert_eq!(cache.world_extra_chars(), world.world_extra_chars());
    assert!(cache.world_extra_chars().chars().all(|c| !c.is_ascii()));

    let atlas = GlyphMetricsTable::ascii_default();
    let (x, y) = cache.capital_tile_coord(14);

    // Pre-cancelled token returns None immediately
    let cancelled = AtomicBool::new(true);
    assert!(compile_slice_tile_cancellable(&world, &cache, &atlas, 14, x, y, &cancelled).is_none());

    // Uncancelled token compiles normally and triggers lazy capital synthesis
    let active = AtomicBool::new(false);
    let tile = compile_slice_tile_cancellable(&world, &cache, &atlas, 14, x, y, &active)
        .expect("uncancelled compile must succeed");
    assert_valid_tile(&tile);
    let repeat = compile_slice_tile(&world, &cache, &atlas, 14, x, y);
    assert_eq!(tile.terrain_rgba32f, repeat.terrain_rgba32f);
    for layer in SliceLayerId::ALL {
        assert_eq!(tile.mesh(layer), repeat.mesh(layer));
    }
}
