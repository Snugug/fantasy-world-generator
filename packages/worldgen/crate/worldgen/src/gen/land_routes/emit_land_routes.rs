//! Port of packages/generator/src/land-routes/emit-land-routes.ts.

use crate::gen::road_economy::EdgeSurfacesExt;
use super::road_components::{
    assemble_road_coords, build_road_chains, busiest_lane_tonnes, scale_traffic, Piece, LAND_MILITARY_PLACEHOLDER,
    LAND_PILGRIMAGE_PLACEHOLDER,
};
use crate::core::{Route, RouteMedium, RouteTraffic, Settlement, WorldState};
use crate::gen::det_geo::haversine_meters;
use crate::gen::economy_trade::TrafficByClass;
use crate::gen::land_network::{LandNetwork, RoadSurface};
use crate::gen::min_heap::MinHeap;
use crate::gen::road_economy::RoadEconomyResult;
use crate::gen::road_graph::{
    get_route_spatial_cache, half_edge_index, road_edge_key, smooth_single_road_chain_coords, RoadEdgeKey, SettlementByCell,
};
use fmg_js::collections::js_map;
use fmg_js::jsb::{Float32Array, Uint32Array};
use fmg_js::JsMap;
use rustc_hash::{FxHashMap, FxHashSet};

/// Nearest settlement over the road graph from `start` (by edge length, ties by id), skipping `exclude`.
fn nearest_settlement_over_network(
    net: &LandNetwork,
    settlement_id_at_cell: &FxHashMap<usize, u32>,
    start: usize,
    exclude: i64,
) -> Option<u32> {
    let mut dist: FxHashMap<usize, f64> = FxHashMap::default();
    dist.insert(start, 0.0);
    let mut heap = MinHeap::new();
    heap.push(start as u32, 0.0);
    let mut best: Option<(u32, f64)> = None;
    while heap.size() > 0 {
        let (cell, key) = heap.pop().unwrap();
        let cell = cell as usize;
        if key > dist[&cell] {
            continue;
        }
        if let Some((_, bd)) = best {
            if key > bd {
                break;
            }
        }
        if let Some(&sid) = settlement_id_at_cell.get(&cell) {
            if sid as i64 != exclude && best.is_none_or(|(bid, bd)| key < bd || sid < bid) {
                best = Some((sid, key));
                continue;
            }
        }
        if let Some(list) = net.road_graph.node_neighbor_dists.get(&cell) {
            for nd in list {
                let d = key + nd.dist;
                if d < dist.get(&nd.to).copied().unwrap_or(f64::INFINITY) {
                    dist.insert(nd.to, d);
                    heap.push(nd.to as u32, d);
                }
            }
        }
    }
    best.map(|(id, _)| id)
}

/// `${key}` of a road edge key, `"low:high"`, for the TS default (string) sort of `roadGraph.edges`.
fn edge_key_string(key: &RoadEdgeKey) -> String {
    format!("{}:{}", key.0, key.1)
}

/// Network edges that belong to no link and are not pinned, cut into chains (see the TS).
fn orphan_pieces(
    net: &LandNetwork,
    owned: &FxHashSet<RoadEdgeKey>,
    settlement_id_at_cell: &FxHashMap<usize, u32>,
    surface_of: &dyn Fn(&RoadEdgeKey) -> RoadSurface,
    nearest_other_settlement: &dyn Fn(u32) -> Option<u32>,
) -> Vec<Piece> {
    let mut keyed: Vec<(String, RoadEdgeKey)> = net.road_graph.edges.iter().map(|k| (edge_key_string(k), *k)).collect();
    fmg_js::sort::sort_by(&mut keyed, |a, b| match fmg_js::sort::cmp_str_js(&a.0, &b.0) {
        std::cmp::Ordering::Less => -1.0,
        std::cmp::Ordering::Equal => 0.0,
        std::cmp::Ordering::Greater => 1.0,
    });
    let mut orphan_adj: JsMap<usize, Vec<usize>> = js_map();
    for (_, key) in &keyed {
        if owned.contains(key) || net.pinned_edges.contains(key) {
            continue;
        }
        let (u, v) = (key.0, key.1);
        orphan_adj.entry(u).or_default().push(v);
        orphan_adj.entry(v).or_default().push(u);
    }
    if orphan_adj.is_empty() {
        return Vec::new();
    }
    for list in orphan_adj.values_mut() {
        fmg_js::sort::v8_sort_copy(list, |a, b| a as f64 - b as f64);
    }

    let is_break = |c: usize| -> bool {
        let nbs = &orphan_adj[&c];
        if nbs.len() != 2 || settlement_id_at_cell.contains_key(&c) {
            return true;
        }
        if net.road_graph.node_neighbors.get(&c).map_or(0, |s| s.len()) != 2 {
            return true;
        }
        surface_of(&road_edge_key(c, nbs[0])) != surface_of(&road_edge_key(c, nbs[1]))
    };

    let mut visited: FxHashSet<RoadEdgeKey> = FxHashSet::default();
    let mut chains: Vec<Vec<usize>> = Vec::new();
    let mut walk = |visited: &mut FxHashSet<RoadEdgeKey>, start: usize, first: usize| {
        let mut cells = vec![start, first];
        visited.insert(road_edge_key(start, first));
        let mut prev = start;
        let mut curr = first;
        while !is_break(curr) {
            let next = orphan_adj[&curr].iter().copied().find(|&n| n != prev && !visited.contains(&road_edge_key(curr, n)));
            let Some(next) = next else { break };
            visited.insert(road_edge_key(curr, next));
            cells.push(next);
            prev = curr;
            curr = next;
        }
        chains.push(cells);
    };
    let mut cells_sorted: Vec<usize> = orphan_adj.keys().copied().collect();
    fmg_js::sort::v8_sort_copy(&mut cells_sorted, |a, b| a as f64 - b as f64);
    for &c in &cells_sorted {
        if !is_break(c) {
            continue;
        }
        for &nb in &orphan_adj[&c] {
            if !visited.contains(&road_edge_key(c, nb)) {
                walk(&mut visited, c, nb);
            }
        }
    }
    for &c in &cells_sorted {
        for &nb in &orphan_adj[&c] {
            if !visited.contains(&road_edge_key(c, nb)) {
                walk(&mut visited, c, nb);
            }
        }
    }

    let mut pieces: Vec<Piece> = Vec::new();
    for cells in chains {
        let Some(from) = nearest_settlement_over_network(net, settlement_id_at_cell, cells[0], -1) else { continue };
        let to = nearest_settlement_over_network(net, settlement_id_at_cell, cells[cells.len() - 1], from as i64)
            .or_else(|| nearest_other_settlement(from));
        let Some(to) = to else { continue };
        if to == from {
            continue;
        }
        let surface = surface_of(&road_edge_key(cells[0], cells[1]));
        pieces.push(Piece { cells, surface, from_settlement_id: from, to_settlement_id: to });
    }
    pieces
}

