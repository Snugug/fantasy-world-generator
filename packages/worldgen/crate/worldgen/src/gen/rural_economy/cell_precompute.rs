//! Precomputation of Von Thünen settlement hop rings, slope grade, coastal & saltwater-lake
//! adjacency, and downhill flow angle per dry Voronoi cell.

use crate::core::{RouteMedium, WaterbodyKind, WorldState};
use rustc_hash::FxHashSet;
use std::f64::consts::PI;

pub(crate) struct CellPrecompute {
    pub on_land_route: Vec<u8>,
    pub on_drawn_river: Vec<u8>,
    pub hop_dist: Vec<u8>,
    pub nearest_sett_id: Vec<i32>,
    pub is_settlement_cell: Vec<u8>,
    pub sorted_settlements: Vec<usize>,
    pub slope_grade: Vec<f32>,
    pub touches_coast: Vec<u8>,
    pub touches_salt_lake: Vec<u8>,
    pub flow_angle: Vec<f32>,
}

/// Hop rings out from the settlements: per cell the hop count, the settlement it belongs to and
/// whether a settlement stands on it.
struct SettlementRings {
    hop_dist: Vec<u8>,
    nearest_sett_id: Vec<i32>,
    is_settlement_cell: Vec<u8>,
    sorted_settlements: Vec<usize>,
}

/// Per dry cell: slope grade, sea and salt-lake adjacency, and downhill flow angle.
struct CellTerrain {
    slope_grade: Vec<f32>,
    touches_coast: Vec<u8>,
    touches_salt_lake: Vec<u8>,
    flow_angle: Vec<f32>,
}

pub(crate) fn precompute_rural_cells(state: &WorldState, n: usize) -> CellPrecompute {
    let on_land_route = land_route_cells(state, n);
    let on_drawn_river = drawn_river_cells(state, n);
    let SettlementRings { hop_dist, nearest_sett_id, is_settlement_cell, sorted_settlements } =
        settlement_hop_rings(state, n);
    let CellTerrain { slope_grade, touches_coast, touches_salt_lake, flow_angle } = cell_terrain(state, n);

    CellPrecompute {
        on_land_route,
        on_drawn_river,
        hop_dist,
        nearest_sett_id,
        is_settlement_cell,
        sorted_settlements,
        slope_grade,
        touches_coast,
        touches_salt_lake,
        flow_angle,
    }
}

/// Marks every Voronoi cell traversed by an actual rendered river stem or secondary channel.
fn drawn_river_cells(state: &WorldState, n: usize) -> Vec<u8> {
    let mut on_river = vec![0u8; n];
    if n == 0 {
        return on_river;
    }
    let mesh = &state.mesh;
    let mut hint = 0usize;
    let mut mark_polyline = |coords: &[f32]| {
        let mut i = 0;
        while i + 1 < coords.len() {
            let lon = coords[i] as f64;
            let lat = coords[i + 1] as f64;
            let c = mesh.nearest_cell(lon, lat, hint);
            if c < n {
                on_river[c] = 1;
                hint = c;
            }
            if i + 3 < coords.len() {
                let mlon = (lon + coords[i + 2] as f64) * 0.5;
                let mlat = (lat + coords[i + 3] as f64) * 0.5;
                let mc = mesh.nearest_cell(mlon, mlat, hint);
                if mc < n {
                    on_river[mc] = 1;
                    hint = mc;
                }
            }
            i += 2;
        }
    };
    for rv in &state.rivers {
        mark_polyline(&rv.coordinates);
        if let Some(ref channels) = rv.channels {
            for ch in channels {
                mark_polyline(&ch.coordinates);
            }
        }
    }
    on_river
}

/// The typical distance between neighbouring cell centres, from the map area per cell.
fn approx_cell_spacing_m(state: &WorldState, n: usize) -> f64 {
    let b = &state.meta.bounds;
    let mid_lat_rad = ((b.min_lat + b.max_lat) * 0.5 * PI) / 180.0;
    let map_width_m =
        ((b.max_lon - b.min_lon) * PI) / 180.0 * state.meta.planet_radius_meters * f64::max(0.15, f64::cos(mid_lat_rad));
    let map_height_m = ((b.max_lat - b.min_lat) * PI) / 180.0 * state.meta.planet_radius_meters;
    f64::max(500.0, ((map_width_m * map_height_m) / f64::max(1.0, n as f64)).sqrt())
}

/// Marks every cell a land route passes through.
fn land_route_cells(state: &WorldState, n: usize) -> Vec<u8> {
    let mut on_land_route = vec![0u8; n];
    for r in &state.routes {
        if r.medium != RouteMedium::Land {
            continue;
        }
        for &c in r.cell_path.iter() {
            if (c as usize) < n {
                on_land_route[c as usize] = 1;
            }
        }
    }
    on_land_route
}

