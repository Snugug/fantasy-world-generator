//! Deterministic wave-parallel main-stem river evolution for `hydrology::river_evolution`.
//!
//! Schedules spatially- and cell-disjoint rivers in parallel waves across Rayon threads while
//! guaranteeing 100% bit-exact equivalence to sequential `source_ranks` execution (identical
//! `RiverSpatialGrid` queries, cell ownership, confluence attachments, and `Prng` river naming).

use super::axis_low_ground::seat_axis_in_low_ground;
use super::cell_runoff::HydrologyCellRunoff;
use super::channel_head::head_fraction_below_summit;
use super::confluence_join::attach_acute_confluence;
use super::meander_evolution::{compute_river_slopes_and_widths, meander_river, relax_valley_axis, RiverEnds};
use super::meander_resample::offset_spring_from_cell_center;
use super::outlets_and_banks::classify_river_mouth;
use super::river_grid::{ExcisedOxbow, RiverSpatialGrid};
use super::sanitize_river_polyline::{clean_river_cell_chain, sanitize_river_polyline, SanitizedRiver};
use super::river_chain_trace::{trace_river_cell_chain, TracedRiverChain};
use super::terrain_surface::HydroSurface;
use crate::core::{haversine_meters, River, RiverMouthKind, WorldState};
use crate::gen::spline::Point2D;
use rayon::prelude::*;

pub(super) struct RiverTask {
    pub rank_idx: usize,
    pub traced: TracedRiverChain,
    pub chain: Vec<usize>,
    pub source_lake_wid: Option<i32>,
    /// The highest ground draining to the river's cells (m).
    pub catchment_top_m: f64,
    /// Discharge from which the river is alluvial (0 when it is from its source).
    pub alluvial_q: f64,
}

pub(super) struct EvolvedRiverOutput {
    pub chain: Vec<usize>,
    pub clean_pts: Vec<Point2D>,
    pub clean_flux: Vec<f64>,
    pub slopes: Vec<f64>,
    pub widths: Vec<f64>,
    pub sanitized_coords: Vec<f64>,
    pub source_lake_wid: Option<i32>,
    pub mouth_wid: i32,
    pub mouth_kind: RiverMouthKind,
    pub parent_river_id: Option<u32>,
    pub confluence_vertex_index: Option<u32>,
    pub confluence_approx_target: Option<Point2D>,
    pub excised_oxbows: Vec<ExcisedOxbow>,
}

#[derive(Clone, Copy)]
pub(super) struct PaddedBbox {
    min_lon: f64,
    max_lon: f64,
    min_lat: f64,
    max_lat: f64,
}

impl PaddedBbox {
    #[inline]
    pub(super) fn overlaps(&self, o: &Self) -> bool {
        self.max_lon >= o.min_lon && self.min_lon <= o.max_lon && self.max_lat >= o.min_lat && self.min_lat <= o.max_lat
    }
}

pub(super) fn compute_chain_bbox(
    surf: &HydroSurface<'_>,
    chain: &[usize],
    terminal_pt: Option<Point2D>,
    confluence_approx: Option<Point2D>,
    pad_m: f64,
) -> PaddedBbox {
    let mesh = &surf.state.mesh;
    let mut min_lon = f64::INFINITY;
    let mut max_lon = f64::NEG_INFINITY;
    let mut min_lat = f64::INFINITY;
    let mut max_lat = f64::NEG_INFINITY;
    for &c in chain {
        let lon = mesh.cell_lon[c] as f64;
        let lat = mesh.cell_lat[c] as f64;
        min_lon = min_lon.min(lon);
        max_lon = max_lon.max(lon);
        min_lat = min_lat.min(lat);
        max_lat = max_lat.max(lat);
    }
    for p in terminal_pt.into_iter().chain(confluence_approx) {
        min_lon = min_lon.min(p[0]);
        max_lon = max_lon.max(p[0]);
        min_lat = min_lat.min(p[1]);
        max_lat = max_lat.max(p[1]);
    }
    let mid_lat = (min_lat + max_lat) * 0.5;
    let d_lon = pad_m / surf.m_per_deg_lon(mid_lat);
    let d_lat = pad_m / surf.m_per_deg_lat;
    PaddedBbox { min_lon: min_lon - d_lon, max_lon: max_lon + d_lon, min_lat: min_lat - d_lat, max_lat: max_lat + d_lat }
}

