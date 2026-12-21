//! Town-bending road tidy pass and memoized median dry-edge length helper.

use super::{surface_of, surface_rank};
use super::find_upgrade_line::{edge_keys_of, prune_unused_edges, settle_surfaces};
use super::run_paved_step::links_by_id;
use super::through_towns_on_the_way::through_towns_on_the_way;
use crate::core::WorldState;
use crate::gen::land_network::{build_cost, LandNetwork, RoadSurface};
use crate::gen::road_economy::EdgeSurfacesExt;
use crate::gen::road_graph::{get_route_spatial_cache, is_dry_land_cell, road_edge_key, RouteSpatialCache};
use rustc_hash::FxHashSet;
use std::cell::RefCell;
use std::rc::{Rc, Weak};

/// The lowest surface among the edges of link `li`.
fn lowest_surface_of_link(net: &LandNetwork, li: usize) -> RoadSurface {
    let mut link_tier = RoadSurface::PavedRoad;
    let link = &net.links[li];
    for k in 0..link.cells.len() - 1 {
        let sf = net
            .surface_of_edge
            .surface(&road_edge_key(link.cells[k], link.cells[k + 1]))
            .unwrap_or(RoadSurface::Trail);
        if surface_rank(sf) < surface_rank(link_tier) {
            link_tier = sf;
        }
    }
    link_tier
}

/// Fix round 1, rule 2 after the fact (see the TS). Returns the number of lines bent.
pub fn bend_lines_through_towns(state: &WorldState, net: &mut LandNetwork, river_threshold: f64) -> u32 {
    let settlement_cells: FxHashSet<usize> = state.settlements.iter().map(|s| s.cell_id as usize).collect();
    let mut bent = 0u32;
    for li in links_by_id(net) {
        let link_tier = lowest_surface_of_link(net, li);
        if link_tier == RoadSurface::Trail {
            continue;
        }
        let window_tier = |net: &LandNetwork, p: &[usize], a: usize, b: usize| -> Option<RoadSurface> {
            let mut t = link_tier;
            for k in a..b {
                let key = road_edge_key(p[k], p[k + 1]);
                if net.pinned_edges.contains(&key) {
                    return None;
                }
                let sf = net.surface_of_edge.surface(&key).unwrap_or(RoadSurface::Trail);
                if surface_rank(sf) < surface_rank(t) {
                    t = sf;
                }
            }
            if t == RoadSurface::Trail {
                None
            } else {
                Some(t)
            }
        };
        let link_cells = net.links[li].cells.clone();
        let (cells, raised) = through_towns_on_the_way(
            state,
            net,
            &link_cells,
            &settlement_cells,
            |net, u, v, i, t| {
                t != RoadSurface::Trail
                    && (surface_rank(surface_of(net, u, v)) >= surface_rank(t)
                        || build_cost(state, u, v, i, t, river_threshold).is_finite())
            },
            window_tier,
        );
        if raised.is_empty() {
            continue;
        }
        net.road_graph.add_path(state, &cells);
        for (&key, &t) in &raised {
            if surface_rank(net.surface_of_edge.surface(&key).unwrap_or(RoadSurface::Trail)) < surface_rank(t) {
                net.surface_of_edge.set(key, t);
            }
        }
        let before = std::mem::replace(&mut net.links[li].cells, cells);
        let keys = edge_keys_of(&before);
        settle_surfaces(net, &keys, None);
        prune_unused_edges(state, net, &keys, None);
        bent += 1;
    }
    bent
}

pub const SMALL_LOOP_EDGES: f64 = 7.0;

thread_local! {
    static MEDIAN_EDGE_KM: RefCell<Option<(Weak<RouteSpatialCache>, f64)>> = const { RefCell::new(None) };
}

/// Median length (km) of a half-edge between two dry land cells (memoised per spatial cache).
pub fn median_dry_edge_km(state: &WorldState) -> f64 {
    let spatial = get_route_spatial_cache(state);
    let hit = MEDIAN_EDGE_KM.with(|c| {
        c.borrow().as_ref().filter(|(w, _)| std::ptr::eq(w.as_ptr(), Rc::as_ptr(&spatial))).map(|(_, km)| *km)
    });
    if let Some(km) = hit {
        return km;
    }
    let mesh = &state.mesh;
    let mut all: Vec<f64> = Vec::new();
    for u in 0..mesh.cell_count as usize {
        if !is_dry_land_cell(state, u) {
            continue;
        }
        for i in mesh.cell_neighbor_offsets[u] as usize..mesh.cell_neighbor_offsets[u + 1] as usize {
            if is_dry_land_cell(state, mesh.cell_neighbor_ids[i] as usize) {
                all.push(spatial.half_edge_dist_meters[i] as f64);
            }
        }
    }
    all.sort_by(f64::total_cmp);
    let km = if all.is_empty() { 0.0 } else { all[all.len() >> 1] / 1000.0 };
    MEDIAN_EDGE_KM.with(|c| *c.borrow_mut() = Some((Rc::downgrade(&spatial), km)));
    km
}
