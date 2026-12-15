//! Port of packages/generator/src/routes/find-sea-path.ts.

use super::land_clearance_at::DEG_TO_RAD;
use super::resolve_settlement_harbor::{resolve_settlement_harbor, HarborCache};
use super::segment_stays_ocean::find_safe_ocean_crossing_in;
use crate::core::{Settlement, WorldState};
use crate::gen::det_geo::haversine_meters;
use crate::gen::det_math::det_cos;
use crate::gen::min_heap::MinHeap;
use crate::indexed_heap::OpenSet;
use crate::gen::road_graph::{create_route_search_scratch, get_route_spatial_cache, is_ocean_cell, RouteSearchScratch};
use rustc_hash::{FxHashMap, FxHashSet};

/// `Set<string>` of `"low:high"` ocean cell pairs (lookups only).
pub type SeaEdgeSet = FxHashSet<(usize, usize)>;

/// `Map<number, Array<{ to, dist }>>` adjacency by settlement id (lookups only).
pub type NetworkAdj = FxHashMap<i64, Vec<(i64, f64)>>;

#[derive(Clone, Debug, PartialEq)]
pub struct SeaPathResult {
    pub ocean_path: Vec<usize>,
    pub length_meters: f64,
}

#[allow(clippy::too_many_arguments)]
pub fn find_sea_path(
    state: &WorldState,
    from_settlement: &Settlement,
    to_settlement: &Settlement,
    existing_sea_edges: &SeaEdgeSet,
    max_meters: f64,
    scratch: Option<&mut RouteSearchScratch>,
    start_oceans_override: Option<&[usize]>,
    goal_oceans_override: Option<&[usize]>,
    mut harbor_cache: Option<&mut HarborCache>,
) -> Option<SeaPathResult> {
    let meta = &state.meta;
    let mesh = &state.mesh;
    let cells = &state.cells;
    let start_harbor;
    let start_oceans: &[usize] = match start_oceans_override {
        Some(s) => s,
        None => {
            start_harbor = resolve_settlement_harbor(state, from_settlement, harbor_cache.as_deref_mut());
            start_harbor.as_ref().map_or(&[], |h| &h.ocean_cells[..])
        }
    };
    let goal_harbor;
    let goal_oceans: &[usize] = match goal_oceans_override {
        Some(s) => s,
        None => {
            goal_harbor = resolve_settlement_harbor(state, to_settlement, harbor_cache.as_deref_mut());
            goal_harbor.as_ref().map_or(&[], |h| &h.ocean_cells[..])
        }
    };
    if start_oceans.is_empty() || goal_oceans.is_empty() {
        return None;
    }

    let spatial = get_route_spatial_cache(state);
    let goal_set: FxHashSet<usize> = goal_oceans.iter().copied().collect();
    let n = mesh.cell_count as usize;
    let mut own;
    let active: &mut RouteSearchScratch = match scratch {
        Some(s) => s,
        None => {
            own = create_route_search_scratch(n);
            &mut own
        }
    };
    active.gen = active.gen.wrapping_add(1);
    let gen = active.gen;
    let RouteSearchScratch { g_score, raw_meters, came_from, closed, stamp, heap, .. } = active;

    let cos_min_lat = fmg_js::min(det_cos(from_settlement.lat * DEG_TO_RAD), det_cos(to_settlement.lat * DEG_TO_RAD));
    let heuristic_factor = DEG_TO_RAD * meta.planet_radius_meters * 0.9 * 0.10;

    // A start ocean listed twice would queue two keys for one id (the lazy heap keeps both):
    // only then is the lazy heap needed. Every later push lowers the id's key (h is fixed per
    // cell and g only drops), so otherwise the decrease-key heap pops in the same order.
    let mut seen_start: FxHashSet<usize> = FxHashSet::default();
    let distinct_starts = start_oceans.iter().all(|&sc| seen_start.insert(sc));
    let mut open = if distinct_starts {
        heap.reset(n);
        OpenSet::Indexed(heap)
    } else {
        OpenSet::Lazy(MinHeap::new())
    };
    for &sc in start_oceans {
        let entry_dist =
            haversine_meters(from_settlement.lon, from_settlement.lat, mesh.cell_lon[sc] as f64, mesh.cell_lat[sc] as f64, meta.planet_radius_meters);
        if entry_dist > max_meters {
            continue;
        }
        stamp[sc] = gen;
        closed[sc] = 0;
        came_from[sc] = -1;
        g_score[sc] = entry_dist * 0.5;
        raw_meters[sc] = entry_dist;
        open.push(sc as u32, g_score[sc]);
    }

    while let Some((cur, _)) = open.pop() {
        let cur = cur as usize;

        if goal_set.contains(&cur) {
            let mut ocean_path = vec![cur];
            let mut step = cur;
            while came_from[step] != -1 {
                step = came_from[step] as usize;
                ocean_path.push(step);
            }
            ocean_path.reverse();
            let exit_dist =
                haversine_meters(mesh.cell_lon[cur] as f64, mesh.cell_lat[cur] as f64, to_settlement.lon, to_settlement.lat, meta.planet_radius_meters);
            return Some(SeaPathResult { ocean_path, length_meters: raw_meters[cur] + exit_dist });
        }

        if stamp[cur] == gen && closed[cur] != 0 {
            continue;
        }
        stamp[cur] = gen;
        closed[cur] = 1;

        let cur_g = g_score[cur];
        let cur_m = raw_meters[cur];
        let s = mesh.cell_neighbor_offsets[cur] as usize;
        let e = mesh.cell_neighbor_offsets[cur + 1] as usize;
        for i in s..e {
            let nb = mesh.cell_neighbor_ids[i] as usize;
            if stamp[nb] == gen && closed[nb] != 0 {
                continue;
            }
            let mut step = spatial.sea_step[i].get();
            if step == 0 {
                step = if is_ocean_cell(state, nb) && find_safe_ocean_crossing_in(&spatial, state, cur, nb).is_some() { 1 } else { -1 };
                spatial.sea_step[i].set(step);
            }
            if step < 0 {
                continue;
            }
            let dist = spatial.half_edge_dist_meters[i] as f64;
            if cur_m + dist > max_meters {
                continue;
            }
            let shelf_discount = if (cells.elevation_meters[nb] as f64) > -600.0 { 0.85 } else { 1.0 };
            let edge_key = if cur < nb { (cur, nb) } else { (nb, cur) };
            let lane_discount = if existing_sea_edges.contains(&edge_key) { 0.12 } else { 1.0 };
            let tentative_g = cur_g + dist * shelf_discount * lane_discount;
            let best_nb_g = if stamp[nb] == gen { g_score[nb] } else { f64::INFINITY };
            if tentative_g < best_nb_g {
                stamp[nb] = gen;
                closed[nb] = 0;
                came_from[nb] = cur as i32;
                g_score[nb] = tentative_g;
                raw_meters[nb] = cur_m + dist;
                let dx_h = (mesh.cell_lon[nb] as f64 - to_settlement.lon) * cos_min_lat;
                let dy_h = mesh.cell_lat[nb] as f64 - to_settlement.lat;
                let h = (dx_h * dx_h + dy_h * dy_h).sqrt() * heuristic_factor;
                open.push(nb as u32, tentative_g + h);
            }
        }
    }
    None
}

