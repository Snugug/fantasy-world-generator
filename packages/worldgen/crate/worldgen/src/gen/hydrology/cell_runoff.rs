//! Port of packages/generator/src/hydrology/cell-runoff.ts.

use super::extract_contour_polygons::extract_contour_polygons;
use super::major_basins::HydrologyMajorBasins;
use super::sanitize_river_polyline::is_dry_land_at_float32;
use crate::core::{derive_seed, River, Waterbody, WaterbodyKind, WorldState};
use crate::gen::spline::Point2D;
use crate::gen::voronoi_geom::get_shared_voronoi_edge;
use fmg_js::math::{hypot2, pow};
use fmg_js::sort::sort_by;
use fmg_js::sort::v8_sort_copy;
use fmg_js::{max, min};
use rustc_hash::FxHashMap;

/// `DrainItem`: a dry-land cell or a lake (by index into `lakeRecords`), with its sort key.
#[derive(Clone, Copy, Debug)]
pub enum DrainItem {
    Cell { id: usize, key: f64 },
    Lake { lake: usize, key: f64 },
}

impl DrainItem {
    #[inline]
    fn key(&self) -> f64 {
        match *self {
            DrainItem::Cell { key, .. } | DrainItem::Lake { key, .. } => key,
        }
    }
}

pub struct HydrologyCellRunoff {
    pub downhill: Vec<i32>,
    pub in_river_count: Vec<u8>,
    pub lake_outlet_start_pt: FxHashMap<usize, Point2D>,
    pub lake_outlet_wid: FxHashMap<usize, i32>,
    pub next_river_id: u32,
    pub previously_visited: Vec<u8>,
    pub rivers: Vec<River>,
    pub sources: Vec<usize>,
    pub visited_river_cell: Vec<u8>,
}

