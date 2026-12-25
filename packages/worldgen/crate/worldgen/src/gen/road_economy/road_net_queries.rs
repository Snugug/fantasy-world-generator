//! A*-accelerated shortest-path queries over the current road network (`road_path_km`,
//! `ends_joined_by_road_tracked`, `network_per_tonne`) used by `find_upgrade_line`.

use super::{
    mode_of_surface, per_tonne_cost, surface_change, surface_rank, trail_terrain_factor, REDUNDANT_DETOUR_RATIO,
};
use super::through_towns_on_the_way::pop_cell;
use super::upgrade_valid_box::include_cell;
use crate::core::WorldState;
use crate::gen::economy_trade::mode_cost_per_tonne_km;
use crate::gen::land_network::{LandLink, LandNetwork, RoadSurface};
use crate::gen::min_heap::MinHeap;
use crate::gen::road_graph::{get_route_spatial_cache, half_edge_index};
use rustc_hash::FxHashMap;
use std::cell::RefCell;

thread_local! {
    static NET_QUERY_SCRATCH: RefCell<(FxHashMap<usize, f64>, MinHeap)> =
        RefCell::new((FxHashMap::default(), MinHeap::new()));
}

pub(crate) fn clear_net_query_scratch_tls() {
    NET_QUERY_SCRATCH.with(|s| *s.borrow_mut() = (FxHashMap::default(), MinHeap::new()));
}

const RANKED: [RoadSurface; 3] = [RoadSurface::Trail, RoadSurface::UnpavedRoad, RoadSurface::PavedRoad];

/// Length (km) of the shortest path between cells a and b over network edges at `tier` or better,
/// or Infinity when there is none no longer than `max_km`.
fn road_path_km(
    state: &WorldState,
    net: &LandNetwork,
    a: usize,
    b: usize,
    tier: RoadSurface,
    max_km: f64,
    mut visited: Option<&mut [f64; 4]>,
) -> f64 {
    let spatial = get_route_spatial_cache(state);
    let heur_scale = state.meta.planet_radius_meters * 0.999 / 1000.0;
    let heur = |c: usize| -> f64 { if c == b { 0.0 } else { spatial.chord_meters(c, b, heur_scale) } };
    if heur(a) > max_km {
        return f64::INFINITY;
    }
    let min_code = surface_rank(tier) + 1;
    let mesh = &state.mesh;
    let edge_he = &net.road_graph.edge_by_half_edge;
    let dist = &spatial.half_edge_dist_meters;
    NET_QUERY_SCRATCH.with_borrow_mut(|(best, heap)| {
        best.clear();
        heap.clear();
        best.insert(a, 0.0);
        heap.push(a as u32, heur(a));
        while heap.size() > 0 {
            let (c, f_key) = pop_cell(heap).unwrap();
            let g_c = best[&c];
            if f_key > max_km + 1e-9 {
                break;
            }
            if f_key - heur(c) > g_c + 1e-9 {
                continue;
            }
            if let Some(vb) = visited.as_deref_mut() {
                include_cell(state, vb, c);
            }
            if c == b {
                return g_c;
            }
            let s = mesh.cell_neighbor_offsets[c] as usize;
            let e = mesh.cell_neighbor_offsets[c + 1] as usize;
            for he in s..e {
                if !edge_he[he] || net.surface_of_edge.code_of_he(he) < min_code {
                    continue;
                }
                let nb = mesh.cell_neighbor_ids[he] as usize;
                let d = g_c + dist[he] as f64 / 1000.0;
                let h = heur(nb);
                if d + h > max_km || d >= best.get(&nb).copied().unwrap_or(f64::INFINITY) {
                    continue;
                }
                best.insert(nb, d);
                heap.push(nb as u32, d + h);
            }
        }
        f64::INFINITY
    })
}

/// True when the link's two ends are joined by road at `tier` or better no longer than
/// REDUNDANT_DETOUR_RATIO times the link's current line.
pub fn ends_joined_by_road(state: &WorldState, net: &LandNetwork, link: &LandLink, tier: RoadSurface) -> bool {
    ends_joined_by_road_tracked(state, net, link, tier, None)
}

