//! Idiomatic Rust representative tile compiler and GPU compute input table exporter for the
//! Issue #55 rendering bake-off.
//!
//! Reads directly from `LoadedWorld` / `WorldState` / `RealizedSettlementGeometry` into flat typed
//! vertex/index buffers (`RawMesh`) with zero GeoJSON intermediates, CSR spatial indexing,
//! lock-free lazy city synthesis, and cooperative cancellation.

pub mod cache;
mod cache_relabel;
pub(crate) mod city_codes;
pub mod city_layers;
pub(crate) mod city_macro_ctx;
mod city_poly_acc;
pub(crate) mod city_rail_overrides;
pub(crate) mod city_rail_services;
mod city_structures;
pub mod gpu_tables;
pub mod line_extrude;
pub mod local_poly_geom;
pub mod macro_adjust;
pub mod macro_clip;
pub mod macro_lines;
pub mod macro_prep;
pub mod macro_prep_rails;
pub mod rail_approach;
pub mod rail_passing_loops;
pub mod rail_river_guard;
pub mod rail_river_guard_index;
pub mod rail_river_guard_water;
pub mod rayon_once;
pub(crate) mod spatial_grid;
pub mod station_throat;
pub mod station_trackwork;
pub mod station_trackwork_emit;
mod static_extract;
mod symbol_layout;
pub mod symbols;
pub mod types;
pub mod warped_rail_bridges;

pub use cache::{IndexedSettlement, LabelAnchor, SliceSpatialGrids, SliceTileCache};
pub use gpu_tables::{
    compile_clipped_segments, export_terrain_gpu_tables, ClippedSegmentsBundle, TerrainGpuTables,
};
pub use types::{
    CompiledSliceTile, GlyphEntry, GlyphMetricsTable, GlyphRun, LayerKind, RawMesh, SliceLayerId, CLIPPED_SEGMENT_FLOATS,
    LINE_LAYER_COUNT, RANK_MARKER_CHARS, SLICE_LAYER_COUNT,
};

use city_layers::{compile_city_layers, CityTilePolysAndLabels};
use gpu_tables::populate_base_polygons;
use line_extrude::{line_mesh_into_raw, LineSink};
use macro_lines::{compile_macro_line_layer_indexed, ActiveCityFootprint};
use crate::tile_clip::TileFrame;
use static_extract::{extract_river_lines_indexed, extract_static_lines_indexed, StaticLineSinks};
use symbols::compile_symbol_layers;

use crate::loaded_world::LoadedWorld;
use crate::terrain_tile::render::build_terrain_field_tile_flat_cancellable;
use crate::tile_lines::LineMesh;
use std::sync::atomic::{AtomicBool, Ordering};

#[inline]
fn cancelled(cancel: &AtomicBool) -> bool {
    cancel.load(Ordering::Relaxed)
}

fn compile_line_and_city_groups(
    world: &LoadedWorld,
    cache: &SliceTileCache,
    active_cities: &[ActiveCityFootprint],
    z: u32,
    x: u32,
    y: u32,
    line_meshes: &mut [LineMesh; LINE_LAYER_COUNT],
) -> CityTilePolysAndLabels {
    let sc = world.static_vector_tile_cache().expect("static_vector_tile_cache initialized");
    let rl = world.pre_river_lines().expect("pre_river_lines initialized");
    let [m_rivers, m_borders, m_coasts, m_frame, m_routes, m_rails, m_streets, m_rtracks, m_walls] = line_meshes;
    extract_river_lines_indexed(rl, &cache.grids.pre_river_lines, z, x, y, &mut LineSink::Cpu(m_rivers));
    extract_static_lines_indexed(
        sc,
        &cache.grids,
        z,
        x,
        y,
        StaticLineSinks {
            coast: &mut LineSink::Cpu(m_coasts),
            border: &mut LineSink::Cpu(m_borders),
            frame: &mut LineSink::Cpu(m_frame),
        },
    );
    let frame = TileFrame::new(z, x, y);
    compile_macro_line_layer_indexed(
        &cache.routes, &cache.grids.routes, active_cities, false, frame, &mut LineSink::Cpu(m_routes),
    );
    compile_macro_line_layer_indexed(
        &cache.rails, &cache.grids.rails, active_cities, true, frame, &mut LineSink::Cpu(m_rails),
    );
    compile_city_layers(
        active_cities,
        z,
        &mut LineSink::Cpu(m_streets),
        &mut LineSink::Cpu(m_rtracks),
        &mut LineSink::Cpu(m_walls),
    )
}

