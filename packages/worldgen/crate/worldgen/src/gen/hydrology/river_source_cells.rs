//! Which dry cells carry a river, and which of them are the sources rivers are traced from.

use super::lake_water_balance::LakeOutlets;
use crate::core::{MeshGraph, WorldCells};

use rustc_hash::FxHashMap;

/// Dry cells whose water reaches a lake, and each lake's strongest such feeder `(cell, flux)`.
pub(super) struct LakeFeeders {
    pub drains_to_lake: Vec<bool>,
    pub best_by_lake: Vec<Option<(usize, f64)>>,
}

/// Allow lake-feeding tributaries (`hops >= 1`) and find every lake's strongest catchment feeder.
pub(super) fn lake_feeders(
    cells: &WorldCells,
    downhill: &[i32],
    lake_slots: usize,
    lake_inflow_threshold: f64,
) -> LakeFeeders {
    let n = downhill.len();
    let mut drains_to_lake = vec![false; n];
    let mut best_feeder_by_lake: Vec<Option<(usize, f64)>> = vec![None; lake_slots];
    for c in 0..n {
        if cells.waterbody_id[c] != -1 || (cells.elevation_meters[c] as f64) < 0.0 {
            continue;
        }
        let q = cells.runoff_flux[c] as f64;
        let mut cur = downhill[c];
        let mut hops = 0usize;
        while cur >= 0 && hops < 24 {
            let u = cur as usize;
            let wid = cells.waterbody_id[u];
            if wid >= 1 {
                if hops >= 1 && q >= lake_inflow_threshold {
                    drains_to_lake[c] = true;
                }
                if hops >= 1 && (wid as usize) < best_feeder_by_lake.len() {
                    let slot = &mut best_feeder_by_lake[wid as usize];
                    if slot.is_none_or(|(_, bq)| q > bq) {
                        *slot = Some((c, q));
                    }
                }
                break;
            }
            if wid == 0 || (cells.elevation_meters[u] as f64) < 0.0 {
                break;
            }
            cur = downhill[u];
            hops += 1;
        }
    }
    LakeFeeders { drains_to_lake, best_by_lake: best_feeder_by_lake }
}

/// Guarantee every outflowing freshwater lake has at least one visible feeder headwater chain.
pub(super) fn forced_feeder_cells(
    mesh: &MeshGraph,
    cells: &WorldCells,
    downhill: &[i32],
    lake_outflowing: &[bool],
    best_feeder_by_lake: &[Option<(usize, f64)>],
) -> Vec<bool> {
    let mut forced_feeder = vec![false; downhill.len()];
    for wid in 1..lake_outflowing.len() {
        if !lake_outflowing[wid] {
            continue;
        }
        if let Some((mut cur, _)) = best_feeder_by_lake[wid] {
            // Walk upstream along the highest-flux dry feeder branch for 2..6 cells so it forms a real stream.
            for _ in 0..6 {
                forced_feeder[cur] = true;
                let s = mesh.cell_neighbor_offsets[cur] as usize;
                let e = mesh.cell_neighbor_offsets[cur + 1] as usize;
                let mut best_up: Option<(usize, f64)> = None;
                for i in s..e {
                    let nb = mesh.cell_neighbor_ids[i] as usize;
                    if downhill[nb] == cur as i32
                        && cells.waterbody_id[nb] == -1
                        && (cells.elevation_meters[nb] as f64) >= 0.0
                    {
                        let nq = cells.runoff_flux[nb] as f64;
                        if best_up.is_none_or(|(_, bq)| nq > bq) {
                            best_up = Some((nb, nq));
                        }
                    }
                }
                let Some((up_c, _)) = best_up else { break };
                cur = up_c;
            }
            forced_feeder[cur] = true;
        }
    }
    forced_feeder
}

/// Everything that decides whether a dry cell carries a river.
pub(super) struct RiverCells<'a> {
    cells: &'a WorldCells,
    lake_outlet_wid: &'a FxHashMap<usize, i32>,
    initiates: &'a [bool],
    forced_feeder: &'a [bool],
    drains_to_lake: &'a [bool],
    flux_threshold: f64,
    lake_inflow_threshold: f64,
}

impl<'a> RiverCells<'a> {
    /// Gathers the river-cell criteria from the lake outlets and feeders.
    pub(super) fn new(
        cells: &'a WorldCells,
        outlets: &'a LakeOutlets,
        feeders: &'a LakeFeeders,
        initiates: &'a [bool],
        forced_feeder: &'a [bool],
        flux_threshold: f64,
    ) -> Self {
        RiverCells {
            cells,
            lake_outlet_wid: &outlets.wid,
            initiates,
            forced_feeder,
            drains_to_lake: &feeders.drains_to_lake,
            flux_threshold,
            lake_inflow_threshold: flux_threshold * 0.36,
        }
    }

    /// Whether dry cell `c` carries a river.
    fn is_river(&self, c: usize) -> bool {
        let cells = self.cells;
        if cells.waterbody_id[c] != -1 || (cells.elevation_meters[c] as f64) < 0.0 {
            return false;
        }
        let q = cells.runoff_flux[c] as f64;
        if self.lake_outlet_wid.contains_key(&c) {
            return true;
        }
        self.initiates[c]
            || self.forced_feeder[c]
            || q >= self.flux_threshold
            || (self.drains_to_lake[c] && q >= self.lake_inflow_threshold)
    }

    /// How many river cells drain straight into each river cell (saturating at 255).
    pub(super) fn inflow_counts(&self, downhill: &[i32]) -> Vec<u8> {
        let n = downhill.len();
        let mut in_river_count = vec![0u8; n];
        for (c, &dst) in downhill.iter().enumerate() {
            if !self.is_river(c) {
                continue;
            }
            if dst >= 0 {
                let dst = dst as usize;
                if self.is_river(dst) {
                    in_river_count[dst] = f64::min(255.0, in_river_count[dst] as f64 + 1.0) as u8;
                }
            }
        }
        in_river_count
    }

    /// River cells nothing flows into, plus every lake outlet, in cell order.
    pub(super) fn sources(&self, in_river_count: &[u8]) -> Vec<usize> {
        let mut sources: Vec<usize> = Vec::new();
        for (c, &inflows) in in_river_count.iter().enumerate() {
            // Always spawn explicit `source_lake_wid` outflows even when a side tributary enters `out_cell`!
            if self.is_river(c) && (inflows == 0 || self.lake_outlet_wid.contains_key(&c)) {
                sources.push(c);
            }
        }
        sources
    }
}
