//! Parallel Rust/WASM river water polygon pre-triangulation (`PreTriPoly`), running all river
//! polygons in parallel via Rayon.

use super::river_blend::MercPt;
use super::river_fill_worker::{PolygonSizes, RiverFillWorker};
use crate::core::{RiverWaterPolygon, WorldState};
use crate::polygon_fill::FILL_BUFFERS;
use rayon::prelude::*;
use std::sync::Mutex;

#[derive(Default)]
pub struct PreTriPoly {
    /// `[river index, polygon index]` of the water polygon this was filled from.
    source: [u32; 2],
    pub river_id: u32,
    pub mouth_target: u8,
    pub min_nx: f64,
    pub min_ny: f64,
    pub max_nx: f64,
    pub max_ny: f64,
    pub water_tris: Vec<f64>,
    pub bar_tris: Vec<f64>,
}

fn signed_ring_area(pts: &[MercPt]) -> f64 {
    let n = pts.len();
    let mut area = 0.0;
    let mut j = n - 1;
    for i in 0..n {
        area += pts[j].x * pts[i].y - pts[i].x * pts[j].y;
        j = i;
    }
    area * 0.5
}

#[inline]
fn tri_cross(a: MercPt, b: MercPt, c: MercPt) -> f64 {
    (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
}

/// The winding (1 counter-clockwise, -1 clockwise) of an outer ring that can be filled as a station
/// strip: an even number of points, the two banks pairing point `i` with point `n - 1 - i`, whose
/// mouth blends differ by at most 0.35 across the strip. None for any other ring.
fn station_strip_orient(outer: &[MercPt]) -> Option<f64> {
    let n = outer.len();
    if n < 4 || (n & 1) != 0 {
        return None;
    }
    let poly_area = signed_ring_area(outer);
    if poly_area.abs() < 1e-20 {
        return None;
    }
    let max_diff = (0..n >> 1).map(|i| (outer[i].b - outer[n - 1 - i].b).abs()).fold(0.0_f64, f64::max);
    if max_diff > 0.35 {
        return None;
    }
    Some(if poly_area > 0.0 { 1.0 } else { -1.0 })
}

/// Appends the station-strip triangles of `outer` to `out` as `[x, y, blend]` per corner, two per
/// pair of stations; false (with `out` as it was) when the strip folds over or misses more than 5%
/// of the ring's area.
pub(super) fn append_station_strip(outer: &[MercPt], out: &mut Vec<f64>) -> bool {
    let Some(orient) = station_strip_orient(outer) else { return false };
    let (n, start) = (outer.len(), out.len());
    let m = n >> 1;
    let mut sum_tri_area = 0.0;
    let mut push_tri = |a: MercPt, b: MercPt, c: MercPt| {
        out.extend_from_slice(&[a.x, a.y, a.b, b.x, b.y, b.b, c.x, c.y, c.b]);
    };
    for i in 0..m - 1 {
        let (l0, l1, r1, r0) = (outer[i], outer[i + 1], outer[n - 2 - i], outer[n - 1 - i]);
        let a1 = tri_cross(l0, l1, r1) * orient;
        let a2 = tri_cross(l0, r1, r0) * orient;
        let ok_a = a1 >= -1e-20 && a2 >= -1e-20 && a1 + a2 > 1e-22;
        let b1 = tri_cross(l0, l1, r0) * orient;
        let b2 = tri_cross(l1, r1, r0) * orient;
        let ok_b = b1 >= -1e-20 && b2 >= -1e-20 && b1 + b2 > 1e-22;
        if !ok_a && !ok_b {
            out.truncate(start);
            return false;
        }
        let use_a = if ok_a && ok_b {
            let da2 = (l0.x - r1.x) * (l0.x - r1.x) + (l0.y - r1.y) * (l0.y - r1.y);
            let db2 = (l1.x - r0.x) * (l1.x - r0.x) + (l1.y - r0.y) * (l1.y - r0.y);
            da2 <= db2
        } else {
            ok_a
        };
        if use_a {
            push_tri(l0, l1, r1);
            push_tri(l0, r1, r0);
            sum_tri_area += 0.5 * (a1 + a2);
        } else {
            push_tri(l0, l1, r0);
            push_tri(l1, r1, r0);
            sum_tri_area += 0.5 * (b1 + b2);
        }
    }
    let poly_area = signed_ring_area(outer).abs();
    if (sum_tri_area - poly_area).abs() > poly_area * 0.05 + 1e-14 {
        out.truncate(start);
        return false;
    }
    true
}

/// How many buffers each worker of a river fill reserves, one allocation each, on its first
/// polygon: its own eight and its polygon fill's.
pub const RIVER_FILL_WORKER_BUFFERS: usize = 8 + FILL_BUFFERS;

/// What a river fill keeps while it runs: one [`RiverFillWorker`] per thread of the pool that runs
/// it, each behind a lock only its own thread takes. The list is one allocation; with each worker's
/// [`RIVER_FILL_WORKER_BUFFERS`], a fill on `t` threads allocates at most `t * N + 1` times.
#[derive(Default)]
pub struct RiverFillWorkers {
    workers: Vec<Mutex<RiverFillWorker>>,
}

/// The water polygon `slot` is filled from.
fn source_of<'s>(state: &'s WorldState, slot: &PreTriPoly) -> (u32, &'s RiverWaterPolygon) {
    let [ri, pi] = slot.source;
    let river = &state.rivers[ri as usize];
    (river.id, &river.water_polygons.as_ref().expect("a slot's river has water polygons")[pi as usize])
}