/// `classOfEdge` of emitLandRoutes: `p` (pinned), the owning link id, or `o`, with the surface.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum EdgeClass {
    Pinned(RoadSurface),
    Owned(u32, RoadSurface),
    Orphan(RoadSurface),
}

/// One Route per maximal single-surface run between consecutive settlements on a link (§6.8), plus
/// orphan network edges (see the TS). Returns the routes and the busiest tonnage.
pub fn emit_land_routes(state: &WorldState, result: &RoadEconomyResult, next_route_id: u32) -> (Vec<Route>, f64) {
    let net = &result.net;
    let mut settlement_by_cell: SettlementByCell = js_map();
    let mut settlement_id_at_cell: FxHashMap<usize, u32> = FxHashMap::default();
    for s in &state.settlements {
        let c = s.cell_id as usize;
        settlement_by_cell.entry(c).or_insert(s);
        match settlement_id_at_cell.get(&c) {
            Some(&prev) if s.id >= prev => {}
            _ => {
                settlement_id_at_cell.insert(c, s.id);
            }
        }
    }
    let surface_of = |key: &RoadEdgeKey| -> RoadSurface { net.surface_of_edge.surface(key).unwrap_or(RoadSurface::Trail) };

    let mut link_order: Vec<usize> = (0..net.links.len()).collect();
    fmg_js::sort::v8_sort_copy(&mut link_order, |a, b| net.links[a].id as f64 - net.links[b].id as f64);
    let mut owner_of: FxHashMap<RoadEdgeKey, u32> = FxHashMap::default();
    for &li in &link_order {
        let link = &net.links[li];
        for k in 0..link.cells.len().saturating_sub(1) {
            let key = road_edge_key(link.cells[k], link.cells[k + 1]);
            if !net.pinned_edges.contains(&key) {
                owner_of.entry(key).or_insert(link.id as u32);
            }
        }
    }

    let mut pieces: Vec<Piece> = Vec::new();
    for &li in &link_order {
        let link = &net.links[li];
        let cells = &link.cells;
        let n = cells.len();
        let settlement_at = |k: usize| -> Option<u32> {
            if k == 0 {
                Some(link.from_settlement_id)
            } else if k == n - 1 {
                Some(link.to_settlement_id)
            } else {
                settlement_id_at_cell.get(&cells[k]).copied()
            }
        };
        // `prevSettlement[k] = settlementAt(k) ?? prevSettlement[k - 1]` (always defined at the ends).
        let mut prev_settlement: Vec<u32> = vec![0; n];
        let mut next_settlement: Vec<u32> = vec![0; n];
        for k in 0..n {
            prev_settlement[k] = settlement_at(k).unwrap_or_else(|| prev_settlement[k - 1]);
        }
        for k in (0..n).rev() {
            next_settlement[k] = settlement_at(k).unwrap_or_else(|| next_settlement[k + 1]);
        }

        let mut start: i64 = -1;
        let mut surface = RoadSurface::Trail;
        let flush = |end: usize, start: &mut i64, surface: RoadSurface, pieces: &mut Vec<Piece>| {
            if *start < 0 {
                return;
            }
            let s = *start as usize;
            pieces.push(Piece {
                cells: cells[s..=end].to_vec(),
                surface,
                from_settlement_id: prev_settlement[s],
                to_settlement_id: next_settlement[end],
            });
            *start = -1;
        };
        for k in 0..n.saturating_sub(1) {
            if k > 0 && settlement_at(k).is_some() {
                flush(k, &mut start, surface, &mut pieces);
            }
            let key = road_edge_key(cells[k], cells[k + 1]);
            if owner_of.get(&key) != Some(&(link.id as u32)) {
                flush(k, &mut start, surface, &mut pieces);
                continue;
            }
            let s = surface_of(&key);
            if start >= 0 && s != surface {
                flush(k, &mut start, surface, &mut pieces);
            }
            if start < 0 {
                start = k as i64;
                surface = s;
            }
        }
        flush(n - 1, &mut start, surface, &mut pieces);
    }
    // `new Map(settlements.map(s => [s.id, s]))`: the last settlement with an id wins.
    let mut by_id: FxHashMap<u32, &Settlement> = FxHashMap::default();
    for s in &state.settlements {
        by_id.insert(s.id, s);
    }
    let nearest_other_settlement = |id: u32| -> Option<u32> {
        let a = by_id.get(&id)?;
        let mut best: Option<(u32, f64)> = None;
        for b in &state.settlements {
            if b.id == id {
                continue;
            }
            let d = haversine_meters(a.lon, a.lat, b.lon, b.lat, state.meta.planet_radius_meters);
            if best.is_none_or(|(bid, bd)| d < bd || (d == bd && b.id < bid)) {
                best = Some((b.id, d));
            }
        }
        best.map(|(id, _)| id)
    };
    let owned: FxHashSet<RoadEdgeKey> = owner_of.keys().copied().collect();
    pieces.extend(orphan_pieces(net, &owned, &settlement_id_at_cell, &surface_of, &nearest_other_settlement));

    let class_of_edge = |key: &RoadEdgeKey| -> EdgeClass {
        let s = surface_of(key);
        if net.pinned_edges.contains(key) {
            EdgeClass::Pinned(s)
        } else if let Some(&o) = owner_of.get(key) {
            EdgeClass::Owned(o, s)
        } else {
            EdgeClass::Orphan(s)
        }
    };
    let chain_by_edge = build_road_chains(state, net, &settlement_by_cell, &class_of_edge);

    let spatial = get_route_spatial_cache(state);
    let half_edge_meters = &spatial.half_edge_dist_meters;
    let tonnage: Vec<TrafficByClass> = pieces
        .iter()
        .map(|p| {
            let cells = &p.cells;
            let mut meters = 0.0;
            let mut acc = TrafficByClass::default();
            for k in 0..cells.len() - 1 {
                let len = half_edge_meters[half_edge_index(state, cells[k], cells[k + 1])] as f64;
                let t = result.edge_traffic.get(&road_edge_key(cells[k], cells[k + 1]));
                meters += len;
                let Some(t) = t else { continue };
                acc.market += t.market * len;
                acc.goods += t.goods * len;
                acc.state += t.state * len;
            }
            if meters > 0.0 {
                acc.market /= meters;
                acc.goods /= meters;
                acc.state /= meters;
            }
            acc
        })
        .collect();
    let mut max_tonnes = busiest_lane_tonnes(result);
    for t in &tonnage {
        max_tonnes = fmg_js::max(max_tonnes, t.market + t.goods + t.state);
    }

    let road_degree = |c: usize| net.road_graph.node_neighbors.get(&c).map_or(0, |n| n.len());
    let routes: Vec<Route> = pieces
        .iter()
        .enumerate()
        .map(|(i, piece)| {
            let t = &tonnage[i];
            let coords = assemble_road_coords(state, &chain_by_edge, &settlement_by_cell, &piece.cells, &road_degree).unwrap_or_else(|| {
                let pts = smooth_single_road_chain_coords(state, &piece.cells, &settlement_by_cell);
                let mut flat: Vec<f32> = Vec::with_capacity(pts.len() * 2);
                for p in pts {
                    flat.push(p[0] as f32);
                    flat.push(p[1] as f32);
                }
                Float32Array::from(flat)
            });
            Route {
                id: next_route_id + i as u32,
                medium: RouteMedium::Land,
                surface: Some(piece.surface),
                cell_path: Uint32Array::from(piece.cells.iter().map(|&c| c as u32).collect::<Vec<u32>>()),
                coordinates: coords,
                tunnel_spans: None,
                shared_spans: None,
                from_settlement_id: piece.from_settlement_id as i32,
                to_settlement_id: piece.to_settlement_id as i32,
                to_rural_site_id: None,
                traffic: RouteTraffic {
                    trade: scale_traffic(t.market + t.goods, max_tonnes),
                    administrative: scale_traffic(t.state, max_tonnes),
                    pilgrimage: LAND_PILGRIMAGE_PLACEHOLDER,
                    military: LAND_MILITARY_PLACEHOLDER,
                },
                pinned: false,
                length_meters: None,
                surface_before_rail: None,
                key_order: Vec::new(),
            }
        })
        .collect();
    (routes, max_tonnes)
}
