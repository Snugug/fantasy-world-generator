//! A first-look candidate: link index, its weight and its line.

use crate::gen::road_economy::EdgeSurfacesExt;
use super::TransportBuild;
use super::find_upgrade_line::{apply_upgrade_line_with_users, find_upgrade_line, EdgeUsers, UpgradeLine};
use super::through_towns_on_the_way::link_is_at_least;
use super::upgrade_valid_box::{
    bbox_of_cells, benefit_per_cost, better_entry, refresh_if_dirty, union_box, PoolEntry,
};
use crate::core::{AdministrativeTier, Settlement, WorldState};
use crate::gen::economy_trade::{
    decide_cart_upgrades, decide_paved_upgrades, AssignmentResult, TrafficByClass, UpgradeCandidate, UpgradeDecision,
    UpgradeTier,
};
use crate::gen::land_network::{LandNetwork, RoadSurface};
use crate::gen::road_graph::{get_route_spatial_cache, half_edge_index, road_edge_key};
use rayon::prelude::*;
use rustc_hash::FxHashMap;
use std::collections::BTreeMap;

/// Capitals of polities that share a border, low id first.
pub use super::settlement_cells_cache::bordering_capital_pairs;

pub fn link_traffic(state: &WorldState, cells: &[usize], transport: &TransportBuild, assignment: &AssignmentResult) -> TrafficByClass {
    let spatial = get_route_spatial_cache(state);
    let dist = &spatial.half_edge_dist_meters;
    let mut out = TrafficByClass::default();
    let mut total = 0.0;
    for k in 0..cells.len().saturating_sub(1) {
        let u = cells[k];
        let v = cells[k + 1];
        let km = dist[half_edge_index(state, u, v)] as f64 / 1000.0;
        total += km;
        let Some(&id) = transport.edge_of_mesh_edge.get(&road_edge_key(u, v)) else { continue };
        let t = &assignment.edge_traffic[id];
        out.market += km * t.market;
        out.goods += km * t.goods;
        out.state += km * t.state;
    }
    if total > 0.0 {
        out.market /= total;
        out.goods /= total;
        out.state /= total;
    }
    out
}

pub struct CartStepResult {
    pub decisions: Vec<UpgradeDecision>,
    pub searches: u32,
}

/// A first-look candidate: link index, its weight, its line, and exact spatial invalidation box.
pub struct FirstLook {
    pub link_idx: usize,
    pub w: f64,
    pub line: UpgradeLine,
    pub valid_box: [f64; 4],
}

/// Fewest links a thread takes at a time in `parallel_first_look`.
const FIRST_LOOK_MIN_BATCH: usize = 4;

/// Lazy greedy order (fix round 1, rule 3) with exact spatial invalidation: an upgrade whose
/// modified edges lie strictly outside a candidate's `valid_box` (without flipping `surface_flags`)
/// cannot change `find_upgrade_line`, so distant links skip redundant re-searches bit-exactly.
#[allow(clippy::too_many_arguments)]
fn greedy_upgrades(
    state: &WorldState,
    net: &mut LandNetwork,
    first: Vec<FirstLook>,
    tier: UpgradeTier,
    river_threshold: f64,
    eligible: impl Fn(&LandNetwork, usize) -> bool,
    mut decide: impl FnMut(&mut LandNetwork, usize, &UpgradeLine) -> bool,
) -> u32 {
    let mut dirty_boxes: Vec<[f64; 4]> = Vec::new();
    let mut searches = 0u32;
    let mut pool: Vec<PoolEntry> = first
        .into_iter()
        .map(|c| PoolEntry {
            link_idx: c.link_idx,
            link_id: (net.links[c.link_idx].id as u32),
            w: c.w,
            ratio: benefit_per_cost(&c.line.candidate),
            line: c.line,
            version: 0,
            valid_box: c.valid_box,
        })
        .collect();
    loop {
        let best_idx = (0..pool.len())
            .filter(|&k| eligible(net, pool[k].link_idx))
            .max_by(|&a, &b| if better_entry(&pool[a], &pool[b]) { std::cmp::Ordering::Greater } else { std::cmp::Ordering::Less });
        let Some(best_idx) = best_idx else { break };
        if pool[best_idx].version != dirty_boxes.len() as u32
            && !refresh_if_dirty(state, net, &mut pool, best_idx, &dirty_boxes, tier, river_threshold, &eligible, &mut searches)
        {
            continue;
        }
        let c = pool.remove(best_idx);
        let old_box = bbox_of_cells(state, &net.links[c.link_idx].cells);
        let new_box = bbox_of_cells(state, &c.line.cells);
        if decide(net, c.link_idx, &c.line) {
            dirty_boxes.push(union_box(old_box, new_box));
        }
    }
    searches
}

/// Link indexes of `net.links` in link id order.
pub fn links_by_id(net: &LandNetwork) -> Vec<usize> {
    let mut idx: Vec<usize> = (0..net.links.len()).collect();
    idx.sort_by_key(|&a| net.links[a].id);
    idx
}

/// Evaluates the initial upgrade candidate of each `todo` link, in parallel, in `todo` order.
/// Each search only reads the network, so how the links are shared among threads changes nothing.
fn parallel_first_look(
    state: &WorldState,
    net: &LandNetwork,
    todo: &[(usize, f64)],
    tier: UpgradeTier,
    river_threshold: f64,
) -> Vec<FirstLook> {
    todo.par_iter()
        .with_min_len(FIRST_LOOK_MIN_BATCH)
        .filter_map(|&(li, w)| {
            find_upgrade_line(state, net, li, tier, w, river_threshold, false)
                .map(|line| FirstLook { link_idx: li, w, valid_box: line.valid_box, line })
        })
        .collect()
}

