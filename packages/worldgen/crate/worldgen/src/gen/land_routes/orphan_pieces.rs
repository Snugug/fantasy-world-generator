//! Orphan land-network chain extraction (`orphan_pieces`) split out of `emit_land_routes.rs`.

use super::road_components::Piece;
use crate::gen::land_network::{LandNetwork, RoadSurface};
use crate::gen::min_heap::MinHeap;
use crate::gen::road_graph::{road_edge_key, RoadEdgeKey};
use fmg_js::collections::js_map;
use fmg_js::JsMap;
use rustc_hash::{FxHashMap, FxHashSet};

/// Nearest settlement over the road graph from `start` (by edge length, ties by id), skipping `exclude`.
pub(crate) fn nearest_settlement_over_network(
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

fn edge_key_string(key: &RoadEdgeKey) -> String {
    format!("{}:{}", key.0, key.1)
}

/// Network edges that belong to no link and are not pinned, cut into chains.
pub(crate) fn orphan_pieces(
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
