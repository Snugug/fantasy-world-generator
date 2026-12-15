//! Geomorphic enclosure and catchment-viability lake selection from Priority-Flood depressions.

use super::major_basins::BasinComponent;
use crate::core::{MeshGraph, WorldCells, WorldMeta};

/// Selects physically enclosed, hydrologically viable lakes from Priority-Flood depressions
/// (no resolution-dependent `count <= 24` patch; strictly rejects map-frame boundary depressions).
pub fn select_geomorphic_lakes(
    meta: &WorldMeta,
    mesh: &MeshGraph,
    cells: &WorldCells,
    filled: &[f64],
    flood_parent: &[i32],
    basins: &[BasinComponent],
    max_lakes: usize,
) -> Vec<usize> {
    let n = mesh.cell_count as usize;
    let b = &meta.bounds;
    let mut order_desc: Vec<usize> = (0..n).filter(|&c| cells.waterbody_id[c] != 0).collect();
    order_desc.sort_by(|&a, &b| filled[b].total_cmp(&filled[a]));
    let mut upstream_cells = vec![1.0_f64; n];
    for &c in &order_desc {
        let p = flood_parent[c];
        if p >= 0 && cells.waterbody_id[p as usize] != 0 {
            upstream_cells[p as usize] += upstream_cells[c];
        }
    }
    let m_lat = meta.planet_radius_meters * std::f64::consts::PI / 180.0;
    let mid_lat = (b.min_lat + b.max_lat) * 0.5;
    let total_km2 = ((b.max_lon - b.min_lon)
        * m_lat
        * (mid_lat * std::f64::consts::PI / 180.0).cos().max(0.2)
        * (b.max_lat - b.min_lat)
        * m_lat)
        / 1e6;
    let cell_area_km2 = (total_km2 / (n.max(1) as f64)).max(1.0);
    let land_cells = (0..n).filter(|&c| cells.waterbody_id[c] != 0).count().max(1);
    let max_lake_area_km2 = (0.012 * (land_cells as f64 * cell_area_km2)).clamp(450.0, 18_000.0);

    let mut major: Vec<(usize, f64)> = Vec::new();
    for (i, basin) in basins.iter().enumerate() {
        let count = basin.cell_ids.len();
        if count < 3 || basin.cell_ids.iter().any(|&c| mesh.cell_boundary_flags[c] == 1) {
            continue;
        }
        let area_km2 = count as f64 * cell_area_km2;
        if area_km2 > max_lake_area_km2 {
            continue;
        }
        let mean_depth = basin
            .cell_ids
            .iter()
            .map(|&c| (filled[c] - cells.elevation_meters[c] as f64).max(0.0))
            .sum::<f64>()
            / count as f64;
        let eq_diam_m = 2.0 * (area_km2 * 1e6 / std::f64::consts::PI).sqrt().max(1000.0);
        let enclosure = basin.max_depth / eq_diam_m;
        if enclosure < 0.00055 || basin.max_depth < 14.0 || mean_depth < 5.5 {
            continue;
        }
        let max_up = basin.cell_ids.iter().map(|&c| upstream_cells[c]).fold(0.0_f64, f64::max);
        let catchment_km2 = max_up * cell_area_km2;
        let is_cirque = basin.surface_elev >= 900.0 && basin.max_depth >= 24.0 && area_km2 <= 500.0;
        let mean_precip = basin.cell_ids.iter().map(|&c| cells.precip_mm[c] as f64).sum::<f64>() / (count as f64);
        let is_arid_basin = catchment_km2 >= 1.5 * area_km2 && mean_precip < 420.0;
        if catchment_km2 < 2.2 * area_km2 && !is_cirque && !is_arid_basin {
            continue;
        }
        let elev_pref = if basin.surface_elev < 1200.0 { 1.3 } else { 0.9 };
        let catch_bonus = (catchment_km2 / area_km2.max(1.0)).clamp(1.0, 12.0).sqrt();
        let score = (enclosure * 1000.0).sqrt() * basin.max_depth.sqrt() * catch_bonus * elev_pref;
        major.push((i, score));
    }
    major.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    major.truncate(max_lakes);
    major.into_iter().map(|(i, _)| i).collect()
}
