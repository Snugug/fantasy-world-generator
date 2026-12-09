//! Port of packages/generator/src/polities/resolve-settlement-anchor.ts.

use crate::core::{Biome, PolityRegime, WaterbodyKind, WorldState, BIOMES, DEFAULT_MAP_WIDTH_KM};
use crate::gen::cultures::count_adjacent_ocean_cells;
use crate::gen::voronoi_geom::{find_nearest_cell, get_shared_voronoi_edge};
use fmg_js::{fround, math, max, min, round};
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

/// `pointInRing`.
fn point_in_ring(lon: f64, lat: f64, ring: &[[f64; 2]]) -> bool {
    let mut inside = false;
    let len = ring.len();
    if len == 0 {
        return false;
    }
    let mut j = len - 1;
    for i in 0..len {
        let xi = ring[i][0];
        let yi = ring[i][1];
        let xj = ring[j][0];
        let yj = ring[j][1];
        if (yi > lat) != (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi {
            inside = !inside;
        }
        j = i;
    }
    inside
}

/// `isOnRenderedDryLand`.
fn is_on_rendered_dry_land(state: &WorldState, lon: f64, lat: f64) -> bool {
    if state.landmass_polygons.is_empty() {
        return true;
    }
    let mut parity = 0;
    for ring in &state.landmass_polygons {
        if point_in_ring(lon, lat, ring) {
            parity ^= 1;
        }
    }
    if parity != 1 {
        return false;
    }
    for wb in &state.waterbodies {
        if wb.kind == WaterbodyKind::Ocean {
            continue;
        }
        let mut lake_parity = 0;
        for ring in &wb.polygon_rings {
            if point_in_ring(lon, lat, ring) {
                lake_parity ^= 1;
            }
        }
        if lake_parity == 1 {
            return false;
        }
    }
    // Guard against wide river/estuary water polygons while keeping dry mid-river islands buildable.
    for river in &state.rivers {
        let Some(ref polys) = river.water_polygons else { continue };
        for poly in polys {
            if point_in_flat_f32_ring(lon, lat, &poly.outer_ring) {
                let on_island = poly.islands.iter().any(|isl| point_in_flat_f32_ring(lon, lat, isl));
                if !on_island {
                    return false;
                }
            }
        }
    }
    true
}

fn point_in_flat_f32_ring(lon: f64, lat: f64, flat: &[f32]) -> bool {
    let n = flat.len() >> 1;
    if n < 3 {
        return false;
    }
    let mut inside = false;
    let mut j = n - 1;
    for i in 0..n {
        let xi = flat[i * 2] as f64;
        let yi = flat[i * 2 + 1] as f64;
        let xj = flat[j * 2] as f64;
        let yj = flat[j * 2 + 1] as f64;
        if ((yi > lat) != (yj > lat)) && lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-18) + xi {
            inside = !inside;
        }
        j = i;
    }
    inside
}

const ALPHAS: [f64; 6] = [0.84, 0.74, 0.64, 0.52, 0.40, 0.28];

