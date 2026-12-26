//! Immutable world-level GPU terrain tables (`TerrainGpuTables`) and per-tile Candidate A CPU
//! prep + compact 16-float `ClippedSegmentsBundle` for WebGPU compute terrain & line extrusion.

use super::cache::SliceTileCache;
use super::city_layers::compile_city_layers;
use super::line_extrude::LineSink;
use super::macro_lines::{compile_macro_line_layer_indexed, resolve_active_cities, ActiveCityFootprint};
use super::static_extract::{
    extract_river_lines_indexed, extract_river_polygons_indexed, extract_static_lines_indexed, extract_static_polygons,
    StaticLineSinks,
};
use crate::tile_clip::TileFrame;
use super::symbols::compile_symbol_layers;
use super::types::{GlyphMetricsTable, RawMesh, SliceLayerId, LINE_LAYER_COUNT, SLICE_LAYER_COUNT};
use crate::core::VolcanoKind;
use crate::loaded_world::LoadedWorld;
use crate::terrain_tile::TerrainTileCache;

const GPU_GRID_DIM: usize = 64;

/// World-level read-only terrain tables packed into flat `f32`/`u32` buffers for Candidate A's
/// WebGPU `terrain_compute.wgsl` storage buffers.
#[derive(Clone, Debug)]
pub struct TerrainGpuTables {
    /// `[min_lon, min_lat, max_lon, max_lat]`.
    pub bounds: [f32; 4],
    pub cell_count: u32,
    pub real_cell_count: u32,
    pub decay_scale: f32,
    pub avg_spacing: f32,
    /// 8 floats per cell/ghost: `[lon, lat, elev, precip, temp, is_land, grad_x, grad_y]`.
    /// Real cells (`< real_cell_count`) store `base_elev` (pre-volcano) so WGSL adds `volcano_specs`.
    pub cell_data: Vec<f32>,
    /// Flat Delaunay triangle vertex indices (`3 * tri_count`).
    pub tri_indices: Vec<u32>,
    /// 64×64 triangle lookup CSR offsets (`len == 64 * 64 + 1`).
    pub grid_offsets: Vec<u32>,
    /// Triangle indices indexed by `grid_offsets`.
    pub grid_tris: Vec<u32>,
    /// Packed 16-float volcano relief records (4× `vec4<f32>` per volcano).
    pub volcano_specs: Vec<f32>,
    /// Packed 16-float active waterfall escarpment records (4× `vec4<f32>` per escarpment).
    pub escarpments: Vec<f32>,
}

/// Candidate A per-tile CPU prep output: triangulated polygon/symbol meshes + compact 16-float
/// clipped line segments for GPU compute extrusion.
#[derive(Clone, Debug)]
pub struct ClippedSegmentsBundle {
    pub z: u32,
    pub x: u32,
    pub y: u32,
    /// Non-line layers (polygons + symbols); all 9 line slots are empty.
    pub cpu_meshes: [RawMesh; SLICE_LAYER_COUNT],
    /// 16-float packed `ClippedSegment` records for each of the 9 line layers (`LINE_LAYER_COUNT`).
    pub line_segments: [Vec<f32>; LINE_LAYER_COUNT],
}

impl ClippedSegmentsBundle {
    /// Returns the packed 16-float clipped segment buffer for a line layer (empty for non-line layers).
    pub fn line_segments_for(&self, id: SliceLayerId) -> &[f32] {
        id.line_slot().map_or(&[], |slot| &self.line_segments[slot])
    }
}

fn pack_cell_data(tc: &TerrainTileCache) -> Vec<f32> {
    let total = tc.pts.len() / 2;
    let real_n = tc.real_cell_count;
    let mut out = Vec::with_capacity(total * 8);
    for i in 0..total {
        let elev = if i < real_n { tc.base_elev[i] } else { tc.elev[i] };
        let is_land = if tc.elev[i] >= 0.0 { 1.0_f32 } else { 0.0_f32 };
        out.extend_from_slice(&[
            tc.pts[i * 2] as f32,
            tc.pts[i * 2 + 1] as f32,
            elev,
            tc.precip[i],
            tc.temp[i],
            is_land,
            tc.grad_lon[i],
            tc.grad_lat[i],
        ]);
    }
    out
}

fn tri_grid_bins(tc: &TerrainTileCache, tri: &[u32; 3], bounds: [f64; 4], inv: [f64; 2]) -> (usize, usize, usize, usize) {
    let clamp_bin = |v: f64| (v.floor() as isize).clamp(0, (GPU_GRID_DIM - 1) as isize) as usize;
    let (a, b, c) = (tri[0] as usize, tri[1] as usize, tri[2] as usize);
    let (ax, ay) = (tc.pts[a * 2], tc.pts[a * 2 + 1]);
    let (bx, by) = (tc.pts[b * 2], tc.pts[b * 2 + 1]);
    let (cx, cy) = (tc.pts[c * 2], tc.pts[c * 2 + 1]);
    (
        clamp_bin((ax.min(bx).min(cx) - bounds[0]) * inv[0]),
        clamp_bin((ax.max(bx).max(cx) - bounds[0]) * inv[0]),
        clamp_bin((ay.min(by).min(cy) - bounds[1]) * inv[1]),
        clamp_bin((ay.max(by).max(cy) - bounds[1]) * inv[1]),
    )
}