/// One pass's cart-road step (§6.6). `edge_users` must hold the links using each edge of `net`
/// (see `build_edge_users`); it is kept in step.
pub fn run_cart_step(
    state: &WorldState,
    net: &mut LandNetwork,
    edge_users: &mut EdgeUsers,
    weight_by_link: &FxHashMap<u32, f64>,
    river_threshold: f64,
) -> CartStepResult {
    let links = links_by_id(net);
    let todo: Vec<(usize, f64)> = links
        .into_iter()
        .filter_map(|li| {
            let w = weight_by_link.get(&(net.links[li].id as u32)).copied().unwrap_or(0.0);
            (w > 0.0 && !link_is_at_least(net, &net.links[li], RoadSurface::UnpavedRoad)).then_some((li, w))
        })
        .collect();
    let mut searches = todo.len() as u32;
    let first = parallel_first_look(state, net, &todo, UpgradeTier::UnpavedRoad, river_threshold);
    let mut decisions: Vec<UpgradeDecision> = Vec::new();
    searches += greedy_upgrades(
        state,
        net,
        first,
        UpgradeTier::UnpavedRoad,
        river_threshold,
        |_, _| true,
        |net, li, line| {
            let d = decide_cart_upgrades(std::slice::from_ref(&line.candidate)).remove(0);
            let built = d.built;
            decisions.push(d);
            if built {
                apply_upgrade_line_with_users(state, net, li, line, UpgradeTier::UnpavedRoad, edge_users);
            }
            built
        },
    );
    CartStepResult { decisions, searches }
}

pub struct PavedStepResult {
    pub decisions: Vec<UpgradeDecision>,
    pub first_look: Vec<UpgradeCandidate>,
    pub searches: u32,
}

/// True for a settlement a state builds its paved roads out from: a capital or provincial seat.
fn is_seat(s: &Settlement) -> bool {
    s.administrative_tier == AdministrativeTier::Capital || s.administrative_tier == AdministrativeTier::Provincial
}

/// True when some network edge at `cell` is paved.
fn on_paved_road(net: &LandNetwork, cell: usize) -> bool {
    if let Some(nbs) = net.road_graph.node_neighbors.get(&cell) {
        for &nb in nbs.iter() {
            if net.surface_of_edge.surface(&road_edge_key(cell, nb)) == Some(RoadSurface::PavedRoad) {
                return true;
            }
        }
    }
    false
}

/// One pass's paved step (§6.6, rulings 2–3, rework D, fix round 1). `edge_users` must hold the
/// links using each edge of `net` (see `build_edge_users`); it is kept in step.
pub fn run_paved_step(
    state: &WorldState,
    net: &mut LandNetwork,
    edge_users: &mut EdgeUsers,
    weight_by_link: &FxHashMap<u32, f64>,
    budgets: &BTreeMap<u32, f64>,
    committed: &mut BTreeMap<u32, f64>,
    river_threshold: f64,
) -> PavedStepResult {
    let mut available: BTreeMap<u32, f64> = budgets
        .iter()
        .map(|(&id, &v)| (id, f64::max(0.0, v - committed.get(&id).copied().unwrap_or(0.0))))
        .collect();
    let mut settlement_by_id: FxHashMap<u32, &Settlement> = FxHashMap::default();
    for s in &state.settlements {
        settlement_by_id.insert(s.id, s);
    }
    let todo: Vec<(usize, f64)> = links_by_id(net)
        .into_iter()
        .filter_map(|li| {
            let w = weight_by_link.get(&(net.links[li].id as u32)).copied().unwrap_or(0.0);
            (w > 0.0 && !link_is_at_least(net, &net.links[li], RoadSurface::PavedRoad)).then_some((li, w))
        })
        .collect();
    let mut searches = todo.len() as u32;
    let first = parallel_first_look(state, net, &todo, UpgradeTier::PavedRoad, river_threshold);
    let first_look: Vec<UpgradeCandidate> = first.iter().map(|c| c.line.candidate.clone()).collect();
    let eligible = |net: &LandNetwork, li: usize| -> bool {
        let link = &net.links[li];
        [link.from_settlement_id, link.to_settlement_id].iter().any(|id| {
            settlement_by_id.get(id).is_some_and(|s| is_seat(s) || on_paved_road(net, s.cell_id as usize))
        })
    };
    let mut decisions: Vec<UpgradeDecision> = Vec::new();
    searches += greedy_upgrades(
        state,
        net,
        first,
        UpgradeTier::PavedRoad,
        river_threshold,
        eligible,
        |net, li, line| {
            let d = decide_paved_upgrades(std::slice::from_ref(&line.candidate), &mut available).remove(0);
            let built = d.built;
            if built {
                apply_upgrade_line_with_users(state, net, li, line, UpgradeTier::PavedRoad, edge_users);
                for (&polity, &cost) in d.paid_by_polity.as_ref().unwrap_or(&d.candidate.build_cost_by_polity) {
                    *committed.entry(polity).or_insert(0.0) += cost;
                }
            }
            decisions.push(d);
            built
        },
    );
    PavedStepResult { decisions, first_look, searches }
}

/// The path with every loop cut out: from the first visit of a cell straight on from its last visit.
pub fn without_loops(path: &[usize]) -> Vec<usize> {
    let mut out: Vec<usize> = Vec::with_capacity(path.len());
    let mut at: FxHashMap<usize, usize> = FxHashMap::default();
    for &c in path {
        if let Some(&seen) = at.get(&c) {
            for dropped in out.drain(seen + 1..) {
                at.remove(&dropped);
            }
            continue;
        }
        at.insert(c, out.len());
        out.push(c);
    }
    out
}