pub(crate) fn ends_joined_by_road_tracked(
    state: &WorldState,
    net: &LandNetwork,
    link: &LandLink,
    tier: RoadSurface,
    visited: Option<&mut [f64; 4]>,
) -> bool {
    let spatial = get_route_spatial_cache(state);
    let dist = &spatial.half_edge_dist_meters;
    let mut km = 0.0;
    for k in 0..link.cells.len() - 1 {
        km += dist[half_edge_index(state, link.cells[k], link.cells[k + 1])] as f64 / 1000.0;
    }
    let a = link.cells[0];
    let b = link.cells[link.cells.len() - 1];
    road_path_km(state, net, a, b, tier, REDUNDANT_DETOUR_RATIO * km * (1.0 + 1e-12), visited).is_finite()
}

fn cheapest_network_surface(net: &LandNetwork) -> RoadSurface {
    if net.surface_of_edge.has_surface(RoadSurface::PavedRoad) {
        RoadSurface::PavedRoad
    } else if net.surface_of_edge.has_surface(RoadSurface::UnpavedRoad) {
        RoadSurface::UnpavedRoad
    } else {
        RoadSurface::Trail
    }
}

/// Cheapest per-tonne cost between cells a and b over the network as it stands, or Infinity above
/// `bound` (recording every settled cell into `visited` when provided).
pub fn network_per_tonne(
    state: &WorldState,
    net: &LandNetwork,
    a: usize,
    b: usize,
    river_threshold: f64,
    bound: f64,
    mut visited: Option<&mut [f64; 4]>,
) -> f64 {
    let spatial = get_route_spatial_cache(state);
    let min_per_m = mode_cost_per_tonne_km(mode_of_surface(cheapest_network_surface(net))) * 0.999 / 1000.0;
    let heur_scale = state.meta.planet_radius_meters * min_per_m;
    let heur = |c: usize| -> f64 { if c == b { 0.0 } else { spatial.chord_meters(c, b, heur_scale) } };
    let ha = heur(a);
    if ha > bound {
        return f64::INFINITY;
    }
    let mesh = &state.mesh;
    let edge_he = &net.road_graph.edge_by_half_edge;
    NET_QUERY_SCRATCH.with_borrow_mut(|(best, heap)| {
        best.clear();
        heap.clear();
        for r in 0..3 {
            best.insert(a * 3 + r, 0.0);
            heap.push((a * 3 + r) as u32, ha);
        }
        while let Some((id, f_key)) = pop_cell(heap) {
            let g_id = best[&id];
            if f_key > bound + 1e-9 {
                break;
            }
            let c = id / 3;
            if f_key - heur(c) > g_id + 1e-9 {
                continue;
            }
            let rank = id - c * 3;
            if let Some(vb) = visited.as_deref_mut() {
                include_cell(state, vb, c);
            }
            if c == b {
                return g_id;
            }
            let (s, e) = (mesh.cell_neighbor_offsets[c] as usize, mesh.cell_neighbor_offsets[c + 1] as usize);
            for he in s..e {
                if !edge_he[he] {
                    continue;
                }
                let nb = mesh.cell_neighbor_ids[he] as usize;
                let rank_s = net.surface_of_edge.code_of_he(he).saturating_sub(1).min(2) as usize;
                let surface = RANKED[rank_s];
                let step = per_tonne_cost(state, c, nb, he, surface, || {
                    trail_terrain_factor(state, net, [c, nb], he, river_threshold, b, false)
                }) + if c == a { 0.0 } else { surface_change(RANKED[rank], surface) };
                let d = g_id + step;
                let next = nb * 3 + rank_s;
                let h_nb = heur(nb);
                if d + h_nb <= bound && d < best.get(&next).copied().unwrap_or(f64::INFINITY) {
                    best.insert(next, d);
                    heap.push(next as u32, d + h_nb);
                }
            }
        }
        f64::INFINITY
    })
}
