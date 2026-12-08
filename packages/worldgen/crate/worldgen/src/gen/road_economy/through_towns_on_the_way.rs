//! Port of packages/generator/src/road-economy/through-towns-on-the-way.ts.

use super::build_transport::{
    build_transport, per_tonne_cost, surface_change, surface_of, surface_rank, trail_terrain_factor, WaterLane,
    REDUNDANT_DETOUR_RATIO,
};
use crate::core::WorldState;
use crate::gen::economy_trade::TransportGraph;
use crate::gen::land_network::{LandLink, LandNetwork, RoadSurface};
use crate::gen::min_heap::MinHeap;
use crate::gen::road_graph::{
    get_route_spatial_cache, half_edge_index, has_dry_cell_crossing, is_dry_land_cell, river_threshold_for,
    road_edge_key, RoadEdgeKey, SettlementByCell,
};
use fmg_js::collections::js_map;
use fmg_js::JsMap;
use rustc_hash::{FxHashMap, FxHashSet};

/// Contracts the land network plus water lanes into a TransportGraph (and the edge ids per link).
pub fn to_transport_graph(
    net: &LandNetwork,
    state: &WorldState,
    lanes: &[WaterLane],
    river_threshold: Option<f64>,
) -> (TransportGraph, FxHashMap<u32, Vec<usize>>) {
    let rt = river_threshold.unwrap_or_else(|| river_threshold_for(state));
    let b = build_transport(net, state, lanes, rt);
    (b.graph, b.edges_of_link)
}

/// Settlement polity ids at the two ends of a link (0 when a settlement is missing or unclaimed).
pub fn end_polities(state: &WorldState, link: &LandLink) -> [u32; 2] {
    let mut a = 0;
    let mut b = 0;
    for s in &state.settlements {
        if s.id == link.from_settlement_id {
            a = s.polity_id;
        }
        if s.id == link.to_settlement_id {
            b = s.polity_id;
        }
    }
    [a, b]
}

/// Who pays for building edge u→v of a link whose end settlements belong to `ends`.
pub fn charge_build_cost(by_polity: &mut JsMap<u32, f64>, holder: u32, ends: [u32; 2], cost: f64) {
    let mut add = |id: u32, v: f64| {
        let prev = by_polity.get(&id).copied().unwrap_or(0.0);
        by_polity.insert(id, prev + v);
    };
    if holder != 0 {
        add(holder, cost);
        return;
    }
    // `[...new Set(ends.filter((p) => p !== 0))].sort((x, y) => x - y)`.
    let mut payers: Vec<u32> = Vec::with_capacity(2);
    for p in ends {
        if p != 0 && !payers.contains(&p) {
            payers.push(p);
        }
    }
    fmg_js::sort::v8_sort_copy(&mut payers, |x, y| x as f64 - y as f64);
    if payers.is_empty() {
        add(0, cost);
    } else {
        let n = payers.len() as f64;
        for p in payers {
            add(p, cost / n);
        }
    }
}

/// True when every edge of the link's current line is at `tier` or better.
pub fn link_is_at_least(net: &LandNetwork, link: &LandLink, tier: RoadSurface) -> bool {
    for k in 0..link.cells.len().saturating_sub(1) {
        if surface_rank(surface_of(net, link.cells[k], link.cells[k + 1])) < surface_rank(tier) {
            return false;
        }
    }
    true
}

/// `heap.pop()` as `(cell, key)`.
#[inline]
pub(crate) fn pop_cell(heap: &mut MinHeap) -> Option<(usize, f64)> {
    heap.pop().map(|(id, key)| (id as usize, key))
}

/// Length (km) of the shortest path between cells a and b over network edges at `tier` or better,
/// or Infinity when there is none no longer than `max_km`.
fn road_path_km(state: &WorldState, net: &LandNetwork, a: usize, b: usize, tier: RoadSurface, max_km: f64) -> f64 {
    let spatial = get_route_spatial_cache(state);
    let dist = &spatial.half_edge_dist_meters;
    crate::dense::with_f64_map(|best| {
        best.insert(a, 0.0);
        let mut heap = MinHeap::new();
        heap.push(a as u32, 0.0);
        while heap.size() > 0 {
            let (c, key) = pop_cell(&mut heap).unwrap();
            if key > best.get(c).unwrap() {
                continue;
            }
            if c == b {
                return key;
            }
            let Some(nbs) = net.road_graph.node_neighbors.get(&c) else { continue };
            for &nb in nbs.iter() {
                if surface_rank(surface_of(net, c, nb)) < surface_rank(tier) {
                    continue;
                }
                let d = key + dist[half_edge_index(state, c, nb)] as f64 / 1000.0;
                if d > max_km || d >= best.get(nb).unwrap_or(f64::INFINITY) {
                    continue;
                }
                best.insert(nb, d);
                heap.push(nb as u32, d);
            }
        }
        f64::INFINITY
    })
}