pub fn polyline_length_meters(coords: &[f32], radius_meters: f64) -> f64 {
    let mut sum = 0.0;
    let mut i = 0;
    while i + 2 < coords.len() {
        sum += haversine_meters(coords[i] as f64, coords[i + 1] as f64, coords[i + 2] as f64, coords[i + 3] as f64, radius_meters);
        i += 2;
    }
    sum
}

pub fn shortest_land_network_distance(adj: &NetworkAdj, from_id: i64, to_id: i64) -> f64 {
    let mut dist_map: FxHashMap<i64, f64> = FxHashMap::default();
    dist_map.insert(from_id, 0.0);
    let mut heap = MinHeap::new();
    heap.push(from_id as u32, 0.0);
    while heap.size() > 0 {
        let (id, key) = heap.pop().unwrap();
        let id = id as i64;
        if id == to_id {
            return key;
        }
        if key > dist_map.get(&id).copied().unwrap_or(f64::INFINITY) + 1e-3 {
            continue;
        }
        let Some(links) = adj.get(&id) else { continue };
        for &(to, d) in links {
            let next = key + d;
            if next < dist_map.get(&to).copied().unwrap_or(f64::INFINITY) {
                dist_map.insert(to, next);
                heap.push(to as u32, next);
            }
        }
    }
    f64::INFINITY
}