/// Part of `generateHydrology`: `downhill`, `areaScale`, `cellRunoff`, `DrainItem`, `drainOrder`, `lakeInflow` and what goes with them.
pub fn hydrology_cell_runoff(state: &mut WorldState, mb: &mut HydrologyMajorBasins) -> HydrologyCellRunoff {
    let WorldState { meta, mesh, cells, rivers: state_rivers, .. } = state;
    let n = mb.n;
    let filled = &mb.filled;
    let flood_parent = &mb.flood_parent;
    // Find true lowest spill sill `(pourLakeCell, pourExteriorCell)` for each lake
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
    // 4. Steepest-gradient downhill routing & lake water balance
    let mut downhill = vec![-1i32; n];
    for c in 0..n {
        if cells.waterbody_id[c] != -1 {
            continue;
        }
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
                let d = max(1e-5, hypot2(mesh.cell_lon[nb] as f64 - lon_c, mesh.cell_lat[nb] as f64 - lat_c));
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
        downhill[c] = best_nb as i32;
    }
    let area_scale = 4000.0 / max(400.0, n as f64);
    let cell_runoff = |precip: f32| -> f64 { max(0.06, precip as f64 * 0.0048 * area_scale) };
    let mut drain_order: Vec<DrainItem> = Vec::new();
    for c in 0..n {
        if cells.waterbody_id[c] == -1 {
            drain_order.push(DrainItem::Cell { id: c, key: filled[c] });
        }
    }
    for (li, lake) in mb.lake_records.iter().enumerate() {
        drain_order.push(DrainItem::Lake { lake: li, key: lake.min_filled });
    }
    sort_by(&mut drain_order, |a, b| b.key() - a.key());
    let mut lake_inflow = vec![0f64; mb.lake_records.len() + 1];
    let mut lake_outlet_start_pt: FxHashMap<usize, Point2D> = FxHashMap::default();
    let mut lake_outlet_wid: FxHashMap<usize, i32> = FxHashMap::default();
    for item in &drain_order {
        match *item {
            DrainItem::Cell { id: c, .. } => {
                cells.runoff_flux[c] = (cells.runoff_flux[c] as f64 + cell_runoff(cells.precip_mm[c])) as f32;
                let dst = downhill[c];
                if dst >= 0 {
                    let dst = dst as usize;
                    let dst_wid = cells.waterbody_id[dst];
                    if dst_wid == -1 {
                        cells.runoff_flux[dst] = (cells.runoff_flux[dst] as f64 + cells.runoff_flux[c] as f64) as f32;
                    } else if dst_wid >= 1 {
                        lake_inflow[dst_wid as usize] += cells.runoff_flux[c] as f64;
                    }
                }
            }
            DrainItem::Lake { lake: li, .. } => {
                let lake = &mut mb.lake_records[li];
                let wid = lake.wid as usize;
                let mut temp_sum = 0.0;
                for &lc in &lake.cell_ids {
                    lake_inflow[wid] += cell_runoff(cells.precip_mm[lc]);
                    temp_sum += cells.temp_mean_c[lc] as f64;
                }
                let mean_temp = temp_sum / max(1.0, lake.cell_ids.len() as f64);
                let evap_per_cell = max(0.32, (15.0 + max(0.0, mean_temp)) * 0.22) * area_scale;
                let total_evap = lake.cell_ids.len() as f64 * evap_per_cell;
                let inflow = lake_inflow[wid];

                for &lc in &lake.cell_ids {
                    cells.runoff_flux[lc] = inflow as f32;
                }

                if inflow <= total_evap || lake.pour_exterior_cell < 0 {
                    lake.kind = WaterbodyKind::SaltwaterLake;
                } else {
                    lake.kind = WaterbodyKind::FreshwaterLake;
                    let net_outflow = inflow - total_evap;
                    let out_cell = lake.pour_exterior_cell as usize;
                    let out_wid = cells.waterbody_id[out_cell];
                    if out_wid == -1 {
                        cells.runoff_flux[out_cell] = (cells.runoff_flux[out_cell] as f64 + net_outflow) as f32;
                        lake_outlet_wid.insert(out_cell, lake.wid);
                        if lake.pour_lake_cell >= 0 {
                            if let Some(sill_edge) = get_shared_voronoi_edge(mesh, lake.pour_lake_cell as usize, out_cell) {
                                let cand_lon = sill_edge.midpoint[0] * 0.88 + mesh.cell_lon[out_cell] as f64 * 0.12;
                                let cand_lat = sill_edge.midpoint[1] * 0.88 + mesh.cell_lat[out_cell] as f64 * 0.12;
                                if is_dry_land_at_float32(mesh, cells, cand_lon, cand_lat, out_cell) {
                                    lake_outlet_start_pt.insert(out_cell, [cand_lon, cand_lat]);
                                }
                            }
                        }
                    } else if out_wid >= 1 {
                        lake_inflow[out_wid as usize] += net_outflow;
                    }
                }
            }
        }
    }
    for lake in &mb.lake_records {
        let wid = lake.wid;
        let wb = &cells.waterbody_id;
        mb.waterbodies.push(Waterbody {
            id: wid as u32,
            kind: lake.kind,
            surface_elevation_meters: lake.surface_elev,
            polygon_rings: extract_contour_polygons(
                meta,
                mesh,
                |id| wb[id] == wid,
                derive_seed(mb.hydro_seed as f64, &format!("lake:{wid}")),
            ),
        });
    }
    // 5. Extract meandering Catmull-Rom spline river polylines strictly on dry land.
    //    Allow lake-feeding tributaries to spawn at a lower threshold (`0.42 * flux_threshold`) so
    //    real drainage-basin lakes visibly receive inflow rivers, while keeping normal outflow
    //    thresholds (`0.88 * flux_threshold`) so closed/low-runoff lakes don't all force an outlet.
    let flux_threshold = min(26.0, max(11.5, 13.5 * pow(n as f64 / 4000.0, -0.10)));
    let lake_inflow_threshold = flux_threshold * 0.42;
    let mut drains_to_lake = vec![false; n];
    for c in 0..n {
        if cells.waterbody_id[c] != -1
            || (cells.elevation_meters[c] as f64) < 0.0
            || (cells.runoff_flux[c] as f64) < lake_inflow_threshold
        {
            continue;
        }
        let mut cur = downhill[c];
        let mut hops = 0usize;
        while cur >= 0 && hops < 24 {
            let u = cur as usize;
            let wid = cells.waterbody_id[u];
            if wid >= 1 {
                if hops >= 2 {
                    drains_to_lake[c] = true;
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
    let cell_is_river = |c: usize| -> bool {
        if cells.waterbody_id[c] != -1 || (cells.elevation_meters[c] as f64) < 0.0 {
            return false;
        }
        let q = cells.runoff_flux[c] as f64;
        if lake_outlet_wid.contains_key(&c) {
            return q >= flux_threshold * 0.88;
        }
        q >= flux_threshold || (drains_to_lake[c] && q >= lake_inflow_threshold)
    };
    let mut in_river_count = vec![0u8; n];
    for c in 0..n {
        if !cell_is_river(c) {
            continue;
        }
        let dst = downhill[c];
        if dst >= 0 {
            let dst = dst as usize;
            if cell_is_river(dst) {
                in_river_count[dst] = min(255.0, in_river_count[dst] as f64 + 1.0) as u8;
            }
        }
    }
    let mut sources: Vec<usize> = Vec::new();
    for c in 0..n {
        if cell_is_river(c) && in_river_count[c] == 0 {
            sources.push(c);
        }
    }
    v8_sort_copy(&mut sources, |a, b| filled[b] - filled[a]);
    let rivers: Vec<River> = state_rivers.iter().filter(|r| r.pinned).cloned().collect();
    let next_river_id = rivers.iter().fold(0.0, |m, r| max(m, r.id as f64)) as u32 + 1;
    HydrologyCellRunoff {
        downhill,
        in_river_count,
        lake_outlet_start_pt,
        lake_outlet_wid,
        next_river_id,
        previously_visited: vec![0u8; n],
        rivers,
        sources,
        visited_river_cell: vec![0u8; n],
    }
}