/// Multi-source BFS over dry cells from every settlement (in id order), capped at 11 hops.
fn settlement_hop_rings(state: &WorldState, n: usize) -> SettlementRings {
    let (mesh, cells, settlements) = (&state.mesh, &state.cells, &state.settlements);
    let mut hop_dist = vec![255u8; n];
    let mut nearest_sett_id = vec![-1i32; n];
    let mut is_settlement_cell = vec![0u8; n];
    let mut queue = vec![0usize; n];
    let (mut q_head, mut q_tail) = (0usize, 0usize);
    let mut sorted_settlements: Vec<usize> = (0..settlements.len()).collect();
    sorted_settlements.sort_by_key(|&a| settlements[a].id);
    for &si in &sorted_settlements {
        let s = &settlements[si];
        let c = s.cell_id as usize;
        if c >= n {
            continue;
        }
        is_settlement_cell[c] = 1;
        if hop_dist[c] == 255 {
            hop_dist[c] = 0;
            nearest_sett_id[c] = s.id as i32;
            queue[q_tail] = c;
            q_tail += 1;
        }
    }
    const MAX_RURAL_HOPS: u8 = 11;
    while q_head < q_tail {
        let u = queue[q_head];
        q_head += 1;
        let d = hop_dist[u];
        if d >= MAX_RURAL_HOPS {
            continue;
        }
        let nd = d + 1;
        let sid = nearest_sett_id[u];
        let s_off = mesh.cell_neighbor_offsets[u] as usize;
        let e_off = mesh.cell_neighbor_offsets[u + 1] as usize;
        for k in s_off..e_off {
            let v = mesh.cell_neighbor_ids[k] as usize;
            if hop_dist[v] != 255 || (cells.elevation_meters[v] as f64) < 0.0 || cells.waterbody_id[v] != -1 {
                continue;
            }
            hop_dist[v] = nd;
            nearest_sett_id[v] = sid;
            queue[q_tail] = v;
            q_tail += 1;
        }
    }
    SettlementRings { hop_dist, nearest_sett_id, is_settlement_cell, sorted_settlements }
}

/// Measures each dry cell against its neighbours: steepest drop, shores touched, downhill direction.
fn cell_terrain(state: &WorldState, n: usize) -> CellTerrain {
    let (mesh, cells) = (&state.mesh, &state.cells);
    let salt_lake_ids: FxHashSet<i32> = state
        .waterbodies
        .iter()
        .filter(|wb| wb.kind == WaterbodyKind::SaltwaterLake)
        .map(|wb| wb.id as i32)
        .collect();
    let approx_cell_spacing_m = approx_cell_spacing_m(state, n);

    let mut slope_grade = vec![0f32; n];
    let mut touches_coast = vec![0u8; n];
    let mut touches_salt_lake = vec![0u8; n];
    let mut flow_angle = vec![0f32; n];
    for c in 0..n {
        let elev = cells.elevation_meters[c] as f64;
        if elev < 0.0 || cells.waterbody_id[c] != -1 {
            continue;
        }
        let s_off = mesh.cell_neighbor_offsets[c] as usize;
        let e_off = mesh.cell_neighbor_offsets[c + 1] as usize;
        let (mut max_diff, mut best_down_nb, mut best_down_diff) = (0.0f64, -1i64, f64::NEG_INFINITY);
        let (c_lon, c_lat) = (mesh.cell_lon[c] as f64, mesh.cell_lat[c] as f64);
        for k in s_off..e_off {
            let nb = mesh.cell_neighbor_ids[k] as usize;
            let wb = cells.waterbody_id[nb];
            if wb == 0 {
                touches_coast[c] = 1;
            } else if wb > 0 && salt_lake_ids.contains(&wb) {
                touches_salt_lake[c] = 1;
            }
            let nb_elev = f64::max(0.0, cells.elevation_meters[nb] as f64);
            max_diff = max_diff.max((elev - nb_elev).abs());
            let drop = elev - nb_elev;
            if drop > best_down_diff {
                best_down_diff = drop;
                best_down_nb = nb as i64;
            }
        }
        slope_grade[c] = (max_diff / approx_cell_spacing_m) as f32;
        if best_down_nb >= 0 {
            let nb = best_down_nb as usize;
            let dx = (mesh.cell_lon[nb] as f64 - c_lon) * f64::max(0.2, f64::cos((c_lat * PI) / 180.0));
            let dy = mesh.cell_lat[nb] as f64 - c_lat;
            flow_angle[c] = f64::atan2(dy, dx) as f32;
        }
    }
    CellTerrain { slope_grade, touches_coast, touches_salt_lake, flow_angle }
}