fn build_triangle_lookup_grid(tc: &TerrainTileCache, bounds: [f64; 4]) -> (Vec<u32>, Vec<u32>) {
    let inv = [
        GPU_GRID_DIM as f64 / (bounds[2] - bounds[0]).max(1e-6),
        GPU_GRID_DIM as f64 / (bounds[3] - bounds[1]).max(1e-6),
    ];
    let num_bins = GPU_GRID_DIM * GPU_GRID_DIM;
    let mut counts = vec![0u32; num_bins];
    let tris = tc.delaunay.triangles.as_chunks::<3>().0;
    for tri in tris {
        let (x0, x1, y0, y1) = tri_grid_bins(tc, tri, bounds, inv);
        for gy in y0..=y1 {
            for gx in x0..=x1 {
                counts[gy * GPU_GRID_DIM + gx] += 1;
            }
        }
    }
    let mut offsets = vec![0u32; num_bins + 1];
    for i in 0..num_bins {
        offsets[i + 1] = offsets[i] + counts[i];
    }
    let mut grid_tris = vec![0u32; *offsets.last().unwrap() as usize];
    let mut cursor = offsets[..num_bins].to_vec();
    for (ti, tri) in tris.iter().enumerate() {
        let (x0, x1, y0, y1) = tri_grid_bins(tc, tri, bounds, inv);
        for gy in y0..=y1 {
            for gx in x0..=x1 {
                let slot = gy * GPU_GRID_DIM + gx;
                grid_tris[cursor[slot] as usize] = ti as u32;
                cursor[slot] += 1;
            }
        }
    }
    (offsets, grid_tris)
}

fn pack_volcano_specs(tc: &TerrainTileCache) -> Vec<f32> {
    let specs = &tc.volcano_relief.specs;
    let mut out = Vec::with_capacity(specs.len() * 16);
    for s in specs {
        let kind_f = match s.kind {
            VolcanoKind::Stratovolcano => 0.0_f32,
            VolcanoKind::Caldera => 1.0_f32,
            VolcanoKind::Shield => 2.0_f32,
            VolcanoKind::RiftFissure => 3.0_f32,
        };
        out.extend_from_slice(&[
            s.cx as f32,
            s.cy as f32,
            s.outer_radius as f32,
            kind_f,
            s.base_radius as f32,
            s.inner_radius as f32,
            s.rim_height_meters as f32,
            s.depression_depth_meters as f32,
            s.aspect as f32,
            s.cos_rot as f32,
            s.sin_rot as f32,
            s.wobble_phase2 as f32,
            s.wobble_phase3 as f32,
            s.barranco_count as f32,
            s.barranco_amp as f32,
            if s.dome_enabled { s.dome_height_meters as f32 } else { 0.0 },
        ]);
    }
    out
}

fn pack_escarpments(world: &LoadedWorld, tc: &TerrainTileCache) -> Vec<f32> {
    let recs = tc.escarpments(&world.state);
    let mut out = Vec::with_capacity(recs.len() * 16);
    for e in recs {
        if !e.active {
            continue;
        }
        out.extend_from_slice(&[
            e.lon as f32,
            e.lat as f32,
            e.m_per_deg_lon as f32,
            e.m_per_deg_lat as f32,
            e.fx as f32,
            e.fy as f32,
            e.px as f32,
            e.py as f32,
            e.cliff_half_len_m as f32,
            e.long_env_m as f32,
            e.span_m as f32,
            e.lat_half_w as f32,
            e.u_cliff as f32,
            e.lip_curve_m as f32,
            e.a_cliff as f32,
            e.h_lip as f32,
        ]);
    }
    out
}

/// Packs immutable world-level terrain tables from `TerrainTileCache` + `WorldState` for Candidate A.
pub fn export_terrain_gpu_tables(world: &LoadedWorld) -> TerrainGpuTables {
    let owned;
    let tc = match world.terrain_tile_cache() {
        Some(c) => c,
        None => {
            owned = TerrainTileCache::build(&world.state);
            &owned
        }
    };
    let b = &world.state.meta.bounds;
    let bounds_f64 = [b.min_lon, b.min_lat, b.max_lon, b.max_lat];
    let cell_data = pack_cell_data(tc);
    let (grid_offsets, grid_tris) = build_triangle_lookup_grid(tc, bounds_f64);
    let volcano_specs = pack_volcano_specs(tc);
    let escarpments = pack_escarpments(world, tc);
    TerrainGpuTables {
        bounds: [b.min_lon as f32, b.min_lat as f32, b.max_lon as f32, b.max_lat as f32],
        cell_count: (tc.pts.len() / 2) as u32,
        real_cell_count: tc.real_cell_count as u32,
        decay_scale: tc.decay_scale as f32,
        avg_spacing: tc.avg_spacing as f32,
        cell_data,
        tri_indices: tc.delaunay.triangles.clone(),
        grid_offsets,
        grid_tris,
        volcano_specs,
        escarpments,
    }
}

