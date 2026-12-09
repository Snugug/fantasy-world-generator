//! Port of packages/generator/src/road-economy/run-paved-step.ts.

use crate::gen::road_economy::EdgeSurfacesExt;
use super::build_transport::TransportBuild;
use super::find_upgrade_line::{apply_upgrade_line, find_upgrade_line, UpgradeLine};
use super::through_towns_on_the_way::link_is_at_least;
use crate::core::{AdministrativeTier, Settlement, WorldState};
use crate::gen::economy_trade::{
    decide_cart_upgrades, decide_paved_upgrades, AssignmentResult, TrafficByClass, UpgradeCandidate, UpgradeDecision,
    UpgradeTier,
};
use crate::gen::land_network::{LandNetwork, RoadSurface};
use crate::gen::road_graph::{get_route_spatial_cache, half_edge_index, road_edge_key};
use fmg_js::collections::js_map;
use fmg_js::JsMap;
use rustc_hash::FxHashMap;

/// Capitals of polities that share a border, low id first.
pub fn bordering_capital_pairs(state: &WorldState) -> Vec<[u32; 2]> {
    let mesh = &state.mesh;
    let cells = &state.cells;
    // `borders`: a Set of `${pu}:${pv}` strings, iterated in insertion order.
    let mut borders: fmg_js::JsSet<(u32, u32)> = fmg_js::collections::js_set();
    for u in 0..mesh.cell_count as usize {
        let pu = cells.polity_id[u] as u32;
        if pu == 0 {
            continue;
        }
        for i in mesh.cell_neighbor_offsets[u] as usize..mesh.cell_neighbor_offsets[u + 1] as usize {
            let pv = cells.polity_id[mesh.cell_neighbor_ids[i] as usize] as u32;
            if pv != 0 && pv > pu {
                borders.insert((pu, pv));
            }
        }
    }
    let mut capital: FxHashMap<u32, u32> = FxHashMap::default();
    let mut sorted: Vec<&Settlement> = state.settlements.iter().collect();
    fmg_js::sort::sort_by(&mut sorted, |a, b| a.id as f64 - b.id as f64);
    for s in sorted {
        if s.administrative_tier == AdministrativeTier::Capital && !capital.contains_key(&s.polity_id) {
            capital.insert(s.polity_id, s.id);
        }
    }
    let mut pairs: JsMap<(u32, u32), [u32; 2]> = js_map();
    for &(pa, pb) in &borders {
        let (Some(&ca), Some(&cb)) = (capital.get(&pa), capital.get(&pb)) else { continue };
        if ca == cb {
            continue;
        }
        let pair = if ca < cb { [ca, cb] } else { [cb, ca] };
        pairs.insert((pair[0], pair[1]), pair);
    }
    let mut out: Vec<[u32; 2]> = pairs.into_values().collect();
    fmg_js::sort::v8_sort_copy(&mut out, |a, b| {
        let d = a[0] as f64 - b[0] as f64;
        if d != 0.0 {
            d
        } else {
            a[1] as f64 - b[1] as f64
        }
    });
    out
}

/// Length-weighted mean of the assigned traffic, by class, over the link's mesh edges.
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

/// Benefit per unit of build cost of a candidate (Infinity for a free line that saves anything).
fn benefit_per_cost(c: &UpgradeCandidate) -> f64 {
    let mut cost = 0.0;
    for v in c.build_cost_by_polity.values() {
        cost += v;
    }
    let benefit = c.status_quo_cost - c.new_travel_cost;
    if cost > 0.0 {
        benefit / cost
    } else if benefit > 0.0 {
        f64::INFINITY
    } else {
        0.0
    }
}

/// A first-look candidate: link index, its weight and its line.
pub struct FirstLook {
    pub link_idx: usize,
    pub w: f64,
    pub line: UpgradeLine,
}

struct PoolEntry {
    link_idx: usize,
    link_id: u32,
    w: f64,
    line: UpgradeLine,
    ratio: f64,
    version: u32,
}

/// Lazy greedy order (fix round 1, rule 3), see the TS. `decide` returns true when it built.
#[allow(clippy::too_many_arguments)]
fn greedy_upgrades(
    state: &WorldState,
    net: &mut LandNetwork,
    first: Vec<FirstLook>,
    tier: UpgradeTier,
    river_threshold: f64,
    eligible: &dyn Fn(&LandNetwork, usize) -> bool,
    decide: &mut dyn FnMut(&mut LandNetwork, usize, &UpgradeLine) -> bool,
) -> u32 {
    let mut version = 0u32;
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
        })
        .collect();
    let better = |x: &PoolEntry, y: &PoolEntry| -> bool { x.ratio > y.ratio || (x.ratio == y.ratio && x.link_id < y.link_id) };
    loop {
        let mut best_idx: Option<usize> = None;
        for k in 0..pool.len() {
            if !eligible(net, pool[k].link_idx) {
                continue;
            }
            if best_idx.is_none_or(|b| better(&pool[k], &pool[b])) {
                best_idx = Some(k);
            }
        }
        let Some(best_idx) = best_idx else { break };
        if pool[best_idx].version != version {
            searches += 1;
            let c = &pool[best_idx];
            let line = find_upgrade_line(state, net, c.link_idx, tier, c.w, river_threshold, false);
            let Some(line) = line else {
                pool.remove(best_idx);
                continue;
            };
            let c = &mut pool[best_idx];
            c.ratio = benefit_per_cost(&line.candidate);
            c.line = line;
            c.version = version;
            let c = &pool[best_idx];
            let mut still_first = true;
            for (k, o) in pool.iter().enumerate() {
                if k != best_idx && eligible(net, o.link_idx) && better(o, c) {
                    still_first = false;
                    break;
                }
            }
            if !still_first {
                continue;
            }
        }
        let c = pool.remove(best_idx);
        if decide(net, c.link_idx, &c.line) {
            version += 1;
        }
    }
    searches
}

