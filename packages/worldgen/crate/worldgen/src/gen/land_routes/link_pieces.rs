//! The pieces of road `emit_land_routes` makes routes of: each link cut at its settlements and where
//! its surface changes, over the edges it owns (the first link by id to use an unpinned edge owns it).

use super::road_components::Piece;
use crate::core::geo::haversine_meters;
use crate::core::{Settlement, WorldState};
use crate::gen::land_network::{LandLink, LandNetwork, RoadSurface};
use crate::gen::road_graph::{road_edge_key, RoadEdgeKey, SettlementByCell};
use fmg_js::collections::js_map;
use rustc_hash::FxHashMap;

/// The first settlement listed in each cell, and the lowest settlement id in each cell.
pub(super) fn settlements_by_cell(state: &WorldState) -> (SettlementByCell<'_>, FxHashMap<usize, u32>) {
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
    (settlement_by_cell, settlement_id_at_cell)
}

/// The links in id order, and the link owning each unpinned edge: the first, in that order, to use it.
pub(super) fn link_edge_owners(net: &LandNetwork) -> (Vec<usize>, FxHashMap<RoadEdgeKey, u32>) {
    let mut link_order: Vec<usize> = (0..net.links.len()).collect();
    link_order.sort_by(|&a, &b| crate::ord(net.links[a].id as f64 - net.links[b].id as f64));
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
    (link_order, owner_of)
}

/// Per cell of a link of `n` cells, the settlement at it or else the last one before it (`prev`),
/// and the settlement at it or else the next one after it (`next`). Both ends have one.
fn settlements_around(n: usize, settlement_at: impl Fn(usize) -> Option<u32>) -> (Vec<u32>, Vec<u32>) {
    // `prevSettlement[k] = settlementAt(k) ?? prevSettlement[k - 1]` (always defined at the ends).
    let mut prev_settlement: Vec<u32> = vec![0; n];
    let mut next_settlement: Vec<u32> = vec![0; n];
    for k in 0..n {
        prev_settlement[k] = settlement_at(k).unwrap_or_else(|| prev_settlement[k - 1]);
    }
    for k in (0..n).rev() {
        next_settlement[k] = settlement_at(k).unwrap_or_else(|| next_settlement[k + 1]);
    }
    (prev_settlement, next_settlement)
}

/// Appends the pieces of `link` to `pieces`: maximal single-surface runs of the edges it owns, cut at
/// every settlement on it.
pub(super) fn link_pieces(
    link: &LandLink,
    owner_of: &FxHashMap<RoadEdgeKey, u32>,
    settlement_id_at_cell: &FxHashMap<usize, u32>,
    surface_of: &dyn Fn(&RoadEdgeKey) -> RoadSurface,
    pieces: &mut Vec<Piece>,
) {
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
    let (prev_settlement, next_settlement) = settlements_around(n, &settlement_at);
    let mut start: i64 = -1;
    let mut surface = RoadSurface::Trail;
    let flush = |end: usize, start: &mut i64, surface: RoadSurface, pieces: &mut Vec<Piece>| {
        if *start < 0 {
            return;
        }
        let s = *start as usize;
        pieces.push(Piece { cells: cells[s..=end].to_vec(), surface, from_settlement_id: prev_settlement[s], to_settlement_id: next_settlement[end] });
        *start = -1;
    };
    for k in 0..n.saturating_sub(1) {
        if k > 0 && settlement_at(k).is_some() {
            flush(k, &mut start, surface, pieces);
        }
        let key = road_edge_key(cells[k], cells[k + 1]);
        if owner_of.get(&key) != Some(&(link.id as u32)) {
            flush(k, &mut start, surface, pieces);
            continue;
        }
        let s = surface_of(&key);
        if start >= 0 && s != surface {
            flush(k, &mut start, surface, pieces);
        }
        if start < 0 {
            start = k as i64;
            surface = s;
        }
    }
    flush(n - 1, &mut start, surface, pieces);
}

/// The settlement nearest settlement `id` (the lower id on a tie); `by_id` finds `id`'s settlement.
pub(super) fn nearest_other_settlement(state: &WorldState, by_id: &FxHashMap<u32, &Settlement>, id: u32) -> Option<u32> {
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
}