/// `resolveSettlementAnchor`.
pub fn resolve_settlement_anchor(state: &WorldState, c: usize, river_mouth_by_cell: &FxHashMap<usize, [f64; 2]>) -> [f64; 2] {
    let mesh = &state.mesh;
    let cells = &state.cells;
    let cx = mesh.cell_lon[c] as f64;
    let cy = mesh.cell_lat[c] as f64;
    if !is_coastal_land_cell(state, c) {
        let m_per_deg_lat = state.meta.planet_radius_meters * std::f64::consts::PI / 180.0;
        let m_per_deg_lon = m_per_deg_lat * (cy * std::f64::consts::PI / 180.0).cos().max(0.15);
        // Snap inland settlements placed on river-valley cells cleanly onto a dry riverbank right
        // alongside the river (staying inside cell `c`, clear of waterfalls and raw source tips)
        // so river cities & towns sit ON their rivers instead of 5..13 km off in dry fields!
        let mut best_rv: Option<(f64, f64, f64, f64, f64, usize)> = None;
        for rv in &state.rivers {
            let vc = rv.coordinates.len() >> 1;
            if vc < 4 {
                continue;
            }
            for vi in 0..vc {
                let rx = rv.coordinates[vi * 2] as f64;
                let ry = rv.coordinates[vi * 2 + 1] as f64;
                let d = math::hypot2((rx - cx) * m_per_deg_lon, (ry - cy) * m_per_deg_lat);
                if d > 11_000.0 || best_rv.is_some_and(|(bd, ..)| d >= bd) {
                    continue;
                }
                if find_nearest_cell(mesh, rx, ry, c as f64) != c {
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
                best_rv = Some((d, rx, ry, tx, ty, vi));
                let _ = hw;
            }
        }
        if let Some((_, rx, ry, tx, ty, vi)) = best_rv {
            let tl = math::hypot2(tx, ty).max(1.0);
            let ux = tx / tl;
            let uy = ty / tl;
            let nx = -uy;
            let ny = ux;
            // If anchored right at a raw source tip (`vi == 0`), step slightly downstream onto dry bank.
            let down_shift = if vi == 0 { 420.0 } else { 0.0 };
            let side_dir = if (cx - rx) * m_per_deg_lon * nx + (cy - ry) * m_per_deg_lat * ny >= 0.0 {
                1.0
            } else {
                -1.0
            };
            for bank_off in [165.0, 240.0, 340.0, 480.0] {
                for sgn in [side_dir, -side_dir] {
                    let lx = fround(rx + (ux * down_shift + nx * sgn * bank_off) / m_per_deg_lon);
                    let ly = fround(ry + (uy * down_shift + ny * sgn * bank_off) / m_per_deg_lat);
                    if find_nearest_cell(mesh, lx, ly, c as f64) == c && is_on_rendered_dry_land(state, lx, ly) {
                        return [lx, ly];
                    }
                }
            }
        }
        return [cx, cy];
    }

    // 1. If an ocean-draining river mouths through cell `c`, snap right onto the estuary waterfront!
    if let Some(mouth) = river_mouth_by_cell.get(&c) {
        for alpha in ALPHAS {
            let lx = fround(cx + (mouth[0] - cx) * alpha);
            let ly = fround(cy + (mouth[1] - cy) * alpha);
            if find_nearest_cell(mesh, lx, ly, c as f64) == c && is_on_rendered_dry_land(state, lx, ly) {
                return [lx, ly];
            }
        }
    }

    // 2. FMG-style haven/shoreline snap: pick the best sheltered coastal edge & snap onto the waterfront
    let s = mesh.cell_neighbor_offsets[c] as usize;
    let e = mesh.cell_neighbor_offsets[c + 1] as usize;
    let mut best_target: Option<[f64; 2]> = None;
    let mut best_haven_score = f64::NEG_INFINITY;

    for i in s..e {
        let nb = mesh.cell_neighbor_ids[i] as usize;
        if cells.waterbody_id[nb] != 0 {
            continue;
        }
        let Some(edge) = get_shared_voronoi_edge(mesh, c, nb) else {
            continue;
        };
        let edge_span = math::hypot2(edge.v1[0] - edge.v0[0], edge.v1[1] - edge.v0[1]);
        let depth_score = if cells.elevation_meters[nb] as f64 > -450.0 { 1.35 } else { 1.0 };
        let score = edge_span * depth_score;
        if score > best_haven_score {
            best_haven_score = score;
            best_target = Some([edge.midpoint[0], edge.midpoint[1]]);
        }
    }

    if let Some(best_target) = best_target {
        let mut shore_target = best_target;
        let mut best_d2 = math::pow(math::hypot2(best_target[0] - cx, best_target[1] - cy), 2.0) * 0.65;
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

        for alpha in ALPHAS {
            let lx = fround(cx + (shore_target[0] - cx) * alpha);
            let ly = fround(cy + (shore_target[1] - cy) * alpha);
            if find_nearest_cell(mesh, lx, ly, c as f64) == c && is_on_rendered_dry_land(state, lx, ly) {
                return [lx, ly];
            }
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
    let target_capitals = min(state.meta.params.polity_count as f64, max(1.0, (hcc / 8.0).floor()));
    let cell_count = state.mesh.cell_count as f64;
    let land_frac = hcc / max(1.0, cell_count);
    let mesh_res_factor = math::pow(max(1000.0, cell_count) / 32_000.0, 0.45);
    let map_width_km = state.meta.params.map_width_km.unwrap_or(DEFAULT_MAP_WIDTH_KM);
    let width_scale = math::pow(max(400.0, map_width_km) / DEFAULT_MAP_WIDTH_KM, 0.75);
    let raw = round(860.0 * land_frac * mesh_res_factor * width_scale);
    let min_count = min(hcc, max(target_capitals * 2.0, 16.0));
    let max_count = min(hcc, min(850.0, max(24.0, (hcc * 0.65).floor())));
    let clamped_max = max(min_count, max_count);
    max(min_count, min(clamped_max, raw))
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

    let elev_from = max(0.0, cells.elevation_meters[from_cell] as f64);
    let climb = (elev_to - elev_from).abs();

    let elev_factor = if elev_to <= 550.0 {
        0.85 + climb / 900.0
    } else if elev_to <= 1300.0 {
        1.15 + (elev_to - 550.0) / 650.0 + climb / 750.0
    } else {
        min(8.0, 3.6 + (elev_to - 1300.0) / 360.0 + climb / 500.0)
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
        min(5.5, 3.2 + (flux_to - major_river_flux) / (major_river_flux * 2.0))
    } else {
        1.0
    };

    elev_factor * biome_factor * river_factor
}