/// True when the link's two ends are joined by road at `tier` or better no longer than
/// REDUNDANT_DETOUR_RATIO times the link's current line.
pub fn ends_joined_by_road(state: &WorldState, net: &LandNetwork, link: &LandLink, tier: RoadSurface) -> bool {
    let spatial = get_route_spatial_cache(state);
    let dist = &spatial.half_edge_dist_meters;
    let mut km = 0.0;
    for k in 0..link.cells.len() - 1 {
        km += dist[half_edge_index(state, link.cells[k], link.cells[k + 1])] as f64 / 1000.0;
    }
    let a = link.cells[0];
    let b = link.cells[link.cells.len() - 1];
    road_path_km(state, net, a, b, tier, REDUNDANT_DETOUR_RATIO * km * (1.0 + 1e-12)).is_finite()
}

const RANKED: [RoadSurface; 3] = [RoadSurface::Trail, RoadSurface::UnpavedRoad, RoadSurface::PavedRoad];

/// Cheapest per-tonne cost between cells a and b over the network as it stands, or Infinity above
/// `bound`.
pub fn network_per_tonne(
    state: &WorldState,
    net: &LandNetwork,
    a: usize,
    b: usize,
    river_threshold: f64,
    bound: f64,
) -> f64 {
    crate::dense::with_f64_map(|best| {
        let mut heap = MinHeap::new();
        for r in 0..3 {
            best.insert(a * 3 + r, 0.0);
            heap.push((a * 3 + r) as u32, 0.0);
        }
        while heap.size() > 0 {
            let (id, key) = pop_cell(&mut heap).unwrap();
            if key > best.get(id).unwrap() {
                continue;
            }
            let c = id / 3;
            let rank = id - c * 3;
            if c == b {
                return key;
            }
            let Some(nbs) = net.road_graph.node_neighbors.get(&c) else { continue };
            for &nb in nbs.iter() {
                let surface = surface_of(net, c, nb);
                let i = half_edge_index(state, c, nb);
                let step = per_tonne_cost(state, c, nb, i, surface, || {
                    trail_terrain_factor(state, net, c, nb, i, river_threshold, b, false)
                }) + if c == a { 0.0 } else { surface_change(RANKED[rank], surface) };
                let d = key + step;
                let next = nb * 3 + surface_rank(surface) as usize;
                if d > bound || d >= best.get(next).unwrap_or(f64::INFINITY) {
                    continue;
                }
                best.insert(next, d);
                heap.push(next as u32, d);
            }
        }
        f64::INFINITY
    })
}

/// Mesh half-edge index from u to v, or -1 when they are not neighbours.
pub fn mesh_step(state: &WorldState, u: usize, v: usize) -> i64 {
    let mesh = &state.mesh;
    for i in mesh.cell_neighbor_offsets[u] as usize..mesh.cell_neighbor_offsets[u + 1] as usize {
        if mesh.cell_neighbor_ids[i] as usize == v {
            return i as i64;
        }
    }
    -1
}

