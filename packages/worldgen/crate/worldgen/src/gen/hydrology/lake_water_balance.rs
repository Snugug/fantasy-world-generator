//! Steepest-descent routing of runoff and the lake water balance that decides which lakes overflow.

use super::drain_order::{drain_order, DrainItem};
use super::major_basins::{HydrologyMajorBasins, LakeRecord};
use super::sanitize_river_polyline::is_dry_land_at_float32;
use crate::core::{MeshGraph, WaterbodyKind, WorldCells};
use crate::gen::spline::Point2D;
use crate::gen::voronoi_geom::get_shared_voronoi_edge;

use rustc_hash::FxHashMap;

/// Which lakes overflow, and the dry cell (and start point) each one spills onto.
pub(super) struct LakeOutlets {
    pub outflowing: Vec<bool>,
    pub start_pt: FxHashMap<usize, Point2D>,
    pub wid: FxHashMap<usize, i32>,
}

/// Find true lowest spill sill `(pourLakeCell, pourExteriorCell)` for each lake.
pub(super) fn find_lake_spill_sills(mesh: &MeshGraph, cells: &WorldCells, mb: &mut HydrologyMajorBasins) {
    let filled = &mb.filled;
    let flood_parent = &mb.flood_parent;
    for lake in mb.lake_records.iter_mut() {
        let mut best_ext_elev = f64::INFINITY;
        let mut best_lake_c: i64 = -1;
        let mut best_ext_c: i64 = -1;
        for &lc in &lake.cell_ids {
            let s = mesh.cell_neighbor_offsets[lc] as usize;
            let e = mesh.cell_neighbor_offsets[lc + 1] as usize;
            for i in s..e {
                let nb = mesh.cell_neighbor_ids[i] as usize;
                if cells.waterbody_id[nb] == lake.wid {
                    continue;
                }
                if !get_shared_voronoi_edge(mesh, lc, nb).is_some() {
                    continue;
                }
                let cand_elev = filled[nb] - (if flood_parent[lc] == nb as i32 { 1e-3 } else { 0.0 });
                if cand_elev < best_ext_elev {
                    best_ext_elev = cand_elev;
                    best_lake_c = lc as i64;
                    best_ext_c = nb as i64;
                }
            }
        }
        lake.pour_lake_cell = best_lake_c;
        lake.pour_exterior_cell = best_ext_c;
    }
}

/// Steepest-gradient downhill neighbour of every dry cell (`-1` where there is none).
/// On `boundary_open` templates, dry map-frame cells (`cell_boundary_flags == 1`) may still drain
/// into adjacent ocean/lakes or inward into lower interior land, but never sideways into another
/// dry map-frame cell (preventing synthetic map-border "gutter rivers").
pub(super) fn steepest_downhill(
    mesh: &MeshGraph,
    cells: &WorldCells,
    mb: &HydrologyMajorBasins,
    boundary_open: bool,
) -> Vec<i32> {
    let mut downhill = vec![-1i32; mb.n];
    for c in 0..mb.n {
        if cells.waterbody_id[c] != -1 {
            continue;
        }
        let block_frame_gutter = boundary_open && mesh.cell_boundary_flags[c] == 1;
        downhill[c] = steepest_downhill_neighbor(mesh, cells, &mb.filled, &mb.flood_parent, c, block_frame_gutter) as i32;
    }
    downhill
}

