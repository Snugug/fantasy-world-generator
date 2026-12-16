//! Port of packages/generator/src/polities/resolve-settlement-anchor.ts.

use super::rendered_dry_land::{bisect_inland_from_shore, near_any_waterfall};
pub use super::rendered_dry_land::is_on_rendered_dry_land;
use crate::core::{Biome, PolityRegime, WorldState, BIOMES, DEFAULT_MAP_WIDTH_KM};
use crate::gen::cultures::count_adjacent_ocean_cells;
use crate::gen::voronoi_geom::{find_nearest_cell, get_shared_voronoi_edge};

use rustc_hash::FxHashMap;

/// `PALETTE`.
pub const PALETTE: [&str; 10] = [
    "#c94a4a", "#3b7ea1", "#4c9a65", "#c88a32", "#7e57c2", "#b85d8e", "#2f9e95", "#8d6e63", "#5c6bc0", "#9ccc65",
];

/// `REGIMES`.
pub const REGIMES: [PolityRegime; 7] = [
    PolityRegime::Monarchy,
    PolityRegime::Republic,
    PolityRegime::Oligarchy,
    PolityRegime::Theocracy,
    PolityRegime::Magocracy,
    PolityRegime::Stratocracy,
    PolityRegime::Confederation,
];

/// `isCoastalLandCell`.
pub fn is_coastal_land_cell(state: &WorldState, c: usize) -> bool {
    count_adjacent_ocean_cells(state, c) > 0
}