pub(super) fn try_prepare_task(
    state: &WorldState,
    cr: &HydrologyCellRunoff,
    rank_idx: usize,
    src: usize,
    n: usize,
) -> Option<RiverTask> {
    let mesh = &state.mesh;
    let cells = &state.cells;
    if cells.waterbody_id[src] != -1 || (cells.elevation_meters[src] as f64) < 0.0 {
        return None;
    }
    let src_lake_wid = cr.lake_outlet_wid.get(&src).copied();
    if cr.cell_owner_river_id[src] != 0 && src_lake_wid.is_none() {
        return None;
    }
    let traced = trace_river_cell_chain(state, cr, src, n);
    let chain = clean_river_cell_chain(mesh, &traced.raw_chain, &cr.in_river_count);
    let source_lake_wid = chain.first().and_then(|c0| cr.lake_outlet_wid.get(c0).copied());
    let is_lake_outlet = source_lake_wid.is_some();
    if traced.mouth_wid == -1 && !traced.hit_confluence {
        return None;
    }
    let min_cells = if traced.mouth_wid >= 1 || is_lake_outlet { 1 } else { 2 };
    if chain.len() < min_cells || (chain.len() < 2 && traced.terminal_pt.is_none() && !is_lake_outlet) {
        return None;
    }
    let catchment_top_m = chain
        .iter()
        .fold(f64::NEG_INFINITY, |t, &c| t.max(cr.catchment_top[c].max(cells.elevation_meters[c]) as f64));
    let alluvial_q = if (cells.runoff_flux[chain[0]] as f64) < cr.alluvial_flux { cr.alluvial_flux } else { 0.0 };
    Some(RiverTask { rank_idx, traced, chain, source_lake_wid, catchment_top_m, alluvial_q })
}

/// A river's valley axis through its traced cells: points, the cell each lies in, and discharge.
struct ValleyAxis {
    pts: Vec<Point2D>,
    hints: Vec<usize>,
    flux: Vec<f64>,
}

impl ValleyAxis {
    fn push(&mut self, p: Point2D, cell: usize, q: f64) {
        self.pts.push(p);
        self.hints.push(cell);
        self.flux.push(q);
    }
}

/// The valley axis of `task`: from the lake shore (lake outlets) or a spring offset off the
/// source cell's centre, through each cell centre, to the traced terminal point.
fn valley_axis_of(
    state: &WorldState,
    surf: &HydroSurface<'_>,
    task: &RiverTask,
    lake_outlet_start_pt: &rustc_hash::FxHashMap<usize, Point2D>,
) -> ValleyAxis {
    let (mesh, cells, chain) = (&state.mesh, &state.cells, &task.chain);
    let cap = chain.len() + 2;
    let mut axis = ValleyAxis { pts: Vec::with_capacity(cap), hints: Vec::with_capacity(cap), flux: Vec::with_capacity(cap) };
    let center = |c: usize| [mesh.cell_lon[c] as f64, mesh.cell_lat[c] as f64];
    let mut run_q = 0.0;
    if let Some(lake_wid) = task.source_lake_wid {
        run_q = cells.runoff_flux[chain[0]] as f64;
        let sill_pt = lake_outlet_start_pt.get(&chain[0]).copied().unwrap_or(center(chain[0]));
        let shore = surf.find_coastline_crossing(center(chain[0]), sill_pt, lake_wid).map_or(sill_pt, |(p, _, _)| p);
        axis.push(shore, chain[0], run_q);
    }
    for (k, &cid) in chain.iter().enumerate() {
        run_q = f64::max(run_q, cells.runoff_flux[cid] as f64);
        let pt = if k == 0 && task.source_lake_wid.is_none() {
            offset_spring_from_cell_center(surf, cid)
        } else {
            center(cid)
        };
        axis.push(pt, cid, run_q);
    }
    if let Some(tp) = task.traced.terminal_pt {
        axis.push(tp, *chain.last().unwrap(), f64::max(run_q, task.traced.terminal_flux));
    }
    if task.source_lake_wid.is_none() && axis.pts.len() >= 2 {
        axis.pts[0] = highest_ground_on_leg(surf, axis.pts[0], axis.pts[1]);
        if axis.pts.len() >= 3 && is_summit(state, chain[0]) {
            axis.pts[0] = channel_head_below_summit(surf, axis.pts[0], axis.pts[1], cells.precip_mm[chain[0]] as f64);
        }
    }
    axis
}

