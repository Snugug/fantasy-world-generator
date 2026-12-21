//! Orphan land-network chain extraction (`orphan_pieces`) split out of `emit_land_routes.rs`.

use super::road_components::Piece;
use crate::gen::land_network::{LandNetwork, RoadSurface};
use crate::gen::min_heap::MinHeap;
use crate::gen::road_graph::{road_edge_key, RoadEdgeKey};
use rustc_hash::{FxHashMap, FxHashSet};
use std::collections::BTreeMap;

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

fn build_orphan_adjacency(net: &LandNetwork, owned: &FxHashSet<RoadEdgeKey>) -> BTreeMap<usize, Vec<usize>> {
    let mut orphan_adj: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
    for key in &net.road_graph.edges {
        if owned.contains(key) || net.pinned_edges.contains(key) {
            continue;
        }
        let (u, v) = (key.0, key.1);
        orphan_adj.entry(u).or_default().push(v);
        orphan_adj.entry(v).or_default().push(u);
    }
    for list in orphan_adj.values_mut() {
        list.sort_unstable();
    }
    orphan_adj
}

fn is_orphan_break_cell(
    net: &LandNetwork,
    orphan_adj: &BTreeMap<usize, Vec<usize>>,
    settlement_id_at_cell: &FxHashMap<usize, u32>,
    surface_of: impl Fn(&RoadEdgeKey) -> RoadSurface,
    c: usize,
) -> bool {
    let nbs = &orphan_adj[&c];
    if nbs.len() != 2 || settlement_id_at_cell.contains_key(&c) {
        return true;
    }
    if net.road_graph.node_neighbors.get(&c).map_or(0, |s| s.len()) != 2 {
        return true;
    }
    surface_of(&road_edge_key(c, nbs[0])) != surface_of(&road_edge_key(c, nbs[1]))
}

fn walk_orphan_chain(
    orphan_adj: &BTreeMap<usize, Vec<usize>>,
    is_break: impl Fn(usize) -> bool,
    visited: &mut FxHashSet<RoadEdgeKey>,
    start: usize,
    first: usize,
) -> Vec<usize> {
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
    cells
}

/// Network edges that belong to no link and are not pinned, cut into chains.
/// Never emits a parallel duplicate for a settlement pair already linked directly unless the chain
/// reaches an otherwise unreached settlement.
#[allow(clippy::too_many_arguments)]
pub(crate) fn orphan_pieces(
    net: &LandNetwork,
    owned: &FxHashSet<RoadEdgeKey>,
    existing_pairs: &FxHashSet<(u32, u32)>,
    owned_nodes: &FxHashSet<usize>,
    settlement_id_at_cell: &FxHashMap<usize, u32>,
    surface_of: impl Fn(&RoadEdgeKey) -> RoadSurface,
    nearest_other_settlement: impl Fn(u32) -> Option<u32>,
) -> Vec<Piece> {
    let orphan_adj = build_orphan_adjacency(net, owned);
    if orphan_adj.is_empty() {
        return Vec::new();
    }
    let is_break = |c: usize| is_orphan_break_cell(net, &orphan_adj, settlement_id_at_cell, &surface_of, c);

    let mut visited: FxHashSet<RoadEdgeKey> = FxHashSet::default();
    let mut chains: Vec<Vec<usize>> = Vec::new();
    for (&c, nbs) in &orphan_adj {
        if !is_break(c) {
            continue;
        }
        for &nb in nbs {
            if !visited.contains(&road_edge_key(c, nb)) {
                chains.push(walk_orphan_chain(&orphan_adj, &is_break, &mut visited, c, nb));
            }
        }
    }
    for (&c, nbs) in &orphan_adj {
        for &nb in nbs {
            if !visited.contains(&road_edge_key(c, nb)) {
                chains.push(walk_orphan_chain(&orphan_adj, &is_break, &mut visited, c, nb));
            }
        }
    }

    let mut emitted_pairs: FxHashSet<(u32, u32)> = existing_pairs.clone();
    let mut pieces: Vec<Piece> = Vec::new();
    for cells in chains {
        let Some(from) = nearest_settlement_over_network(net, settlement_id_at_cell, cells[0], -1) else { continue };
        let to = nearest_settlement_over_network(net, settlement_id_at_cell, cells[cells.len() - 1], from as i64)
            .or_else(|| nearest_other_settlement(from));
        let Some(to) = to else { continue };
        if to == from {
            continue;
        }
        let pair = (from.min(to), from.max(to));
        let reaches_unreached = cells
            .iter()
            .any(|c| settlement_id_at_cell.contains_key(c) && !owned_nodes.contains(c));
        if emitted_pairs.contains(&pair) && !reaches_unreached {
            continue;
        }
        emitted_pairs.insert(pair);
        let surface = surface_of(&road_edge_key(cells[0], cells[1]));
        pieces.push(Piece { cells, surface, from_settlement_id: from, to_settlement_id: to });
    }
    pieces
}