/// Link indexes of `net.links` in link id order.
pub fn links_by_id(net: &LandNetwork) -> Vec<usize> {
    let mut idx: Vec<usize> = (0..net.links.len()).collect();
    fmg_js::sort::v8_sort_copy(&mut idx, |a, b| net.links[a].id as f64 - net.links[b].id as f64);
    idx
}

/// One pass's cart-road step (§6.6).
pub fn run_cart_step(
    state: &WorldState,
    net: &mut LandNetwork,
    weight_by_link: &FxHashMap<u32, f64>,
    river_threshold: f64,
) -> CartStepResult {
    let links = links_by_id(net);
    let mut searches = 0u32;
    let mut first: Vec<FirstLook> = Vec::new();
    for li in links {
        let w = weight_by_link.get(&(net.links[li].id as u32)).copied().unwrap_or(0.0);
        if !(w > 0.0) || link_is_at_least(net, &net.links[li], RoadSurface::UnpavedRoad) {
            continue;
        }
        searches += 1;
        if let Some(line) = find_upgrade_line(state, net, li, UpgradeTier::UnpavedRoad, w, river_threshold, false) {
            first.push(FirstLook { link_idx: li, w, line });
        }
    }
    let mut decisions: Vec<UpgradeDecision> = Vec::new();
    searches += greedy_upgrades(
        state,
        net,
        first,
        UpgradeTier::UnpavedRoad,
        river_threshold,
        &|_, _| true,
        &mut |net, li, line| {
            let d = decide_cart_upgrades(std::slice::from_ref(&line.candidate)).remove(0);
            let built = d.built;
            decisions.push(d);
            if built {
                apply_upgrade_line(state, net, li, line, UpgradeTier::UnpavedRoad);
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

/// One pass's paved step (§6.6, rulings 2–3, rework D, fix round 1).
pub fn run_paved_step(
    state: &WorldState,
    net: &mut LandNetwork,
    weight_by_link: &FxHashMap<u32, f64>,
    budgets: &JsMap<u32, f64>,
    committed: &mut JsMap<u32, f64>,
    river_threshold: f64,
) -> PavedStepResult {
    let mut available: JsMap<u32, f64> = js_map();
    for (&id, &v) in budgets {
        available.insert(id, fmg_js::max(0.0, v - committed.get(&id).copied().unwrap_or(0.0)));
    }
    let links = links_by_id(net);
    // `new Map(settlements.map(s => [s.id, s]))`: a later duplicate id wins.
    let mut settlement_by_id: FxHashMap<u32, &Settlement> = FxHashMap::default();
    for s in &state.settlements {
        settlement_by_id.insert(s.id, s);
    }
    let mut searches = 0u32;

    let mut first: Vec<FirstLook> = Vec::new();
    for li in links {
        let w = weight_by_link.get(&(net.links[li].id as u32)).copied().unwrap_or(0.0);
        if !(w > 0.0) || link_is_at_least(net, &net.links[li], RoadSurface::PavedRoad) {
            continue;
        }
        searches += 1;
        if let Some(line) = find_upgrade_line(state, net, li, UpgradeTier::PavedRoad, w, river_threshold, false) {
            first.push(FirstLook { link_idx: li, w, line });
        }
    }
    let first_look: Vec<UpgradeCandidate> = first.iter().map(|c| c.line.candidate.clone()).collect();

    let eligible = |net: &LandNetwork, li: usize| -> bool {
        let link = &net.links[li];
        for id in [link.from_settlement_id, link.to_settlement_id] {
            if let Some(s) = settlement_by_id.get(&id) {
                if is_seat(s) || on_paved_road(net, s.cell_id as usize) {
                    return true;
                }
            }
        }
        false
    };

    let mut decisions: Vec<UpgradeDecision> = Vec::new();
    searches += greedy_upgrades(
        state,
        net,
        first,
        UpgradeTier::PavedRoad,
        river_threshold,
        &eligible,
        &mut |net, li, line| {
            let d = decide_paved_upgrades(std::slice::from_ref(&line.candidate), &mut available).remove(0);
            let built = d.built;
            if built {
                apply_upgrade_line(state, net, li, line, UpgradeTier::PavedRoad);
                let paid = d.paid_by_polity.as_ref().unwrap_or(&d.candidate.build_cost_by_polity);
                for (&polity, &cost) in paid {
                    let prev = committed.get(&polity).copied().unwrap_or(0.0);
                    committed.insert(polity, prev + cost);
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
