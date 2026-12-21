//! Lazy on-demand world line overlays (`fault-lines`, `airships`, `teleportation`, `cells`)
//! plus city-level `airships` & `teleportation` hub deflection and 68m physical arcane sigil ring.

use super::world_scene::{ChunkedLineLayer, WorldChunkGrid, WORLD_CHUNK_COUNT};
use super::world_scene_lines::{finalize_buckets, pack_polyline_uniform};
use crate::bakeoff_tiles::line_extrude::{
    append_run_as_clipped_segments, build_line_pts, clip_tile_polyline_with_phase, DEFAULT_MAX_MITER,
};
use crate::bakeoff_tiles::macro_adjust::{adjust_hub_runs, CityHubAdjustCtx};
use crate::core::geo::lon_lat_to_mercator_normalized;
use crate::core::tectonics::TectonicBoundaryKind;
use crate::core::{RouteMedium, WorldState};
use crate::tile_clip::ClipBox;
use rustc_hash::FxHashSet;

pub const TELEPORT_SIGIL_RADIUS_M: f64 = 68.0;
pub const TELEPORT_MACRO_RING_SCALAR_B: f32 = 1.0;
pub const TELEPORT_CITY_SIGIL_SCALAR_B: f32 = 2.0;

fn pack_flat_coords(
    grid: &mut WorldChunkGrid,
    buckets: &mut [Vec<f32>],
    coords: &[f32],
    attrs: [f32; 4],
    nx: &mut Vec<f64>,
    ny: &mut Vec<f64>,
) {
    let n = coords.len() >> 1;
    if n < 2 { return; }
    nx.clear(); ny.clear();
    for k in 0..n {
        let [mx, my] = lon_lat_to_mercator_normalized(f64::from(coords[k * 2]), f64::from(coords[k * 2 + 1]));
        nx.push(mx); ny.push(my);
    }
    pack_polyline_uniform(grid, buckets, nx, ny, attrs, DEFAULT_MAX_MITER as f32);
}

pub(super) fn build_fault_lines_overlay(state: &WorldState, world_bounds: [f64; 4]) -> ChunkedLineLayer {
    if state.tectonic_boundaries.is_empty() { return ChunkedLineLayer::default(); }
    let mut grid = WorldChunkGrid::new(world_bounds);
    let mut buckets = vec![Vec::new(); WORLD_CHUNK_COUNT];
    let (mut nx, mut ny) = (Vec::new(), Vec::new());
    for b in &state.tectonic_boundaries {
        if b.intensity < 0.25 { continue; }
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
        if r.medium != RouteMedium::Airship { continue; }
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
        if r.medium != RouteMedium::Teleportation { continue; }
        if r.from_settlement_id >= 0 { hub_ids.insert(r.from_settlement_id as u32); }
        if r.to_settlement_id >= 0 { hub_ids.insert(r.to_settlement_id as u32); }
        let sa = (r.traffic.trade + r.traffic.administrative) as f32;
        pack_flat_coords(&mut grid, &mut buckets, &r.coordinates[..], [r.id as f32, 7.0, sa, 0.0], &mut nx, &mut ny);
    }
    if !hub_ids.is_empty() {
        let radius_lat = 0.012 * (state.meta.bounds.max_lat - state.meta.bounds.min_lat);
        let segs = 27usize;
        let miter = DEFAULT_MAX_MITER as f32;
        for s in &state.settlements {
            if !hub_ids.contains(&s.id) { continue; }
            let [cx, cy] = lon_lat_to_mercator_normalized(s.lon, s.lat);
            let r_merc = (lon_lat_to_mercator_normalized(s.lon, s.lat - radius_lat)[1]
                - lon_lat_to_mercator_normalized(s.lon, s.lat + radius_lat)[1])
                * 0.5;
            nx.clear(); ny.clear();
            for k in 0..=segs {
                let theta = ((k % segs) as f64 / segs as f64) * std::f64::consts::TAU;
                nx.push(cx + r_merc * theta.cos());
                ny.push(cy - r_merc * theta.sin());
            }
            pack_polyline_uniform(
                &mut grid, &mut buckets, &nx, &ny,
                [(200_000 + s.id) as f32, 8.0, 1.0, TELEPORT_MACRO_RING_SCALAR_B],
                miter,
            );
        }
    }
    finalize_buckets(buckets)
}

