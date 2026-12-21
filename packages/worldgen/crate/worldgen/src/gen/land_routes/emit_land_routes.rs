//! Implements `emit_land_routes` for land routes.

use super::link_pieces::{link_edge_owners, link_pieces, nearest_other_settlement, settlements_by_cell};
use super::orphan_pieces::orphan_pieces;
use super::road_components::{
    assemble_road_coords, build_road_chains, busiest_lane_tonnes, scale_traffic, Piece, RoadChain, LAND_MILITARY_PLACEHOLDER,
    LAND_PILGRIMAGE_PLACEHOLDER,
};
use crate::core::{Route, RouteMedium, RouteTraffic, Settlement, WorldState};
use crate::gen::economy_trade::TrafficByClass;
use crate::gen::land_network::{LandNetwork, RoadSurface};
use crate::gen::polities::rendered_dry_land_index::get_rendered_dry_land_index;
use crate::gen::road_economy::{EdgeSurfacesExt, RoadEconomyResult};
use crate::gen::road_graph::lake_dry_index::get_lake_polygon_index;
use crate::gen::road_graph::{
    get_river_crossing_index, get_route_spatial_cache, half_edge_index, road_edge_key,
    sanitize_and_bridge_land_route_with, smooth_single_road_chain_coords, BridgedLandRoute, RoadEdgeKey, SettlementByCell,
};
use crate::jsb::{Float32Array, Uint32Array};
use rayon::prelude::*;
use rustc_hash::{FxHashMap, FxHashSet};
use std::rc::Rc;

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
    let (settlement_by_cell, settlement_id_at_cell) = settlements_by_cell(state);
    let surface_of = |key: &RoadEdgeKey| -> RoadSurface { net.surface_of_edge.surface(key).unwrap_or(RoadSurface::Trail) };
    let (link_order, owner_of) = link_edge_owners(net);
    let mut pieces: Vec<Piece> = Vec::new();
    for &li in &link_order {
        link_pieces(&net.links[li], &owner_of, &settlement_id_at_cell, &surface_of, &mut pieces);
    }
    // `new Map(settlements.map(s => [s.id, s]))`: the last settlement with an id wins.
    let mut by_id: FxHashMap<u32, &Settlement> = FxHashMap::default();
    for s in &state.settlements {
        by_id.insert(s.id, s);
    }
    let owned: FxHashSet<RoadEdgeKey> = owner_of.keys().copied().collect();
    let mut existing_pairs: FxHashSet<(u32, u32)> = FxHashSet::default();
    for p in &pieces {
        existing_pairs.insert((p.from_settlement_id.min(p.to_settlement_id), p.from_settlement_id.max(p.to_settlement_id)));
    }
    for l in &net.links {
        existing_pairs.insert((l.from_settlement_id.min(l.to_settlement_id), l.from_settlement_id.max(l.to_settlement_id)));
    }
    let mut owned_nodes: FxHashSet<usize> = FxHashSet::default();
    for &(u, v) in owned.iter().chain(net.pinned_edges.iter()) {
        owned_nodes.insert(u);
        owned_nodes.insert(v);
    }
    let nearest_other = |id: u32| nearest_other_settlement(state, &by_id, id);
    pieces.extend(orphan_pieces(net, &owned, &existing_pairs, &owned_nodes, &settlement_id_at_cell, &surface_of, &nearest_other));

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
    let tonnage = piece_tonnage(state, result, &pieces);
    let mut max_tonnes = busiest_lane_tonnes(result);
    for t in &tonnage {
        max_tonnes = f64::max(max_tonnes, t.market + t.goods + t.state);
    }
    let bridged_all = bridged_piece_lines(state, net, &chain_by_edge, &settlement_by_cell, &pieces);
    let routes: Vec<Route> = pieces
        .iter()
        .zip(bridged_all)
        .enumerate()
        .map(|(i, (piece, bridged))| piece_route(piece, bridged, &tonnage[i], next_route_id + i as u32, max_tonnes))
        .collect();
    (routes, max_tonnes)
}

/// Per piece, the traffic of each class averaged over its length.
fn piece_tonnage(state: &WorldState, result: &RoadEconomyResult, pieces: &[Piece]) -> Vec<TrafficByClass> {
    let spatial = get_route_spatial_cache(state);
    let half_edge_meters = &spatial.half_edge_dist_meters;
    pieces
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
        .collect()
}

/// Each piece's drawn line, bridged over the rivers it crosses (pieces in parallel when 16 or more).
fn bridged_piece_lines(
    state: &WorldState,
    net: &LandNetwork,
    chain_by_edge: &FxHashMap<RoadEdgeKey, Rc<RoadChain>>,
    settlement_by_cell: &SettlementByCell,
    pieces: &[Piece],
) -> Vec<BridgedLandRoute> {
    let road_degree = |c: usize| net.road_graph.node_neighbors.get(&c).map_or(0, |n| n.len());
    let raw_per_piece: Vec<(Float32Array, bool)> = pieces
        .iter()
        .map(|piece| {
            let raw_coords = assemble_road_coords(state, chain_by_edge, settlement_by_cell, &piece.cells, &road_degree).unwrap_or_else(|| {
                let pts = smooth_single_road_chain_coords(state, &piece.cells, settlement_by_cell);
                let mut flat: Vec<f32> = Vec::with_capacity(pts.len() * 2);
                for p in pts {
                    flat.push(p[0] as f32);
                    flat.push(p[1] as f32);
                }
                Float32Array::from(flat)
            });
            (raw_coords, piece.surface == RoadSurface::PavedRoad)
        })
        .collect();
    let river_idx_rc = get_river_crossing_index(state);
    let dry_idx_rc = get_rendered_dry_land_index(state);
    let _lake_idx_warm = get_lake_polygon_index(state);
    let river_idx = river_idx_rc.as_ref();
    let dry_idx = dry_idx_rc.as_ref();
    let bridge = |(rc, is_paved): &(Float32Array, bool)| sanitize_and_bridge_land_route_with(state, river_idx, dry_idx, &rc[..], *is_paved);
    if raw_per_piece.len() >= 16 {
        raw_per_piece.par_iter().map(bridge).collect::<Vec<_>>()
    } else {
        raw_per_piece.iter().map(bridge).collect::<Vec<_>>()
    }
}

/// The route of `piece`, drawn along `bridged`, carrying `t`.
fn piece_route(piece: &Piece, bridged: BridgedLandRoute, t: &TrafficByClass, id: u32, max_tonnes: f64) -> Route {
    Route {
        id,
        medium: RouteMedium::Land,
        surface: Some(piece.surface),
        cell_path: Uint32Array::from(piece.cells.iter().map(|&c| c as u32).collect::<Vec<u32>>()),
        coordinates: bridged.coordinates,
        tunnel_spans: None,
        shared_spans: None,
        bridge_spans: if bridged.bridge_spans.is_empty() { None } else { Some(bridged.bridge_spans) },
        ferry_spans: if bridged.ferry_spans.is_empty() { None } else { Some(bridged.ferry_spans) },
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
    }
}