/// Fix round 1, rule 2: a line that passes next to a settlement cell without entering it is bent
/// through it (see the TS). `buildable(net, u, v, i, tier)` and `window_tier(net, p, a, b)` read the
/// network as it stands; the crossing check may update `net.road_graph`'s memo.
pub fn through_towns_on_the_way(
    state: &WorldState,
    net: &mut LandNetwork,
    path: &[usize],
    settlement_cells: &FxHashSet<usize>,
    buildable: &dyn Fn(&LandNetwork, usize, usize, usize, RoadSurface) -> bool,
    window_tier: &dyn Fn(&LandNetwork, &[usize], usize, usize) -> Option<RoadSurface>,
) -> (Vec<usize>, JsMap<RoadEdgeKey, RoadSurface>) {
    let mesh = &state.mesh;
    let mut p: Vec<usize> = path.to_vec();
    let mut raised: JsMap<RoadEdgeKey, RoadSurface> = js_map();
    let empty: SettlementByCell = js_map();

    let ok = |net: &mut LandNetwork, tier: RoadSurface, u: usize, v: usize| -> bool {
        let i = mesh_step(state, u, v);
        if i < 0 || !is_dry_land_cell(state, v) {
            return false;
        }
        let i = i as usize;
        if net.road_graph.edges.contains(&road_edge_key(u, v)) {
            return buildable(net, u, v, i, tier);
        }
        if !has_dry_cell_crossing(state, u, v, &empty) {
            return false;
        }
        !net.road_graph.would_cross_existing_at(u, v, i) && buildable(net, u, v, i, tier)
    };

    // `near`: a Set, iterated after a numeric sort, so only membership matters.
    let mut near: FxHashSet<usize> = FxHashSet::default();
    for &c in &p {
        for i in mesh.cell_neighbor_offsets[c] as usize..mesh.cell_neighbor_offsets[c + 1] as usize {
            let nb = mesh.cell_neighbor_ids[i] as usize;
            if settlement_cells.contains(&nb) {
                near.insert(nb);
            }
        }
    }

    // Shortest mesh path of at most three steps from `from` to `to` over allowed steps.
    let leg = |net: &mut LandNetwork, tier: RoadSurface, from: usize, to: usize, avoid: &FxHashSet<usize>| -> Option<Vec<usize>> {
        let mut frontier: Vec<Vec<usize>> = vec![vec![from]];
        let mut seen: FxHashSet<usize> = FxHashSet::default();
        seen.insert(from);
        for _depth in 0..3 {
            let mut next: Vec<Vec<usize>> = Vec::new();
            for route in &frontier {
                let c = route[route.len() - 1];
                for i in mesh.cell_neighbor_offsets[c] as usize..mesh.cell_neighbor_offsets[c + 1] as usize {
                    let x = mesh.cell_neighbor_ids[i] as usize;
                    if x == to {
                        if ok(net, tier, c, to) {
                            let mut r = route.clone();
                            r.push(to);
                            return Some(r);
                        }
                        continue;
                    }
                    if seen.contains(&x) || avoid.contains(&x) || settlement_cells.contains(&x) || !ok(net, tier, c, x) {
                        continue;
                    }
                    seen.insert(x);
                    let mut r = route.clone();
                    r.push(x);
                    next.push(r);
                }
            }
            frontier = next;
        }
        None
    };

    let mut towns: Vec<usize> = near.into_iter().collect();
    fmg_js::sort::v8_sort_copy(&mut towns, |a, b| a as f64 - b as f64);
    for town in towns {
        if p.contains(&town) {
            continue;
        }
        let mut adjacent: Vec<usize> = Vec::new();
        for (k, &c) in p.iter().enumerate() {
            if mesh_step(state, c, town) >= 0 {
                adjacent.push(k);
            }
        }
        if adjacent.is_empty() {
            continue;
        }
        let first = adjacent[0] as i64;
        let last = adjacent[adjacent.len() - 1] as i64;
        let mut done = false;
        let mut widen = 0i64;
        while widen <= 3 && !done {
            let mut da = 0i64;
            while da <= widen && !done {
                let a = first - da;
                let b = last + (widen - da);
                da += 1;
                if a < 0 || b > p.len() as i64 - 1 || a == b {
                    continue;
                }
                let (a, b) = (a as usize, b as usize);
                let Some(tier) = window_tier(net, &p, a, b) else { continue };
                let mut avoid: FxHashSet<usize> = p.iter().copied().collect();
                let Some(in_leg) = leg(net, tier, p[a], town, &avoid) else { continue };
                for &c in &in_leg {
                    avoid.insert(c);
                }
                let Some(out_leg) = leg(net, tier, town, p[b], &avoid) else { continue };
                let mut leg_cells: Vec<usize> = in_leg.clone();
                leg_cells.extend_from_slice(&out_leg[1..]);
                for q in 0..leg_cells.len() - 1 {
                    raised.insert(road_edge_key(leg_cells[q], leg_cells[q + 1]), tier);
                }
                let mut np: Vec<usize> = p[..a].to_vec();
                np.extend_from_slice(&in_leg);
                np.extend_from_slice(&out_leg[1..out_leg.len() - 1]);
                np.extend_from_slice(&p[b..]);
                p = np;
                done = true;
            }
            widen += 1;
        }
    }
    (p, raised)
}
