//! Deterministic wave-parallel main-stem river evolution for `hydrology::step3`.
//!
//! Schedules spatially- and cell-disjoint rivers in parallel waves across Rayon threads while
//! guaranteeing 100% bit-exact equivalence to sequential `source_ranks` execution (identical
//! `RiverSpatialGrid` queries, cell ownership, confluence attachments, and `Prng` river naming).

use super::cell_runoff::HydrologyCellRunoff;
use super::confluence_join::attach_acute_confluence;
use super::meander_evolution::{
    compute_river_slopes_and_widths, refine_adaptive, relax_valley_axis, resample_river_uniform, run_hk_meander_stage,
    smooth_centerline_dry,
};
use super::meander_resample::offset_spring_from_cell_center;
use super::outlets_and_banks::classify_river_mouth;
use super::river_grid::{ExcisedOxbow, RiverSpatialGrid};
use super::sanitize_river_polyline::{clean_river_cell_chain, sanitize_river_polyline};
use super::step3_trace::{trace_river_cell_chain, TracedRiverChain};
use super::terrain_surface::HydroSurface;
use crate::core::{compute_river_width_meters, haversine_meters, River, RiverMouthKind, WorldState};
use crate::gen::spline::Point2D;
use fmg_js::{fround, max};
#[cfg(feature = "parallel")]
use rayon::prelude::*;

pub(super) struct RiverTask {
    pub rank_idx: usize,
    pub traced: TracedRiverChain,
    pub chain: Vec<usize>,
    pub source_lake_wid: Option<i32>,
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
    Some(RiverTask { rank_idx, traced, chain, source_lake_wid })
}