/// `resolveSettlementAnchor`.
pub fn resolve_settlement_anchor(state: &WorldState, c: usize, river_mouth_by_cell: &FxHashMap<usize, [f64; 2]>) -> [f64; 2] {
    let mesh = &state.mesh;
    let cells = &state.cells;
    let cx = mesh.cell_lon[c] as f64;
    let cy = mesh.cell_lat[c] as f64;
    let m_per_deg_lat = state.meta.planet_radius_meters * std::f64::consts::PI / 180.0;
    let m_per_deg_lon = m_per_deg_lat * (cy * std::f64::consts::PI / 180.0).cos().max(0.15);

    // Helper: cell `c` or an immediate 1-ring dry Voronoi neighbor (so rivers hugging cell borders
    // never strand river-valley settlements 500 m – 1.5 km off the bank!).
    let s_nb = mesh.cell_neighbor_offsets[c] as usize;
    let e_nb = mesh.cell_neighbor_offsets[c + 1] as usize;
    let in_c_or_1ring = |cid: usize| -> bool {
        if cid == c {
            return true;
        }
        (s_nb..e_nb).any(|i| mesh.cell_neighbor_ids[i] as usize == cid && cells.waterbody_id[cid] == -1)
    };

    if !is_coastal_land_cell(state, c) {
        let mut best_rv: Option<(f64, f64, f64, f64, f64, f64, usize)> = None;
        for rv in &state.rivers {
            let vc = rv.coordinates.len() >> 1;
            if vc < 4 {
                continue;
            }
            for vi in 0..vc {
                let rx = rv.coordinates[vi * 2] as f64;
                let ry = rv.coordinates[vi * 2 + 1] as f64;
                let d = crate::math::len2((rx - cx) * m_per_deg_lon, (ry - cy) * m_per_deg_lat);
                if d > 11_000.0 || best_rv.is_some_and(|(bd, ..)| d >= bd) {
                    continue;
                }
                let near_c = find_nearest_cell(mesh, rx, ry, c as f64);
                if !in_c_or_1ring(near_c) {
                    continue;
                }
                if near_c != c && d > 4_800.0 {
                    continue;
                }
                if near_any_waterfall(state, rx, ry, m_per_deg_lon, m_per_deg_lat) {
                    continue;
                }
                let p_prev = vi.saturating_sub(1);
                let p_next = (vi + 1).min(vc - 1);
                let tx = (rv.coordinates[p_next * 2] as f64 - rv.coordinates[p_prev * 2] as f64) * m_per_deg_lon;
                let ty = (rv.coordinates[p_next * 2 + 1] as f64 - rv.coordinates[p_prev * 2 + 1] as f64) * m_per_deg_lat;
                let hw = rv
                    .width_meters_at_vertex
                    .as_ref()
                    .and_then(|w| w.get(vi).copied())
                    .map_or(28.0, |w| (w as f64) * 0.5);
                best_rv = Some((d, rx, ry, tx, ty, hw, vi));
            }
        }
        if let Some((_, rx, ry, tx, ty, hw, vi)) = best_rv {
            let tl = crate::math::len2(tx, ty).max(1.0);
            let ux = tx / tl;
            let uy = ty / tl;
            let nx = -uy;
            let ny = ux;
            // Varied terrain/hash spring anchoring (civic springhead 60-180 m OR downstream terrace 550-1400 m).
            let h = ((c as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15) >> 32) as f64 / (u32::MAX as f64);
            let h2 = ((c as u64).wrapping_mul(0xBF58_476D_1CE4_E5B9) >> 32) as f64 / (u32::MAX as f64);
            let (down_shift, setback_base) = if vi <= 1 {
                if h < 0.52 {
                    (55.0 + h2 * 95.0, 50.0 + h * 75.0)
                } else {
                    (560.0 + h2 * 780.0, 85.0 + h * 95.0)
                }
            } else {
                (0.0, (hw * 0.25 + 80.0).clamp(75.0, 155.0))
            };
            let side_dir = if (cx - rx) * m_per_deg_lon * nx + (cy - ry) * m_per_deg_lat * ny >= 0.0 { 1.0 } else { -1.0 };
            for sgn in [side_dir, -side_dir] {
                // Probe outward from real half-width `hw` until strictly on rendered dry land,
                // then step `setback_base` inland onto solid riverbank ground.
                let mut dry_edge = hw;
                let max_probe = (hw * 2.5 + 320.0).clamp(180.0, 2200.0);
                let mut found_edge = false;
                let mut probe = hw.max(12.0);
                while probe <= max_probe {
                    let px = rx + (ux * down_shift + nx * sgn * probe) / m_per_deg_lon;
                    let py = ry + (uy * down_shift + ny * sgn * probe) / m_per_deg_lat;
                    if is_on_rendered_dry_land(state, px, py) {
                        dry_edge = probe;
                        found_edge = true;
                        break;
                    }
                    probe += 24.0;
                }
                if !found_edge {
                    continue;
                }
                for extra in [setback_base, setback_base + 70.0, setback_base + 150.0] {
                    let off = dry_edge + extra;
                    let lx = (rx + (ux * down_shift + nx * sgn * off) / m_per_deg_lon) as f32 as f64;
                    let ly = (ry + (uy * down_shift + ny * sgn * off) / m_per_deg_lat) as f32 as f64;
                    if in_c_or_1ring(find_nearest_cell(mesh, lx, ly, c as f64))
                        && is_on_rendered_dry_land(state, lx, ly)
                        && !near_any_waterfall(state, lx, ly, m_per_deg_lon, m_per_deg_lat)
                    {
                        return [lx, ly];
                    }
                }
            }
        }
        return [cx, cy];
    }

    // 1. Coastal river-mouth port: place 120–240 m inland from the exact rendered dry bank/coastline!
    if let Some(&mouth) = river_mouth_by_cell.get(&c) {
        if let Some(pt) = bisect_inland_from_shore(state, cx, cy, mouth, 175.0, m_per_deg_lon, m_per_deg_lat) {
            return pt;
        }
    }

    // 2. Haven / coastal shoreline snap via exact dry-land bisection (160–220 m inland from coast).
    let mut best_target: Option<[f64; 2]> = None;
    let mut best_haven_score = f64::NEG_INFINITY;
    for i in s_nb..e_nb {
        let nb = mesh.cell_neighbor_ids[i] as usize;
        if cells.waterbody_id[nb] != 0 {
            continue;
        }
        let Some(edge) = get_shared_voronoi_edge(mesh, c, nb) else {
            continue;
        };
        let edge_span = crate::math::len2(edge.v1[0] - edge.v0[0], edge.v1[1] - edge.v0[1]);
        let depth_score = if cells.elevation_meters[nb] as f64 > -450.0 { 1.35 } else { 1.0 };
        let score = edge_span * depth_score;
        if score > best_haven_score {
            best_haven_score = score;
            best_target = Some([edge.midpoint[0], edge.midpoint[1]]);
        }
    }

    if let Some(best_target) = best_target {
        let mut shore_target = best_target;
        let mut best_d2 = f64::powf(crate::math::len2(best_target[0] - cx, best_target[1] - cy), 2.0) * 0.65;
        for ring in &state.landmass_polygons {
            for pt in ring {
                let dx = pt[0] - best_target[0];
                let dy = pt[1] - best_target[1];
                let d2 = dx * dx + dy * dy;
                if d2 < best_d2 {
                    best_d2 = d2;
                    shore_target = *pt;
                }
            }
        }
        if let Some(pt) = bisect_inland_from_shore(state, cx, cy, shore_target, 185.0, m_per_deg_lon, m_per_deg_lat) {
            return pt;
        }
    }

    [cx, cy]
}

