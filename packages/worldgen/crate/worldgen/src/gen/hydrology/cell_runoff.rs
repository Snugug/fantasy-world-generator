//! Port of packages/generator/src/hydrology/cell-runoff.ts.

use super::extract_lake_contours::extract_lake_contours;
use super::major_basins::HydrologyMajorBasins;
use super::sanitize_river_polyline::is_dry_land_at_float32;
use crate::core::{River, Waterbody, WaterbodyKind, WorldState};
use crate::gen::spline::Point2D;
use crate::gen::terrain_ground::TerrainGround;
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
    pub rivers: Vec<River>,
    pub sources: Vec<usize>,
    /// Authoritative river ID owning each dry cell (`0` = unowned), committed ONLY after acceptance.
    pub cell_owner_river_id: Vec<u32>,
}

/// Part of `generateHydrology`: `downhill`, `areaScale`, `cellRunoff`, `DrainItem`, `drainOrder`, `lakeInflow` and what goes with them.
pub fn hydrology_cell_runoff(state: &mut WorldState, mb: &mut HydrologyMajorBasins) -> HydrologyCellRunoff {
    let n = mb.n;
    let filled = &mb.filled;
    let flood_parent = &mb.flood_parent;
    let flux_threshold = min(26.0, max(11.5, 13.5 * pow(n as f64 / 4000.0, -0.10)));
    let mut downhill = vec![-1i32; n];
    let mut lake_outflowing = vec![false; mb.lake_records.len() + 1];
    let mut lake_outlet_start_pt: FxHashMap<usize, Point2D> = FxHashMap::default();
    let mut lake_outlet_wid: FxHashMap<usize, i32> = FxHashMap::default();
    {
        let WorldState { mesh, cells, .. } = state;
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
    let mut lake_trib_inflow = vec![0f64; mb.lake_records.len() + 1];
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
                        let q = cells.runoff_flux[c] as f64;
                        lake_inflow[dst_wid as usize] += q;
                        lake_trib_inflow[dst_wid as usize] += q;
                    }
                }
            }
            DrainItem::Lake { lake: li, .. } => {
                let lake = &mut mb.lake_records[li];
                let wid = lake.wid as usize;
                let mut temp_sum = 0.0;
                for &lc in &lake.cell_ids {
                    // Direct precipitation on open water (discounted vs runoff since evaporation acts on full surface).
                    lake_inflow[wid] += cell_runoff(cells.precip_mm[lc]) * 0.72;
                    temp_sum += cells.temp_mean_c[lc] as f64;
                }
                let mean_temp = temp_sum / max(1.0, lake.cell_ids.len() as f64);
                // Realistic open-water Penman-style evaporation so zero-catchment puddles do not emit major rivers.
                let evap_per_cell = max(0.55, (16.0 + max(0.0, mean_temp)) * 0.34) * area_scale;
                let total_evap = lake.cell_ids.len() as f64 * evap_per_cell;
                let inflow = lake_inflow[wid];
                let trib_in = lake_trib_inflow[wid];

                for &lc in &lake.cell_ids {
                    cells.runoff_flux[lc] = inflow as f32;
                }

                let net_outflow = inflow - total_evap;
                let out_cell_opt = if lake.pour_exterior_cell >= 0 {
                    Some(lake.pour_exterior_cell as usize)
                } else {
                    None
                };
                if let Some(oc) = out_cell_opt {
                    let ow = cells.waterbody_id[oc];
                    if ow >= 1 && net_outflow > 0.0 {
                        lake_inflow[ow as usize] += net_outflow;
                        lake_trib_inflow[ow as usize] += net_outflow;
                    }
                }
                let valid_dry_outlet = out_cell_opt.is_some_and(|oc| {
                    cells.waterbody_id[oc] == -1
                        && (cells.elevation_meters[oc] as f64) >= 0.0
                        && !lake_outlet_wid.contains_key(&oc)
                });

                if net_outflow < flux_threshold * 0.45 || !valid_dry_outlet || trib_in < flux_threshold * 0.28 {
                    lake.kind = WaterbodyKind::SaltwaterLake;
                } else {
                    lake.kind = WaterbodyKind::FreshwaterLake;
                    let out_cell = out_cell_opt.unwrap();
                    cells.runoff_flux[out_cell] = (cells.runoff_flux[out_cell] as f64 + net_outflow) as f32;
                    lake_outlet_wid.insert(out_cell, lake.wid);
                    lake_outflowing[wid] = true;
                    if lake.pour_lake_cell >= 0 {
                        if let Some(sill_edge) = get_shared_voronoi_edge(mesh, lake.pour_lake_cell as usize, out_cell) {
                            let cand_lon = sill_edge.midpoint[0] * 0.88 + mesh.cell_lon[out_cell] as f64 * 0.12;
                            let cand_lat = sill_edge.midpoint[1] * 0.88 + mesh.cell_lat[out_cell] as f64 * 0.12;
                            if is_dry_land_at_float32(mesh, cells, cand_lon, cand_lat, out_cell) {
                                lake_outlet_start_pt.insert(out_cell, [cand_lon, cand_lat]);
                            }
                        }
                    }
                }
            }
        }
    }
    }
    let tg_lakes = TerrainGround::new();
    for lake in &mb.lake_records {
        let wid = lake.wid;
        let rings = extract_lake_contours(state, &tg_lakes, lake, mb.hydro_seed);
        mb.waterbodies.push(Waterbody {
            id: wid as u32,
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
    let WorldState { mesh, cells, rivers: state_rivers, .. } = state;
    // 5. Extract meandering river polylines strictly on dry land.
    //    Allow lake-feeding tributaries (`hops >= 1`) and guarantee every outflowing freshwater lake
    //    receives at least its strongest catchment feeder river.
    let lake_inflow_threshold = flux_threshold * 0.36;
    let mut drains_to_lake = vec![false; n];
    let mut best_feeder_by_lake: Vec<Option<(usize, f64)>> = vec![None; mb.lake_records.len() + 1];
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
    // Guarantee every outflowing freshwater lake has at least one visible feeder headwater chain.
    let mut forced_feeder = vec![false; n];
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
    let cell_is_river = |c: usize| -> bool {
        if cells.waterbody_id[c] != -1 || (cells.elevation_meters[c] as f64) < 0.0 {
            return false;
        }
        let q = cells.runoff_flux[c] as f64;
        if lake_outlet_wid.contains_key(&c) {
            return true;
        }
        forced_feeder[c] || q >= flux_threshold || (drains_to_lake[c] && q >= lake_inflow_threshold)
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
        // Always spawn explicit `source_lake_wid` outflows even when a side tributary enters `out_cell`!
        if cell_is_river(c) && (in_river_count[c] == 0 || lake_outlet_wid.contains_key(&c)) {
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
        rivers,
        sources,
        cell_owner_river_id: vec![0u32; n],
    }
}
