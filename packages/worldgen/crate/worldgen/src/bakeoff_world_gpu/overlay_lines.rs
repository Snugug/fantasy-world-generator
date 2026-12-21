//! Lazy on-demand world line overlays (`fault-lines`, `airships`, `teleportation`, `cells`)
//! partitioned into the shared 16×16 RTC `WorldChunkGrid`.

use super::world_scene::{ChunkedLineLayer, WorldChunkGrid, WORLD_CHUNK_COUNT};
use super::world_scene_lines::{finalize_buckets, pack_polyline_uniform};
use crate::bakeoff_tiles::line_extrude::DEFAULT_MAX_MITER;
use crate::core::geo::lon_lat_to_mercator_normalized;
use crate::core::tectonics::TectonicBoundaryKind;
use crate::core::{RouteMedium, WorldState};
use rustc_hash::FxHashSet;

fn pack_flat_coords(
    grid: &mut WorldChunkGrid,
    buckets: &mut [Vec<f32>],
    coords: &[f32],
    attrs: [f32; 4],
    nx: &mut Vec<f64>,
    ny: &mut Vec<f64>,
) {
    let n = coords.len() >> 1;
    if n < 2 {
        return;
    }
    nx.clear();
    ny.clear();
    for k in 0..n {
        let [mx, my] = lon_lat_to_mercator_normalized(f64::from(coords[k * 2]), f64::from(coords[k * 2 + 1]));
        nx.push(mx);
        ny.push(my);
    }
    pack_polyline_uniform(grid, buckets, nx, ny, attrs, DEFAULT_MAX_MITER as f32);
}

pub(super) fn build_fault_lines_overlay(state: &WorldState, world_bounds: [f64; 4]) -> ChunkedLineLayer {
    if state.tectonic_boundaries.is_empty() {
        return ChunkedLineLayer::default();
    }
    let mut grid = WorldChunkGrid::new(world_bounds);
    let mut buckets = vec![Vec::new(); WORLD_CHUNK_COUNT];
    let (mut nx, mut ny) = (Vec::new(), Vec::new());
    for b in &state.tectonic_boundaries {
        if b.intensity < 0.25 {
            continue;
        }
        let cat = match b.kind {
            TectonicBoundaryKind::ConvergentSubduction => 1.0,
            TectonicBoundaryKind::ConvergentCollision => 2.0,
            TectonicBoundaryKind::Transform => 3.0,
            TectonicBoundaryKind::DivergentRidge | TectonicBoundaryKind::DivergentRift => 4.0,
        };
        pack_flat_coords(&mut grid, &mut buckets, &b.coordinates[..], [b.id as f32, cat, b.intensity as f32, 0.0], &mut nx, &mut ny);
    }
    finalize_buckets(buckets)
}

pub(super) fn build_airships_overlay(state: &WorldState, world_bounds: [f64; 4]) -> ChunkedLineLayer {
    let mut grid = WorldChunkGrid::new(world_bounds);
    let mut buckets = vec![Vec::new(); WORLD_CHUNK_COUNT];
    let (mut nx, mut ny) = (Vec::new(), Vec::new());
    for r in &state.routes {
        if r.medium != RouteMedium::Airship {
            continue;
        }
        let sa = (r.traffic.trade + r.traffic.administrative) as f32;
        pack_flat_coords(&mut grid, &mut buckets, &r.coordinates[..], [r.id as f32, 6.0, sa, 0.0], &mut nx, &mut ny);
    }
    finalize_buckets(buckets)
}

pub(super) fn build_teleportation_overlay(state: &WorldState, world_bounds: [f64; 4]) -> ChunkedLineLayer {
    let mut grid = WorldChunkGrid::new(world_bounds);
    let mut buckets = vec![Vec::new(); WORLD_CHUNK_COUNT];
    let (mut nx, mut ny) = (Vec::new(), Vec::new());
    let mut hub_ids = FxHashSet::default();
    for r in &state.routes {
        if r.medium != RouteMedium::Teleportation {
            continue;
        }
        if r.from_settlement_id >= 0 {
            hub_ids.insert(r.from_settlement_id as u32);
        }
        if r.to_settlement_id >= 0 {
            hub_ids.insert(r.to_settlement_id as u32);
        }
        let sa = (r.traffic.trade + r.traffic.administrative) as f32;
        pack_flat_coords(&mut grid, &mut buckets, &r.coordinates[..], [r.id as f32, 7.0, sa, 0.0], &mut nx, &mut ny);
    }
    if !hub_ids.is_empty() {
        let radius_lat = 0.012 * (state.meta.bounds.max_lat - state.meta.bounds.min_lat);
        let segs = 27usize;
        let miter = DEFAULT_MAX_MITER as f32;
        for s in &state.settlements {
            if !hub_ids.contains(&s.id) {
                continue;
            }
            let [cx, cy] = lon_lat_to_mercator_normalized(s.lon, s.lat);
            let r_merc = (lon_lat_to_mercator_normalized(s.lon, s.lat - radius_lat)[1]
                - lon_lat_to_mercator_normalized(s.lon, s.lat + radius_lat)[1])
                * 0.5;
            nx.clear();
            ny.clear();
            for k in 0..=segs {
                let theta = ((k % segs) as f64 / segs as f64) * std::f64::consts::TAU;
                nx.push(cx + r_merc * theta.cos());
                ny.push(cy - r_merc * theta.sin());
            }
            pack_polyline_uniform(&mut grid, &mut buckets, &nx, &ny, [(200_000 + s.id) as f32, 8.0, 1.0, 1.0], miter);
        }
    }
    finalize_buckets(buckets)
}

pub(super) fn build_cells_overlay(state: &WorldState, world_bounds: [f64; 4]) -> ChunkedLineLayer {
    let (mesh, cells) = (&state.mesh, &state.cells);
    let mut grid = WorldChunkGrid::new(world_bounds);
    let mut buckets = vec![Vec::new(); WORLD_CHUNK_COUNT];
    let (mut nx, mut ny) = (Vec::new(), Vec::new());
    let miter = DEFAULT_MAX_MITER as f32;
    for c in 0..mesh.cell_count as usize {
        if cells.elevation_meters[c] < 0.0 {
            continue;
        }
        let (s, e) = (mesh.cell_vertex_offsets[c] as usize, mesh.cell_vertex_offsets[c + 1] as usize);
        if e - s < 3 {
            continue;
        }
        nx.clear();
        ny.clear();
        for k in s..e {
            let v = mesh.cell_vertex_ids[k] as usize;
            let [mx, my] = lon_lat_to_mercator_normalized(f64::from(mesh.vertex_lon[v]), f64::from(mesh.vertex_lat[v]));
            nx.push(mx);
            ny.push(my);
        }
        nx.push(nx[0]);
        ny.push(ny[0]);
        pack_polyline_uniform(&mut grid, &mut buckets, &nx, &ny, [(c + 1) as f32, 0.0, 1.0, 0.0], miter);
    }
    finalize_buckets(buckets)
}
