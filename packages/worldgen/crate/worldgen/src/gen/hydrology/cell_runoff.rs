//! Cell runoff (`HydrologyCellRunoff`, `hydrology_cell_runoff`) for hydrology.

use super::channel_head::channel_initiation_cells;
use super::drain_order::catchment_top_elevation;
use super::extract_lake_contours::extract_lake_contours;
use super::lake_water_balance::{find_lake_spill_sills, route_runoff, steepest_downhill};
use super::major_basins::HydrologyMajorBasins;
use super::river_source_cells::{forced_feeder_cells, lake_feeders, RiverCells};
use crate::core::{River, Waterbody, WorldState};
use crate::gen::spline::Point2D;
use crate::gen::terrain_ground::TerrainGround;
use rayon::prelude::*;

use rustc_hash::FxHashMap;

pub struct HydrologyCellRunoff {
    pub downhill: Vec<i32>,
    pub in_river_count: Vec<u8>,
    pub lake_outlet_start_pt: FxHashMap<usize, Point2D>,
    pub lake_outlet_wid: FxHashMap<usize, i32>,
    pub next_river_id: u32,
    pub rivers: Vec<River>,
    pub sources: Vec<usize>,
    /// Authoritative river ID owning each dry cell (`0` = unowned), committed ONLY after acceptance.
    pub cell_owner_river_id: Vec<u32>,
    /// The highest ground draining to each dry cell (m), before delta progradation.
    pub catchment_top: Vec<f32>,
    /// Discharge at which a channel is large enough to build a floodplain and meander on it; above
    /// it a channel exists only where slope–area initiation put one.
    pub alluvial_flux: f64,
}

/// Computes lake spill sills, steepest-gradient downhill routing, runoff accumulation, lake
/// waterbodies, and river source initiation.
pub fn hydrology_cell_runoff(state: &mut WorldState, mb: &mut HydrologyMajorBasins) -> HydrologyCellRunoff {
    let n = mb.n;
    let flux_threshold = (13.5 * f64::powf(n as f64 / 4000.0, -0.10)).clamp(11.5, 26.0);
    let boundary_open = crate::gen::topology::is_boundary_open(state.meta.params.template);
    let (downhill, outlets) = {
        let WorldState { mesh, cells, .. } = state;
        find_lake_spill_sills(mesh, cells, mb);
        // 4. Steepest-gradient downhill routing & lake water balance
        let downhill = steepest_downhill(mesh, cells, mb, boundary_open);
        let outlets = route_runoff(mesh, cells, mb, &downhill, flux_threshold);
        (downhill, outlets)
    };
    emit_lake_waterbodies(state, mb);
    let WorldState { mesh, cells, rivers: state_rivers, .. } = state;
    let catchment_top = catchment_top_elevation(cells, mb, &downhill, &outlets.wid);
    // 5. Extract meandering river polylines strictly on dry land.
    //    Allow lake-feeding tributaries (`hops >= 1`) and guarantee every outflowing freshwater lake
    //    receives at least its strongest catchment feeder river.
    let feeders = lake_feeders(cells, &downhill, mb.lake_records.len() + 1, flux_threshold * 0.36);
    let forced_feeder = forced_feeder_cells(mesh, cells, &downhill, &outlets.outflowing, &feeders.best_by_lake);
    let initiates = channel_initiation_cells(mesh, cells, &state.meta, mb, &downhill);
    let river_cells = RiverCells::new(cells, &outlets, &feeders, &initiates, &forced_feeder, flux_threshold);
    let in_river_count = river_cells.inflow_counts(&downhill);
    let mut sources = river_cells.sources(&in_river_count);
    sources.sort_by(|&a, &b| mb.filled[b].total_cmp(&mb.filled[a]));
    let rivers: Vec<River> = state_rivers.iter().filter(|r| r.pinned).cloned().collect();
    let next_river_id = rivers.iter().fold(0.0, |m, r| f64::max(m, r.id as f64)) as u32 + 1;
    HydrologyCellRunoff {
        downhill,
        in_river_count,
        lake_outlet_start_pt: outlets.start_pt,
        lake_outlet_wid: outlets.wid,
        next_river_id,
        rivers,
        sources,
        cell_owner_river_id: vec![0u32; n],
        catchment_top,
        alluvial_flux: flux_threshold,
    }
}

/// Extracts every lake's shoreline rings into `mb.waterbodies`, then flattens the lake floor to
/// its water surface.
fn emit_lake_waterbodies(state: &mut WorldState, mb: &mut HydrologyMajorBasins) {
    let tg_lakes = TerrainGround::new();
    if !mb.lake_records.is_empty() {
        // Built here, before the lakes share it: no lake's worker then waits on another to build it.
        let _ = tg_lakes.get(state);
    }
    let (state_ref, hydro_seed) = (&*state, mb.hydro_seed);
    let lake_rings: Vec<Vec<Vec<[f64; 2]>>> = mb
        .lake_records
        .par_iter()
        .map(|lake| extract_lake_contours(state_ref, &tg_lakes, lake, hydro_seed))
        .collect();
    for (lake, rings) in mb.lake_records.iter().zip(lake_rings) {
        mb.waterbodies.push(Waterbody {
            id: lake.wid as u32,
            kind: lake.kind,
            name: None,
            surface_elevation_meters: lake.surface_elev,
            polygon_rings: rings,
        });
    }
    // Now that Marching-Squares DEM contours have been extracted from the raw depression floor,
    // set kept lake cells to their flat water-surface elevation so `TerrainGround` around lake
    // shores never dips artificially below the outlet sill (eliminating +25 m shore climbs!).
    for lake in &mb.lake_records {
        let surf_e = lake.surface_elev as f32;
        for &lc in &lake.cell_ids {
            if (state.cells.pinned_mask[lc] & crate::core::PIN_ELEVATION) == 0 {
                state.cells.elevation_meters[lc] = surf_e;
            }
        }
    }
}