/// Whether no dry neighbour of cell `c` stands higher: nothing drains to it.
fn is_summit(state: &WorldState, c: usize) -> bool {
    let (mesh, cells) = (&state.mesh, &state.cells);
    let (s, e) = (mesh.cell_neighbor_offsets[c] as usize, mesh.cell_neighbor_offsets[c + 1] as usize);
    mesh.cell_neighbor_ids[s..e].iter().all(|&nb| cells.waterbody_id[nb as usize] != -1 || cells.elevation_meters[nb as usize] <= cells.elevation_meters[c])
}

/// The point on the leg `top -> next` where the river off a summit begins: part-way down the
/// flank, or at `next` when the flank never gathers enough water (see `head_fraction_below_summit`).
fn channel_head_below_summit(surf: &HydroSurface<'_>, top: Point2D, next: Point2D, precip_mm: f64) -> Point2D {
    let at = |t: f64| [top[0] + (next[0] - top[0]) * t, top[1] + (next[1] - top[1]) * t];
    let ground = |t: f64| {
        let p = at(t);
        surf.sample_elev(p[0], p[1])
    };
    // Short of `next` itself, which is the following vertex of the axis.
    at(head_fraction_below_summit(ground, surf.dist_m(top, next), precip_mm).min(0.9))
}

/// The highest ground on the straight leg `a -> b`: a spring rises at the top of its course, so
/// the river never climbs from where it rises over its source cell's crest.
fn highest_ground_on_leg(surf: &HydroSurface<'_>, a: Point2D, b: Point2D) -> Point2D {
    let steps = ((surf.dist_m(a, b) / 100.0).ceil() as usize).clamp(1, 400);
    let mut sampler = crate::gen::terrain_ground::ground_sampler(surf.tg, surf.state);
    let mut best = (sampler.sample(a[0], a[1]), a);
    for k in 1..steps {
        let t = k as f64 / steps as f64;
        let p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        let h = sampler.sample(p[0], p[1]);
        if h > best.0 {
            best = (h, p);
        }
    }
    best.1
}