pub(super) fn populate_base_polygons(
    world: &LoadedWorld,
    cache: &SliceTileCache,
    z: u32,
    x: u32,
    y: u32,
    meshes: &mut [RawMesh; SLICE_LAYER_COUNT],
) -> Vec<ActiveCityFootprint> {
    let static_cache = world
        .static_vector_tile_cache()
        .expect("SliceTileCache::build must be called before compiling tiles");
    let pre_tri_rivers = world.pre_tri_rivers().expect("pre_tri_rivers initialized");
    let static_polys = extract_static_polygons(static_cache, z, x, y);
    let river_polys = extract_river_polygons_indexed(pre_tri_rivers, &cache.grids.pre_tri_rivers, z, x, y);
    let active_cities = resolve_active_cities(world, cache, z, x, y);
    let (map_ocean, landmass, lakes, polities) = static_polys;
    let (river_water, river_bars) = river_polys;
    meshes[SliceLayerId::MapOcean.index()] = map_ocean;
    meshes[SliceLayerId::Landmass.index()] = landmass;
    meshes[SliceLayerId::Polities.index()] = polities;
    meshes[SliceLayerId::Lakes.index()] = lakes;
    meshes[SliceLayerId::RiverWater.index()] = river_water;
    meshes[SliceLayerId::RiverBars.index()] = river_bars;
    active_cities
}

/// Compiles Candidate A's CPU-side polygons, symbols, and compact 16-float clipped line segments
/// for tile `(z, x, y)` using the exact same clipping/symbol logic as `compile_slice_tile`.
pub fn compile_clipped_segments(
    world: &LoadedWorld,
    cache: &SliceTileCache,
    atlas: &GlyphMetricsTable,
    z: u32,
    x: u32,
    y: u32,
) -> ClippedSegmentsBundle {
    let static_cache = world.static_vector_tile_cache().expect("static_vector_tile_cache initialized");
    let pre_river_lines = world.pre_river_lines().expect("pre_river_lines initialized");
    let mut cpu_meshes: [RawMesh; SLICE_LAYER_COUNT] = std::array::from_fn(|_| RawMesh::default());
    let mut segs: [Vec<f32>; LINE_LAYER_COUNT] = std::array::from_fn(|_| Vec::new());

    let active_cities = populate_base_polygons(world, cache, z, x, y, &mut cpu_meshes);
    let [s_rivers, s_borders, s_coasts, s_frame, s_routes, s_rails, s_streets, s_rtracks, s_walls] = &mut segs;
    extract_river_lines_indexed(pre_river_lines, &cache.grids.pre_river_lines, z, x, y, &mut LineSink::GpuSegments(s_rivers));
    extract_static_lines_indexed(
        static_cache,
        &cache.grids,
        z,
        x,
        y,
        StaticLineSinks {
            coast: &mut LineSink::GpuSegments(s_coasts),
            border: &mut LineSink::GpuSegments(s_borders),
            frame: &mut LineSink::GpuSegments(s_frame),
        },
    );
    let frame = TileFrame::new(z, x, y);
    compile_macro_line_layer_indexed(
        &cache.routes,
        &cache.grids.routes,
        &active_cities,
        false,
        frame,
        &mut LineSink::GpuSegments(s_routes),
    );
    compile_macro_line_layer_indexed(
        &cache.rails,
        &cache.grids.rails,
        &active_cities,
        true,
        frame,
        &mut LineSink::GpuSegments(s_rails),
    );

    let city_out = compile_city_layers(
        &active_cities,
        z,
        &mut LineSink::GpuSegments(s_streets),
        &mut LineSink::GpuSegments(s_rtracks),
        &mut LineSink::GpuSegments(s_walls),
    );
    cpu_meshes[SliceLayerId::CityGround.index()] = city_out.ground;
    cpu_meshes[SliceLayerId::CityRailGround.index()] = city_out.rail_ground;
    cpu_meshes[SliceLayerId::CityWater.index()] = city_out.water;
    cpu_meshes[SliceLayerId::CityBuildings.index()] = city_out.buildings;

    let (country, city, micro) = compile_symbol_layers(cache, atlas, &city_out.micro_labels, z, x, y);
    cpu_meshes[SliceLayerId::CountryLabels.index()] = country;
    cpu_meshes[SliceLayerId::CityLabels.index()] = city;
    cpu_meshes[SliceLayerId::CityMicroLabels.index()] = micro;

    ClippedSegmentsBundle { z, x, y, cpu_meshes, line_segments: segs }
}