/// `computeAutoSettlementCount`.
pub fn compute_auto_settlement_count(state: &WorldState, habitable_cell_count: usize) -> f64 {
    if habitable_cell_count == 0 {
        return 0.0;
    }
    let hcc = habitable_cell_count as f64;
    let target_capitals = f64::min(state.meta.params.polity_count as f64, f64::max(1.0, (hcc / 8.0).floor()));
    let cell_count = state.mesh.cell_count as f64;
    let land_frac = hcc / f64::max(1.0, cell_count);
    let mesh_res_factor = f64::powf(f64::max(1000.0, cell_count) / 32_000.0, 0.45);
    let map_width_km = state.meta.params.map_width_km.unwrap_or(DEFAULT_MAP_WIDTH_KM);
    let width_scale = f64::powf(f64::max(400.0, map_width_km) / DEFAULT_MAP_WIDTH_KM, 0.75);
    let raw = (860.0 * land_frac * mesh_res_factor * width_scale).round();
    let min_count = f64::min(hcc, f64::max(target_capitals * 2.0, 16.0));
    let max_count = f64::min(hcc, f64::min(850.0, f64::max(24.0, (hcc * 0.65).floor())));
    let clamped_max = f64::max(min_count, max_count);
    f64::max(min_count, f64::min(clamped_max, raw))
}

/// `terrainExpansionMultiplier`.
pub fn terrain_expansion_multiplier(state: &WorldState, from_cell: usize, to_cell: usize, major_river_flux: f64) -> f64 {
    let cells = &state.cells;
    let elev_to = cells.elevation_meters[to_cell] as f64;
    let wid_to = cells.waterbody_id[to_cell];

    if wid_to == 0 {
        return if elev_to > -650.0 { 4.4 } else { 11.0 };
    }
    if wid_to >= 1 {
        return 3.8;
    }

    let elev_from = f64::max(0.0, cells.elevation_meters[from_cell] as f64);
    let climb = (elev_to - elev_from).abs();

    let elev_factor = if elev_to <= 550.0 {
        0.85 + climb / 900.0
    } else if elev_to <= 1300.0 {
        1.15 + (elev_to - 550.0) / 650.0 + climb / 750.0
    } else {
        f64::min(8.0, 3.6 + (elev_to - 1300.0) / 360.0 + climb / 500.0)
    };

    let biome = BIOMES[cells.biome_id[to_cell] as usize];
    let biome_factor = if biome == Biome::TemperateGrassland
        || biome == Biome::TemperateDeciduousForest
        || biome == Biome::MediterraneanScrub
        || biome == Biome::Savanna
    {
        0.9
    } else if biome == Biome::Desert || biome == Biome::Tundra || biome == Biome::Wetland {
        1.75
    } else if biome == Biome::Ice || biome == Biome::Alpine {
        3.2
    } else {
        1.0
    };

    let flux_to = cells.runoff_flux[to_cell] as f64;
    let river_factor = if flux_to > major_river_flux {
        f64::min(5.5, 3.2 + (flux_to - major_river_flux) / (major_river_flux * 2.0))
    } else {
        1.0
    };

    elev_factor * biome_factor * river_factor
}