/// Runs pure read-only HK meander evolution, confluence attachment, and sanitization for one river.
pub(super) fn evolve_single_river(
    state: &WorldState,
    surf: &HydroSurface<'_>,
    grid: &RiverSpatialGrid,
    existing_rivers: &[River],
    lake_outlet_start_pt: &rustc_hash::FxHashMap<usize, Point2D>,
    task: RiverTask,
) -> Option<EvolvedRiverOutput> {
    let mut axis = valley_axis_of(state, surf, &task, lake_outlet_start_pt);
    if axis.pts.len() < 2 {
        return None;
    }
    let RiverTask { traced, chain, source_lake_wid, catchment_top_m, alluvial_q, .. } = task;
    let mouth_wid = traced.mouth_wid;
    let is_lake_outlet = source_lake_wid.is_some();
    let h_source = surf.sample_elev(axis.pts[0][0], axis.pts[0][1]);
    relax_valley_axis(surf, &mut axis.pts, &axis.hints, h_source);
    let ends = RiverEnds { h_source, is_lake_outlet, is_ocean_mouth: mouth_wid == 0, alluvial_q };
    if let Some((pts, flux)) = seat_axis_in_low_ground(surf, &axis.pts, &axis.flux) {
        (axis.pts, axis.flux) = (pts, flux);
    }
    let (mut pts, mut flux, excised_oxbows) = meander_river(surf, grid, &axis.pts, &axis.flux, &ends);

    let conf = traced.hit_confluence.then(|| {
        let approx = traced.confluence_approx_target.unwrap_or_else(|| *pts.last().unwrap());
        let parent = traced.candidate_parent_id;
        attach_acute_confluence(surf, grid, existing_rivers, &mut pts, &mut flux, approx, parent)
    });
    let conf = conf.flatten();
    if mouth_wid == -1 && conf.is_none() {
        return None;
    }
    let min_len_m = match (is_lake_outlet, mouth_wid >= 1) {
        (true, _) => 1200.0,
        (false, true) => 2200.0,
        (false, false) => 5000.0,
    };
    let sanitized = sanitized_long_enough(state, &pts, &flux, chain[0], min_len_m)?;
    let clean_pts: Vec<Point2D> = sanitized.coords.as_chunks::<2>().0.to_vec();
    let clean_flux = sanitized.discharges;
    let (_, slopes, widths) = compute_river_slopes_and_widths(surf, &clean_pts, &clean_flux, is_lake_outlet);

    let mouth_kind = if traced.hit_confluence {
        RiverMouthKind::Confluence
    } else {
        classify_river_mouth(surf, &clean_pts, &clean_flux, mouth_wid, catchment_top_m)
    };
    Some(EvolvedRiverOutput {
        chain,
        clean_pts,
        clean_flux,
        slopes,
        widths,
        sanitized_coords: sanitized.coords,
        source_lake_wid,
        mouth_wid,
        mouth_kind,
        parent_river_id: conf.as_ref().map(|c| c.parent_river_id),
        confluence_vertex_index: conf.map(|c| c.confluence_vertex_index),
        confluence_approx_target: traced.confluence_approx_target,
        excised_oxbows,
    })
}

/// The centerline rounded to `f32` and sanitized onto dry land, if it keeps 5 vertices and runs
/// at least `min_len_m`.
fn sanitized_long_enough(
    state: &WorldState,
    pts: &[Point2D],
    flux: &[f64],
    source_cell: usize,
    min_len_m: f64,
) -> Option<SanitizedRiver> {
    let raw_coords: Vec<f64> = pts.iter().flat_map(|p| [p[0] as f32 as f64, p[1] as f32 as f64]).collect();
    let sanitized = sanitize_river_polyline(&state.mesh, &state.cells, &raw_coords, flux, source_cell);
    if sanitized.discharges.len() < 5 {
        return None;
    }
    let radius = state.meta.planet_radius_meters;
    let path_len_m: f64 = sanitized
        .coords
        .as_chunks::<2>()
        .0
        .windows(2)
        .map(|w| haversine_meters(w[0][0], w[0][1], w[1][0], w[1][1], radius))
        .sum();
    (path_len_m >= min_len_m).then_some(sanitized)
}

/// Executes a wave of spatially-disjoint river tasks (in parallel via Rayon when `>= 2` tasks).
pub(super) fn run_evolution_wave(
    state: &WorldState,
    surf: &HydroSurface<'_>,
    grid: &RiverSpatialGrid,
    existing_rivers: &[River],
    lake_outlet_start_pt: &rustc_hash::FxHashMap<usize, Point2D>,
    wave: Vec<RiverTask>,
) -> Vec<(usize, Option<EvolvedRiverOutput>)> {
    if wave.len() >= 2 {
        let _ = surf.tg.get(state);
        return wave
            .into_par_iter()
            .map(|task| {
                let idx = task.rank_idx;
                (idx, evolve_single_river(state, surf, grid, existing_rivers, lake_outlet_start_pt, task))
            })
            .collect();
    }
    wave.into_iter()
        .map(|task| {
            let idx = task.rank_idx;
            (idx, evolve_single_river(state, surf, grid, existing_rivers, lake_outlet_start_pt, task))
        })
        .collect()
}