fn monotonic_valley_elev(surf: &HydroSurface<'_>, axis: &[Point2D]) -> Vec<f64> {
    let mut sampler = crate::gen::terrain_ground::ground_sampler(surf.tg, surf.state);
    let mut out = Vec::with_capacity(axis.len());
    let mut run_min = f64::INFINITY;
    for &p in axis {
        let h = sampler.sample(p[0], p[1]);
        run_min = run_min.min(h);
        out.push(run_min);
    }
    out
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
    let mesh = &state.mesh;
    let cells = &state.cells;
    let RiverTask { traced, chain, source_lake_wid, .. } = task;
    let mouth_wid = traced.mouth_wid;
    let terminal_pt = traced.terminal_pt;
    let terminal_flux = traced.terminal_flux;
    let hit_confluence = traced.hit_confluence;
    let candidate_parent_id = traced.candidate_parent_id;
    let confluence_approx_target = traced.confluence_approx_target;
    let is_lake_outlet = source_lake_wid.is_some();

    let mut valley_pts: Vec<Point2D> = Vec::with_capacity(chain.len() + 2);
    let mut valley_hints: Vec<usize> = Vec::with_capacity(chain.len() + 2);
    let mut valley_flux: Vec<f64> = Vec::with_capacity(chain.len() + 2);
    let mut run_q = 0.0;

    if let Some(lake_wid) = source_lake_wid {
        run_q = cells.runoff_flux[chain[0]] as f64;
        let c0_pt = [mesh.cell_lon[chain[0]] as f64, mesh.cell_lat[chain[0]] as f64];
        let sill_pt = lake_outlet_start_pt.get(&chain[0]).copied().unwrap_or(c0_pt);
        let lake_shore = surf
            .find_coastline_crossing(c0_pt, sill_pt, lake_wid)
            .map(|(p, _, _)| p)
            .unwrap_or(sill_pt);
        valley_pts.push(lake_shore);
        valley_hints.push(chain[0]);
        valley_flux.push(run_q);
    }
    for (ci_idx, &cid) in chain.iter().enumerate() {
        run_q = max(run_q, cells.runoff_flux[cid] as f64);
        let mut pt = [mesh.cell_lon[cid] as f64, mesh.cell_lat[cid] as f64];
        if ci_idx == 0 && !is_lake_outlet {
            pt = offset_spring_from_cell_center(surf, cid, chain.get(1).copied());
        }
        valley_pts.push(pt);
        valley_hints.push(cid);
        valley_flux.push(run_q);
    }
    if let Some(tp) = terminal_pt {
        run_q = max(run_q, terminal_flux);
        valley_pts.push(tp);
        valley_hints.push(*chain.last().unwrap());
        valley_flux.push(run_q);
    }
    if valley_pts.len() < 2 {
        return None;
    }

    let h_source = surf.sample_elev(valley_pts[0][0], valley_pts[0][1]);
    relax_valley_axis(surf, &mut valley_pts, &valley_hints, h_source);

    let is_ocean_mouth = mouth_wid == 0;
    let macro_hi = 2200.0 * (surf.map_width_km / 3200.0).clamp(1.0, 1.25);
    let macro_ds = (surf.avg_cell_spacing_m * 0.16).clamp(1150.0, macro_hi);
    let (mut pts, mut flux) = resample_river_uniform(surf, &valley_pts, &valley_flux, macro_ds, 800);
    smooth_centerline_dry(surf, &mut pts, 5, 0.34);
    let valley_axis_a = pts.clone();
    let valley_elev_a = monotonic_valley_elev(surf, &valley_axis_a);
    let _ = run_hk_meander_stage(
        surf, grid, &mut pts, &mut flux, &valley_axis_a, &valley_elev_a, h_source,
        is_lake_outlet, is_ocean_mouth, false, 7, (macro_ds * 1.65).max(2800.0), 18.0, 0.95, Some(macro_ds),
    );

    let (mut pts, mut flux) = refine_adaptive(surf, &pts, &flux);
    let valley_axis_b = pts.clone();
    let valley_elev_b = monotonic_valley_elev(surf, &valley_axis_b);
    let avg_q = flux.iter().sum::<f64>() / flux.len().max(1) as f64;
    let avg_w = compute_river_width_meters(avg_q, surf.map_width_km);
    let fine_ds = (avg_w * 1.45).clamp(240.0, 340.0);
    let fine_decay = (avg_w * 1.85).max(fine_ds * 2.75).max(700.0);
    let excised_oxbows = run_hk_meander_stage(
        surf, grid, &mut pts, &mut flux, &valley_axis_b, &valley_elev_b, h_source,
        is_lake_outlet, is_ocean_mouth, true, 34, fine_decay, 16.0, 1.05, Some(fine_ds),
    );

    let mut parent_river_id = None;
    let mut confluence_vertex_index = None;
    if hit_confluence {
        let approx = confluence_approx_target.unwrap_or_else(|| *pts.last().unwrap());
        if let Some(conf) =
            attach_acute_confluence(surf, grid, existing_rivers, &mut pts, &mut flux, approx, candidate_parent_id)
        {
            parent_river_id = Some(conf.parent_river_id);
            confluence_vertex_index = Some(conf.confluence_vertex_index);
        }
    }
    if mouth_wid == -1 && parent_river_id.is_none() {
        return None;
    }

    let mut raw_coords = Vec::with_capacity(pts.len() * 2);
    for p in &pts {
        raw_coords.push(fround(p[0]));
        raw_coords.push(fround(p[1]));
    }
    let sanitized = sanitize_river_polyline(mesh, cells, &raw_coords, &flux, chain[0]);
    if sanitized.discharges.len() < 5 {
        return None;
    }
    let mut path_len_m = 0.0;
    let mut k = 0usize;
    while k + 3 < sanitized.coords.len() {
        path_len_m += haversine_meters(
            sanitized.coords[k],
            sanitized.coords[k + 1],
            sanitized.coords[k + 2],
            sanitized.coords[k + 3],
            state.meta.planet_radius_meters,
        );
        k += 2;
    }
    let min_len_m = if is_lake_outlet { 1200.0 } else if mouth_wid >= 1 { 2200.0 } else { 5000.0 };
    if path_len_m < min_len_m {
        return None;
    }

    let clean_pts: Vec<Point2D> = (0..sanitized.discharges.len())
        .map(|j| [sanitized.coords[j * 2], sanitized.coords[j * 2 + 1]])
        .collect();
    let clean_flux = sanitized.discharges;
    let (_, slopes, widths) = compute_river_slopes_and_widths(surf, &clean_pts, &clean_flux, is_lake_outlet);
    let mouth_kind = if hit_confluence {
        RiverMouthKind::Confluence
    } else {
        classify_river_mouth(surf, &clean_pts, &clean_flux, mouth_wid)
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
        parent_river_id,
        confluence_vertex_index,
        confluence_approx_target,
        excised_oxbows,
    })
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
    #[cfg(feature = "parallel")]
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
