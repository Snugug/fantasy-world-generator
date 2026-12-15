//! Port of packages/generator/src/land-routes/emit-land-routes.ts.

use super::orphan_pieces::orphan_pieces;
use super::road_components::{
    assemble_road_coords, build_road_chains, busiest_lane_tonnes, scale_traffic, Piece, LAND_MILITARY_PLACEHOLDER,
    LAND_PILGRIMAGE_PLACEHOLDER,
};
use crate::core::{Route, RouteMedium, RouteTraffic, Settlement, WorldState};
use crate::gen::det_geo::haversine_meters;
use crate::gen::economy_trade::TrafficByClass;
use crate::gen::land_network::RoadSurface;
use crate::gen::polities::rendered_dry_land_index::get_rendered_dry_land_index;
use crate::gen::road_economy::{EdgeSurfacesExt, RoadEconomyResult};
use crate::gen::road_graph::lake_dry_index::get_lake_polygon_index;
use crate::gen::road_graph::{
    get_river_crossing_index, get_route_spatial_cache, half_edge_index, road_edge_key,
    sanitize_and_bridge_land_route_with, smooth_single_road_chain_coords, RoadEdgeKey, SettlementByCell,
};
use fmg_js::collections::js_map;
use fmg_js::jsb::{Float32Array, Uint32Array};
#[cfg(feature = "parallel")]
use rayon::prelude::*;
use rustc_hash::{FxHashMap, FxHashSet};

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
    let raw_per_piece: Vec<(Float32Array, bool)> = pieces
        .iter()
        .map(|piece| {
            let raw_coords = assemble_road_coords(state, &chain_by_edge, &settlement_by_cell, &piece.cells, &road_degree).unwrap_or_else(|| {
                let pts = smooth_single_road_chain_coords(state, &piece.cells, &settlement_by_cell);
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
    #[cfg(feature = "parallel")]
    let bridged_all = if raw_per_piece.len() >= 16 {
        raw_per_piece
            .par_iter()
            .map(|(rc, is_paved)| sanitize_and_bridge_land_route_with(state, river_idx, dry_idx, &rc[..], *is_paved))
            .collect::<Vec<_>>()
    } else {
        raw_per_piece
            .iter()
            .map(|(rc, is_paved)| sanitize_and_bridge_land_route_with(state, river_idx, dry_idx, &rc[..], *is_paved))
            .collect::<Vec<_>>()
    };
    #[cfg(not(feature = "parallel"))]
    let bridged_all = raw_per_piece
        .iter()
        .map(|(rc, is_paved)| sanitize_and_bridge_land_route_with(state, river_idx, dry_idx, &rc[..], *is_paved))
        .collect::<Vec<_>>();
    let routes: Vec<Route> = pieces
        .iter()
        .zip(bridged_all)
        .enumerate()
        .map(|(i, (piece, bridged))| {
            let t = &tonnage[i];
            Route {
                id: next_route_id + i as u32,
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
                key_order: Vec::new(),
            }
        })
        .collect();
    (routes, max_tonnes)
}