fn compile_all_vector_layers_cancellable(
    world: &LoadedWorld,
    cache: &SliceTileCache,
    atlas: &GlyphMetricsTable,
    z: u32,
    x: u32,
    y: u32,
    cancel: &AtomicBool,
) -> Option<[RawMesh; SLICE_LAYER_COUNT]> {
    if cancelled(cancel) {
        return None;
    }
    let mut meshes: [RawMesh; SLICE_LAYER_COUNT] = std::array::from_fn(|_| RawMesh::default());
    let active_cities = populate_base_polygons(world, cache, z, x, y, &mut meshes);
    if cancelled(cancel) {
        return None;
    }

    let mut line_meshes: [LineMesh; LINE_LAYER_COUNT] = std::array::from_fn(|_| LineMesh::default());
    let city_out = compile_line_and_city_groups(world, cache, &active_cities, z, x, y, &mut line_meshes);
    if cancelled(cancel) {
        return None;
    }

    meshes[SliceLayerId::CityGround.index()] = city_out.ground;
    meshes[SliceLayerId::CityRailGround.index()] = city_out.rail_ground;
    meshes[SliceLayerId::CityWater.index()] = city_out.water;
    meshes[SliceLayerId::CityBuildings.index()] = city_out.buildings;
    for (layer, lm) in SliceLayerId::LINE_LAYERS.into_iter().zip(line_meshes) {
        meshes[layer.index()] = line_mesh_into_raw(lm);
    }

    let (country, city, micro) = compile_symbol_layers(cache, atlas, &city_out.micro_labels, z, x, y);
    if cancelled(cancel) {
        return None;
    }
    meshes[SliceLayerId::CountryLabels.index()] = country;
    meshes[SliceLayerId::CityLabels.index()] = city;
    meshes[SliceLayerId::CityMicroLabels.index()] = micro;
    Some(meshes)
}

/// Cooperatively cancellable representative slice tile compiler. Checks `cancel` between terrain
/// row bands and major vector layer groups, returning `None` immediately when cancelled.
pub fn compile_slice_tile_cancellable(
    world: &LoadedWorld,
    cache: &SliceTileCache,
    atlas: &GlyphMetricsTable,
    z: u32,
    x: u32,
    y: u32,
    cancel: &AtomicBool,
) -> Option<CompiledSliceTile> {
    if cancelled(cancel) {
        return None;
    }
    let terrain_cache = world
        .terrain_tile_cache()
        .expect("SliceTileCache::build must be called before compile_slice_tile");
    let terrain_rgba32f =
        build_terrain_field_tile_flat_cancellable(&world.state, terrain_cache, z, x, y, Some(cancel))?;
    let meshes = compile_all_vector_layers_cancellable(world, cache, atlas, z, x, y, cancel)?;
    Some(CompiledSliceTile { z, x, y, terrain_rgba32f, meshes })
}

/// Compiles the full representative bake-off tile (`260×260` RGBA32F terrain + all 22 vector and
/// symbol layers) for slippy-map tile `(z, x, y)`, running terrain rasterization and vector
/// compilation concurrently via Rayon.
pub fn compile_slice_tile(
    world: &LoadedWorld,
    cache: &SliceTileCache,
    atlas: &GlyphMetricsTable,
    z: u32,
    x: u32,
    y: u32,
) -> CompiledSliceTile {
    let never = AtomicBool::new(false);
    compile_slice_tile_cancellable(world, cache, atlas, z, x, y, &never)
        .expect("uncancelled compile_slice_tile always produces a tile")
}
