//! Town-bending road tidy pass and memoized median dry-edge length helper.

use super::{surface_of, surface_rank};
use super::find_upgrade_line::{build_edge_users, edge_keys_of, move_link, prune_unused_edges, settle_surfaces, EdgeUsers};
use super::run_paved_step::links_by_id;
use super::settlement_cells_cache::settlement_cells_for;
use super::through_towns_on_the_way::through_towns_on_the_way;
use super::upgrade_valid_box::{bbox_of_cells, boxes_overlap, union_box, EMPTY_BOX};
use crate::core::WorldState;
use crate::gen::land_network::{build_cost, LandNetwork, RoadSurface};
use crate::gen::road_economy::EdgeSurfacesExt;
use crate::gen::road_graph::{get_route_spatial_cache, is_dry_land_cell, road_edge_key, RouteSpatialCache};
use std::cell::RefCell;
use std::sync::{Arc, Weak};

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

/// True when at least one settlement cell is adjacent to `cells` without already lying on `cells`.
fn has_town_beside(state: &WorldState, cells: &[usize], is_settlement: &[u8]) -> bool {
    let mesh = &state.mesh;
    for &c in cells {
        for i in mesh.cell_neighbor_offsets[c] as usize..mesh.cell_neighbor_offsets[c + 1] as usize {
            let nb = mesh.cell_neighbor_ids[i] as usize;
            if is_settlement[nb] == 1 && !cells.contains(&nb) {
                return true;
            }
        }
    }
    false
}

/// Lowest non-pinned road surface along `p[a..=b]`, or None if any edge is pinned or trail.
fn unpinned_window_tier(net: &LandNetwork, p: &[usize], a: usize, b: usize, link_tier: RoadSurface) -> Option<RoadSurface> {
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
    (t != RoadSurface::Trail).then_some(t)
}

/// Fix round 1, rule 2 after the fact (see the TS). Returns the number of lines bent.
pub fn bend_lines_through_towns(state: &WorldState, net: &mut LandNetwork, river_threshold: f64) -> u32 {
    let mut users = build_edge_users(net);
    bend_lines_through_towns_tracked(state, net, river_threshold, &mut users, None, None).0
}

fn apply_bend(
    state: &WorldState,
    net: &mut LandNetwork,
    u: &mut EdgeUsers,
    li: usize,
    cells: Vec<usize>,
    raised: &std::collections::BTreeMap<crate::gen::road_graph::RoadEdgeKey, RoadSurface>,
) {
    net.road_graph.add_path(state, &cells);
    for (&key, &t) in raised {
        if surface_rank(net.surface_of_edge.surface(&key).unwrap_or(RoadSurface::Trail)) < surface_rank(t) {
            net.surface_of_edge.set(key, t);
        }
    }
    let before = net.links[li].cells.clone();
    move_link(u, net, li, cells);
    let keys = edge_keys_of(&before);
    settle_surfaces(net, &keys, Some(u));
    prune_unused_edges(state, net, &keys, Some(u));
}

/// `users` must hold the links using each edge of `net` (see `build_edge_users`); it is kept in step.
pub(crate) fn bend_lines_through_towns_tracked(
    state: &WorldState,
    net: &mut LandNetwork,
    river_threshold: f64,
    users: &mut EdgeUsers,
    mut prev_boxes: Option<&mut [([f64; 4], bool)]>,
    dirty: Option<[f64; 4]>,
) -> (u32, [f64; 4]) {
    let sett = settlement_cells_for(state);
    let mut bent = 0u32;
    let mut round_dirty = EMPTY_BOX;
    for li in links_by_id(net) {
        if let (Some(pb), Some(d)) = (prev_boxes.as_deref(), dirty) {
            if pb[li].1 && !boxes_overlap(pb[li].0, d) && !boxes_overlap(pb[li].0, round_dirty) {
                continue;
            }
        }
        let link_box = bbox_of_cells(state, &net.links[li].cells);
        let link_tier = lowest_surface_of_link(net, li);
        if link_tier == RoadSurface::Trail || !has_town_beside(state, &net.links[li].cells, &sett.mask) {
            if let Some(pb) = prev_boxes.as_deref_mut() {
                pb[li] = (link_box, true);
            }
            continue;
        }
        let link_cells = net.links[li].cells.clone();
        let (cells, raised) = through_towns_on_the_way(
            state,
            net,
            &link_cells,
            &sett.set,
            |net, u, v, i, t| {
                t != RoadSurface::Trail
                    && (surface_rank(surface_of(net, u, v)) >= surface_rank(t)
                        || build_cost(state, u, v, i, t, river_threshold).is_finite())
            },
            |net, p, a, b| unpinned_window_tier(net, p, a, b, link_tier),
        );
        if raised.is_empty() {
            if let Some(pb) = prev_boxes.as_deref_mut() {
                pb[li] = (link_box, true);
            }
            continue;
        }
        let mod_box = union_box(link_box, bbox_of_cells(state, &cells));
        round_dirty = union_box(round_dirty, mod_box);
        if let Some(pb) = prev_boxes.as_deref_mut() {
            pb[li] = (mod_box, false);
        }
        apply_bend(state, net, users, li, cells, &raised);
        bent += 1;
    }
    (bent, round_dirty)
}

pub const SMALL_LOOP_EDGES: f64 = 7.0;

thread_local! {
    static MEDIAN_EDGE_KM: RefCell<Option<(Weak<RouteSpatialCache>, f64)>> = const { RefCell::new(None) };
}

/// Median length (km) of a half-edge between two dry land cells (memoised per spatial cache).
pub fn median_dry_edge_km(state: &WorldState) -> f64 {
    let spatial = get_route_spatial_cache(state);
    let hit = MEDIAN_EDGE_KM.with(|c| {
        c.borrow().as_ref().filter(|(w, _)| std::ptr::eq(w.as_ptr(), Arc::as_ptr(&spatial))).map(|(_, km)| *km)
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
    MEDIAN_EDGE_KM.with(|c| *c.borrow_mut() = Some((Arc::downgrade(&spatial), km)));
    km
}