#[allow(clippy::too_many_arguments)]
fn build_city_medium_override(
    state: &WorldState,
    medium: RouteMedium,
    cat: f32,
    cities: &[CityHubAdjustCtx],
    lo: [f64; 2],
    hi: [f64; 2],
    origin_nx: f64,
    origin_ny: f64,
    inv_mpm: f64,
    out_clip: ClipBox,
    out: &mut Vec<f32>,
) -> FxHashSet<u32> {
    let mut hub_ids = FxHashSet::default();
    let pad = (hi[0] - lo[0]).max(hi[1] - lo[1]) * 0.5;
    let mut scratch = Vec::with_capacity(64);
    for r in &state.routes {
        if r.medium != medium { continue; }
        if r.from_settlement_id >= 0 { hub_ids.insert(r.from_settlement_id as u32); }
        if r.to_settlement_id >= 0 { hub_ids.insert(r.to_settlement_id as u32); }
        let coords = &r.coordinates[..];
        let n = coords.len() >> 1;
        if n < 2 { continue; }
        let (mut min_nx, mut min_ny, mut max_nx, mut max_ny) =
            (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
        let mut local = Vec::with_capacity(n);
        for k in 0..n {
            let [mx, my] = lon_lat_to_mercator_normalized(f64::from(coords[k * 2]), f64::from(coords[k * 2 + 1]));
            min_nx = min_nx.min(mx); min_ny = min_ny.min(my);
            max_nx = max_nx.max(mx); max_ny = max_ny.max(my);
            local.push([(mx - origin_nx) * inv_mpm, (my - origin_ny) * inv_mpm]);
        }
        if max_nx < lo[0] - pad || min_nx > hi[0] + pad || max_ny < lo[1] - pad || min_ny > hi[1] + pad {
            continue;
        }
        let sa = (r.traffic.trade + r.traffic.administrative) as f64;
        for run in adjust_hub_runs(vec![local], cities) {
            for clipped in clip_tile_polyline_with_phase(&run, out_clip, 0.0) {
                build_line_pts(&clipped, sa, 0.0, &mut scratch);
                append_run_as_clipped_segments(&scratch, [r.id as f32, cat], DEFAULT_MAX_MITER as f32, out);
            }
        }
    }
    hub_ids
}

/// Builds city-local deflected `airships` override segments (toward `skyport_hub_meters`).
#[allow(clippy::too_many_arguments)]
pub(super) fn build_city_airships_override(
    state: &WorldState,
    cities: &[CityHubAdjustCtx],
    lo: [f64; 2],
    hi: [f64; 2],
    origin_nx: f64,
    origin_ny: f64,
    inv_mpm: f64,
    out_clip: ClipBox,
) -> Vec<f32> {
    let mut out = Vec::new();
    build_city_medium_override(state, RouteMedium::Airship, 6.0, cities, lo, hi, origin_nx, origin_ny, inv_mpm, out_clip, &mut out);
    out
}

/// Builds city-local deflected `teleportation` ley lines + 68m physical arcane sigil rings
/// centered at each active teleportation hub's `teleport_hub_meters` (`cat = 8.0`).
#[allow(clippy::too_many_arguments)]
pub(super) fn build_city_teleportation_override(
    state: &WorldState,
    cities: &[CityHubAdjustCtx],
    lo: [f64; 2],
    hi: [f64; 2],
    origin_nx: f64,
    origin_ny: f64,
    inv_mpm: f64,
    out_clip: ClipBox,
) -> Vec<f32> {
    let mut out = Vec::new();
    let hub_ids = build_city_medium_override(
        state, RouteMedium::Teleportation, 7.0, cities, lo, hi, origin_nx, origin_ny, inv_mpm, out_clip, &mut out,
    );
    if hub_ids.is_empty() { return out; }
    let mut scratch = Vec::with_capacity(32);
    let segs = 28usize;
    for city in cities {
        if !city.has_hub || !hub_ids.contains(&city.settlement_id) { continue; }
        let cx = city.origin_x + city.hub_shift[0];
        let cy = city.origin_y + city.hub_shift[1];
        let r = TELEPORT_SIGIL_RADIUS_M * city.scale;
        let mut ring = Vec::with_capacity(segs + 1);
        for k in 0..=segs {
            let theta = (k as f64 / segs as f64) * std::f64::consts::TAU;
            ring.push([cx + theta.cos() * r, cy + theta.sin() * r]);
        }
        for clipped in clip_tile_polyline_with_phase(&ring, out_clip, 0.0) {
            build_line_pts(&clipped, 1.0, f64::from(TELEPORT_CITY_SIGIL_SCALAR_B), &mut scratch);
            append_run_as_clipped_segments(&scratch, [(200_000 + city.settlement_id) as f32, 8.0], DEFAULT_MAX_MITER as f32, &mut out);
        }
    }
    out
}

pub(super) fn build_cells_overlay(state: &WorldState, world_bounds: [f64; 4]) -> ChunkedLineLayer {
    let (mesh, cells) = (&state.mesh, &state.cells);
    let mut grid = WorldChunkGrid::new(world_bounds);
    let mut buckets = vec![Vec::new(); WORLD_CHUNK_COUNT];
    let (mut nx, mut ny) = (Vec::new(), Vec::new());
    let miter = DEFAULT_MAX_MITER as f32;
    for c in 0..mesh.cell_count as usize {
        if cells.elevation_meters[c] < 0.0 { continue; }
        let (s, e) = (mesh.cell_vertex_offsets[c] as usize, mesh.cell_vertex_offsets[c + 1] as usize);
        if e - s < 3 { continue; }
        nx.clear(); ny.clear();
        for k in s..e {
            let v = mesh.cell_vertex_ids[k] as usize;
            let [mx, my] = lon_lat_to_mercator_normalized(f64::from(mesh.vertex_lon[v]), f64::from(mesh.vertex_lat[v]));
            nx.push(mx); ny.push(my);
        }
        nx.push(nx[0]); ny.push(ny[0]);
        pack_polyline_uniform(&mut grid, &mut buckets, &nx, &ny, [(c + 1) as f32, 0.0, 1.0, 0.0], miter);
    }
    finalize_buckets(buckets)
}