/// The neighbour of `c` down the steepest filled-surface slope, falling back to its flood parent
/// and then to its lowest neighbour. When `block_frame_gutter` is set (dry map-frame cell on an
/// open-boundary template) and the true steepest downhill neighbour is another dry map-frame cell,
/// returns `-1` so runoff exits cleanly off the open map frame instead of turning 90° along the
/// rectangular border or bouncing back inland.
fn steepest_downhill_neighbor(
    mesh: &MeshGraph,
    cells: &WorldCells,
    filled: &[f64],
    flood_parent: &[i32],
    c: usize,
    block_frame_gutter: bool,
) -> i64 {
    let h_c = filled[c];
    let lon_c = mesh.cell_lon[c] as f64;
    let lat_c = mesh.cell_lat[c] as f64;
    let s = mesh.cell_neighbor_offsets[c] as usize;
    let e = mesh.cell_neighbor_offsets[c + 1] as usize;
    let mut best_nb: i64 = -1;
    let mut best_slope = -1.0;

    for i in s..e {
        let nb = mesh.cell_neighbor_ids[i] as usize;
        if filled[nb] < h_c && get_shared_voronoi_edge(mesh, c, nb).is_some() {
            let drop = h_c - filled[nb];
            let d = f64::max(1e-5, crate::math::len2(mesh.cell_lon[nb] as f64 - lon_c, mesh.cell_lat[nb] as f64 - lat_c));
            let slope = drop / d;
            if slope > best_slope {
                best_slope = slope;
                best_nb = nb as i64;
            }
        }
    }
    if best_nb < 0 {
        let fp = flood_parent[c];
        if fp >= 0 && filled[fp as usize] < h_c {
            best_nb = fp as i64;
        } else {
            let mut best_h = h_c;
            for i in s..e {
                let nb = mesh.cell_neighbor_ids[i] as usize;
                if filled[nb] < best_h {
                    best_h = filled[nb];
                    best_nb = nb as i64;
                }
            }
        }
    }
    if block_frame_gutter && best_nb >= 0 {
        let nb = best_nb as usize;
        if mesh.cell_boundary_flags[nb] == 1 && cells.waterbody_id[nb] == -1 {
            return -1;
        }
    }
    best_nb
}

/// Runoff being passed down the drain order, with each lake's running inflow.
struct RunoffRouting<'a> {
    mesh: &'a MeshGraph,
    cells: &'a mut WorldCells,
    downhill: &'a [i32],
    flux_threshold: f64,
    area_scale: f64,
    lake_inflow: Vec<f64>,
    lake_trib_inflow: Vec<f64>,
    outlets: LakeOutlets,
}