/// Sizes `out` to one slot per river water polygon of `state`, river by river and polygon by
/// polygon, each slot naming its polygon.
fn assign_slots(state: &WorldState, out: &mut Vec<PreTriPoly>) {
    let count = state.rivers.iter().map(|r| r.water_polygons.as_ref().map_or(0, Vec::len)).sum();
    out.resize_with(count, Default::default);
    let sources = state.rivers.iter().enumerate().flat_map(|(ri, r)| {
        (0..r.water_polygons.as_ref().map_or(0, Vec::len)).map(move |pi| [ri as u32, pi as u32])
    });
    for (slot, source) in out.iter_mut().zip(sources) {
        slot.source = source;
    }
}

/// The largest sizes among the river water polygons of `state`, each size on its own.
fn largest_sizes(state: &WorldState, out: &[PreTriPoly]) -> PolygonSizes {
    out.par_iter().map(|slot| PolygonSizes::of(source_of(state, slot).1)).reduce(PolygonSizes::default, PolygonSizes::max)
}

/// Pre-triangulates every river water polygon of `state` in parallel into `out`, river by river
/// and polygon by polygon, leaving out polygons with no water to draw. `out`'s triangle buffers
/// are reused. Before filling, one pass finds the largest polygon's sizes; each worker reserves
/// its [`RIVER_FILL_WORKER_BUFFERS`] buffers for those on its first polygon, so the fill's working
/// allocations grow with its workers, never with its polygons.
pub fn pre_triangulate_rivers_into(state: &WorldState, workers: &mut RiverFillWorkers, out: &mut Vec<PreTriPoly>) {
    assign_slots(state, out);
    let sizes = largest_sizes(state, out);
    let threads = rayon::current_num_threads().max(1);
    workers.workers.reserve_exact(threads.saturating_sub(workers.workers.len()));
    workers.workers.resize_with(threads, Default::default);
    let workers = &workers.workers;
    out.par_iter_mut().for_each(|slot| {
        let (river_id, poly) = source_of(state, slot);
        let mut worker = workers[rayon::current_thread_index().unwrap_or(0)].lock().expect("a river fill worker is never poisoned");
        worker.reserve_once(&sizes);
        worker.fill(river_id, poly, slot);
    });
    out.retain(|p| !p.water_tris.is_empty());
}

/// The bytes each worker of a river fill of `state` reserves (see [`pre_triangulate_rivers_into`]),
/// with its place in the list of workers.
pub fn river_fill_worker_bytes(state: &WorldState) -> usize {
    let mut out = Vec::new();
    assign_slots(state, &mut out);
    largest_sizes(state, &out).reserved_bytes() + std::mem::size_of::<Mutex<RiverFillWorker>>()
}

/// Pre-triangulates all river water polygons in `state` in parallel (see
/// [`pre_triangulate_rivers_into`]).
pub fn pre_triangulate_rivers(state: &WorldState) -> Vec<PreTriPoly> {
    let mut out = Vec::new();
    pre_triangulate_rivers_into(state, &mut RiverFillWorkers::default(), &mut out);
    out
}