impl RunoffRouting<'_> {
    /// Runoff one cell generates from its precipitation.
    fn cell_runoff(&self, precip: f32) -> f64 {
        f64::max(0.06, precip as f64 * 0.0048 * self.area_scale)
    }

    /// Adds a dry cell's own runoff and hands its total to the cell or lake below it.
    fn drain_cell(&mut self, c: usize) {
        let own_runoff = self.cell_runoff(self.cells.precip_mm[c]);
        let cells = &mut *self.cells;
        cells.runoff_flux[c] = (cells.runoff_flux[c] as f64 + own_runoff) as f32;
        let dst = self.downhill[c];
        if dst >= 0 {
            let dst = dst as usize;
            let dst_wid = cells.waterbody_id[dst];
            if dst_wid == -1 {
                cells.runoff_flux[dst] = (cells.runoff_flux[dst] as f64 + cells.runoff_flux[c] as f64) as f32;
            } else if dst_wid >= 1 {
                let q = cells.runoff_flux[c] as f64;
                self.lake_inflow[dst_wid as usize] += q;
                self.lake_trib_inflow[dst_wid as usize] += q;
            }
        }
    }

    /// Balances a lake's inflow against evaporation and decides whether it overflows (freshwater)
    /// or stays closed (saltwater).
    fn settle_lake(&mut self, lake: &mut LakeRecord) {
        let wid = lake.wid as usize;
        let mut temp_sum = 0.0;
        for &lc in &lake.cell_ids {
            // Direct precipitation on open water (discounted vs runoff since evaporation acts on full surface).
            self.lake_inflow[wid] += self.cell_runoff(self.cells.precip_mm[lc]) * 0.72;
            temp_sum += self.cells.temp_mean_c[lc] as f64;
        }
        let mean_temp = temp_sum / f64::max(1.0, lake.cell_ids.len() as f64);
        // Realistic open-water Penman-style evaporation so zero-catchment puddles do not emit major rivers.
        let evap_per_cell = f64::max(0.55, (16.0 + f64::max(0.0, mean_temp)) * 0.34) * self.area_scale;
        let total_evap = lake.cell_ids.len() as f64 * evap_per_cell;
        let inflow = self.lake_inflow[wid];
        let trib_in = self.lake_trib_inflow[wid];

        for &lc in &lake.cell_ids {
            self.cells.runoff_flux[lc] = inflow as f32;
        }

        let net_outflow = inflow - total_evap;
        let out_cell_opt = if lake.pour_exterior_cell >= 0 {
            Some(lake.pour_exterior_cell as usize)
        } else {
            None
        };
        if let Some(oc) = out_cell_opt {
            let ow = self.cells.waterbody_id[oc];
            if ow >= 1 && net_outflow > 0.0 {
                self.lake_inflow[ow as usize] += net_outflow;
                self.lake_trib_inflow[ow as usize] += net_outflow;
            }
        }
        let valid_dry_outlet = out_cell_opt.is_some_and(|oc| {
            self.cells.waterbody_id[oc] == -1
                && (self.cells.elevation_meters[oc] as f64) >= 0.0
                && !self.outlets.wid.contains_key(&oc)
        });

        if net_outflow < self.flux_threshold * 0.45 || !valid_dry_outlet || trib_in < self.flux_threshold * 0.28 {
            lake.kind = WaterbodyKind::SaltwaterLake;
        } else {
            lake.kind = WaterbodyKind::FreshwaterLake;
            self.open_lake_outlet(lake, out_cell_opt.unwrap(), net_outflow);
        }
    }

    /// Spills a freshwater lake's net outflow onto its dry outlet cell and records where the
    /// outflowing river starts.
    fn open_lake_outlet(&mut self, lake: &LakeRecord, out_cell: usize, net_outflow: f64) {
        let (mesh, cells) = (self.mesh, &mut *self.cells);
        cells.runoff_flux[out_cell] = (cells.runoff_flux[out_cell] as f64 + net_outflow) as f32;
        self.outlets.wid.insert(out_cell, lake.wid);
        self.outlets.outflowing[lake.wid as usize] = true;
        if lake.pour_lake_cell >= 0 {
            if let Some(sill_edge) = get_shared_voronoi_edge(mesh, lake.pour_lake_cell as usize, out_cell) {
                let cand_lon = sill_edge.midpoint[0] * 0.88 + mesh.cell_lon[out_cell] as f64 * 0.12;
                let cand_lat = sill_edge.midpoint[1] * 0.88 + mesh.cell_lat[out_cell] as f64 * 0.12;
                if is_dry_land_at_float32(mesh, cells, cand_lon, cand_lat, out_cell) {
                    self.outlets.start_pt.insert(out_cell, [cand_lon, cand_lat]);
                }
            }
        }
    }
}

/// Accumulates runoff down the drain order and through the lakes, setting each lake's kind.
pub(super) fn route_runoff(
    mesh: &MeshGraph,
    cells: &mut WorldCells,
    mb: &mut HydrologyMajorBasins,
    downhill: &[i32],
    flux_threshold: f64,
) -> LakeOutlets {
    let lake_slots = mb.lake_records.len() + 1;
    let area_scale = 4000.0 / f64::max(400.0, mb.n as f64);
    let drain_order = drain_order(cells, mb);
    let mut routing = RunoffRouting {
        mesh,
        cells,
        downhill,
        flux_threshold,
        area_scale,
        lake_inflow: vec![0f64; lake_slots],
        lake_trib_inflow: vec![0f64; lake_slots],
        outlets: LakeOutlets {
            outflowing: vec![false; lake_slots],
            start_pt: FxHashMap::default(),
            wid: FxHashMap::default(),
        },
    };
    for item in &drain_order {
        match *item {
            DrainItem::Cell { id: c, .. } => routing.drain_cell(c),
            DrainItem::Lake { lake: li, .. } => routing.settle_lake(&mut mb.lake_records[li]),
        }
    }
    routing.outlets
}
