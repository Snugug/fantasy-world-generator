//! Road components (`RoadChain`, `Piece`, `record_road_economy`, `scale_traffic`) for land routes.

use crate::core::{LandRouteSurface, Route, RouteMedium, WorldState};
use crate::gen::land_network::{LandNetwork, RoadSurface};
use crate::gen::road_economy::RoadEconomyResult;
use crate::gen::road_graph::{road_edge_key, segment_stays_dry_land, smooth_single_road_chain_coords, RoadEdgeKey, SettlementByCell};
use crate::gen::spline::Point2D;
use crate::jsb::Float32Array;
use rayon::prelude::*;
use rustc_hash::{FxHashMap, FxHashSet};
use std::rc::Rc;
use std::collections::BTreeMap;

pub const LAND_PILGRIMAGE_PLACEHOLDER: f64 = 0.25;

pub const LAND_MILITARY_PLACEHOLDER: f64 = 0.18;

/// Writes population, prosperity, production, demand, surplusDeficit and tradeThroughput onto every
/// unpinned settlement. (The TS also stores the result for `getRoadEconomy`, tests only.)
pub fn record_road_economy(state: &mut WorldState, result: &RoadEconomyResult) {
    for s in state.settlements.iter_mut() {
        if s.pinned {
            continue;
        }
        let goods = result.goods.get(&s.id);
        s.population = (result.population.get(&s.id).copied().unwrap_or(s.population)).round();
        s.economy.prosperity = result.prosperity.get(&s.id).copied().unwrap_or(s.economy.prosperity);
        match goods {
            Some(g) => {
                s.economy.production = g.production;
                s.economy.demand = g.demand;
                s.economy.surplus_deficit = g.surplus_deficit;
            }
            None => {
                s.economy.production = crate::core::GoodTonnes::new();
                s.economy.demand = crate::core::GoodTonnes::new();
                s.economy.surplus_deficit = crate::core::GoodTonnes::new();
            }
        }
        s.economy.trade_throughput = result.throughput.get(&s.id).copied().unwrap_or(0.0);
    }
}

/// log1p(tonnes) / log1p(maxTonnes), clamped to 0..1; 0 when maxTonnes is 0.
pub fn scale_traffic(tonnes: f64, max_tonnes: f64) -> f64 {
    if max_tonnes <= 0.0 || max_tonnes.is_nan() {
        return 0.0;
    }
    let v = f64::ln_1p(f64::max(0.0, tonnes)) / f64::ln_1p(max_tonnes);
    crate::math::clamp_nan_lo(v, 0.0, 1.0)
}

/// `laneKey(mode, a, b)` as `(is sea, low, high)`.
fn lane_key(medium: RouteMedium, a: i32, b: i32) -> (bool, i32, i32) {
    (medium == RouteMedium::Sea, a.min(b), a.max(b))
}

/// Total tonnage (market + goods + state) of the busiest water lane.
pub fn busiest_lane_tonnes(result: &RoadEconomyResult) -> f64 {
    let mut max = 0.0;
    for t in result.lane_traffic.values() {
        max = f64::max(max, t.market + t.goods + t.state);
    }
    max
}

/// Sets `traffic.trade` and `traffic.administrative` on unpinned sea and river routes.
pub fn apply_water_lane_traffic(routes: &mut [Route], result: &RoadEconomyResult, busiest_tonnes: f64) {
    for r in routes.iter_mut() {
        if r.pinned || (r.medium != RouteMedium::Sea && r.medium != RouteMedium::River) {
            continue;
        }
        let t = result.lane_traffic.get(&lane_key(r.medium, r.from_settlement_id, r.to_settlement_id));
        r.traffic.trade = scale_traffic(t.map_or(0.0, |t| t.market + t.goods), busiest_tonnes);
        r.traffic.administrative = scale_traffic(t.map_or(0.0, |t| t.state), busiest_tonnes);
    }
}

/// Settlement id → component id over land routes of unpaved-road or better (lookups only by the
/// callers; returned in settlement id order as the TS Map is).
pub fn road_components(state: &WorldState, routes: &[Route]) -> BTreeMap<u32, u32> {
    let mut parent: FxHashMap<u32, u32> = FxHashMap::default();
    fn find(parent: &mut FxHashMap<u32, u32>, mut c: u32) -> u32 {
        let mut r = c;
        while parent[&r] != r {
            r = parent[&r];
        }
        while parent[&c] != r {
            let next = parent[&c];
            parent.insert(c, r);
            c = next;
        }
        r
    }
    for r in routes {
        if r.medium != RouteMedium::Land
            || (r.surface != Some(LandRouteSurface::UnpavedRoad) && r.surface != Some(LandRouteSurface::PavedRoad))
        {
            continue;
        }
        for &c in r.cell_path.iter() {
            parent.entry(c).or_insert(c);
        }
        for k in 0..r.cell_path.len().saturating_sub(1) {
            let a = find(&mut parent, r.cell_path[k]);
            let b = find(&mut parent, r.cell_path[k + 1]);
            if a != b {
                parent.insert(a.max(b), a.min(b));
            }
        }
    }
    let mut out = BTreeMap::new();
    let mut label_of_root: FxHashMap<u32, u32> = FxHashMap::default();
    let mut sorted: Vec<&crate::core::Settlement> = state.settlements.iter().collect();
    sorted.sort_by_key(|a| a.id);
    for s in sorted {
        if !parent.contains_key(&s.cell_id) {
            continue;
        }
        let root = find(&mut parent, s.cell_id);
        let label = *label_of_root.entry(root).or_insert(s.id);
        out.insert(s.id, label);
    }
    out
}

// ---------------------------------------------------------------------------
// Shared-chain geometry
// ---------------------------------------------------------------------------

pub struct RoadChain {
    pub u: usize,
    pub v: usize,
    pub cells: Vec<usize>,
    pub pts: Vec<Point2D>,
}

/// The cells where chains of the road graph end: settlements, junctions, dead ends and changes
/// of edge class.
fn chain_end_nodes<C: PartialEq>(
    net: &LandNetwork,
    settlement_by_cell: &SettlementByCell,
    class_of_edge: impl Fn(&RoadEdgeKey) -> C,
) -> FxHashSet<usize> {
    let mut topo_nodes: FxHashSet<usize> = FxHashSet::default();
    for (&cell, nbs) in net.road_graph.node_neighbors.iter() {
        if nbs.len() != 2 || settlement_by_cell.contains_key(&cell) {
            topo_nodes.insert(cell);
            continue;
        }
        let mut it = nbs.iter();
        let a = *it.next().unwrap();
        let b = *it.next().unwrap();
        if class_of_edge(&road_edge_key(cell, a)) != class_of_edge(&road_edge_key(cell, b)) {
            topo_nodes.insert(cell);
        }
    }
    topo_nodes
}

/// The cells of every chain of the road graph between two of `topo_nodes`, walking out of each
/// node (in cell order) along each of its edges (in neighbour order) not yet walked.
fn chain_cell_runs(net: &LandNetwork, topo_nodes: &FxHashSet<usize>) -> Vec<Vec<usize>> {
    let road_graph = &net.road_graph;
    let mut runs: Vec<Vec<usize>> = Vec::new();
    let mut visited: FxHashSet<RoadEdgeKey> = FxHashSet::default();
    let mut starts: Vec<usize> = topo_nodes.iter().copied().collect();
    starts.sort_unstable();
    for start_node in starts {
        let mut nbs: Vec<usize> =
            road_graph.node_neighbors.get(&start_node).map(|s| s.iter().copied().collect()).unwrap_or_default();
        nbs.sort_unstable();
        for first_step in nbs {
            if !visited.insert(road_edge_key(start_node, first_step)) {
                continue;
            }
            let mut chain_cells = vec![start_node, first_step];
            let mut prev = start_node;
            let mut curr = first_step;
            while !topo_nodes.contains(&curr) {
                let Some(cnbs) = road_graph.node_neighbors.get(&curr) else { break };
                let next = cnbs.iter().copied().find(|&cand| cand != prev && !visited.contains(&road_edge_key(curr, cand)));
                let Some(next) = next else { break };
                visited.insert(road_edge_key(curr, next));
                chain_cells.push(next);
                prev = curr;
                curr = next;
            }
            runs.push(chain_cells);
        }
    }
    runs
}

/// Decomposes the road graph into chains between topological nodes and smooths each chain once.
/// `class_of_edge` returns a comparable class (the TS builds a string; only equality is used).
///
/// A chain's smoothed line depends on its own cells alone, so the chains are smoothed in parallel.
pub fn build_road_chains<C: PartialEq>(
    state: &WorldState,
    net: &LandNetwork,
    settlement_by_cell: &SettlementByCell,
    class_of_edge: impl Fn(&RoadEdgeKey) -> C,
) -> FxHashMap<RoadEdgeKey, Rc<RoadChain>> {
    let topo_nodes = chain_end_nodes(net, settlement_by_cell, class_of_edge);
    let runs = chain_cell_runs(net, &topo_nodes);
    let smoothed: Vec<Vec<Point2D>> = runs
        .par_iter()
        .map_init(crate::memo::MemoScope::enter, |_memo, cells| smooth_single_road_chain_coords(state, cells, settlement_by_cell))
        .collect();
    let mut chain_by_edge: FxHashMap<RoadEdgeKey, Rc<RoadChain>> = FxHashMap::default();
    for (cells, pts) in runs.into_iter().zip(smoothed) {
        let chain = Rc::new(RoadChain { u: cells[0], v: cells[cells.len() - 1], cells, pts });
        for i in 0..chain.cells.len() - 1 {
            chain_by_edge.insert(road_edge_key(chain.cells[i], chain.cells[i + 1]), chain.clone());
        }
    }
    chain_by_edge
}

/// Joins the smoothed chains along `sub_cells`, chamfering sharp joins on dry land; None if not
/// chain-aligned.
pub fn assemble_road_coords(
    state: &WorldState,
    chain_by_edge: &FxHashMap<RoadEdgeKey, Rc<RoadChain>>,
    settlement_by_cell: &SettlementByCell,
    sub_cells: &[usize],
    road_degree: impl Fn(usize) -> usize,
) -> Option<Float32Array> {
    let mut acc: Vec<Point2D> = Vec::with_capacity(sub_cells.len() * 4);
    let mut idx = 0usize;
    while idx + 1 < sub_cells.len() {
        let ch = chain_by_edge.get(&road_edge_key(sub_cells[idx], sub_cells[idx + 1]))?;
        let forward = ch.u == sub_cells[idx];
        let steps = ch.cells.len() - 1;
        if idx + steps >= sub_cells.len() {
            return None;
        }
        for k in 1..=steps {
            let cell_k = if forward { ch.cells[k] } else { ch.cells[steps - k] };
            if sub_cells[idx + k] != cell_k {
                return None;
            }
        }
        let n_pts = ch.pts.len();
        if acc.is_empty() {
            if forward { acc.extend_from_slice(&ch.pts); } else { acc.extend(ch.pts.iter().rev().copied()); }
        } else {
            let (p_prev, p_join) = (acc[acc.len() - 2], acc[acc.len() - 1]);
            let p_next = if forward { ch.pts[1] } else { ch.pts[n_pts - 2] };
            let c_join = sub_cells[idx];
            let q1: Point2D = [((p_prev[0] * 0.35 + p_join[0] * 0.65) as f32 as f64), ((p_prev[1] * 0.35 + p_join[1] * 0.65) as f32 as f64)];
            let q2: Point2D = [((p_join[0] * 0.65 + p_next[0] * 0.35) as f32 as f64), ((p_join[1] * 0.65 + p_next[1] * 0.35) as f32 as f64)];
            // A join where a third road meets (degree > 2) keeps its point so branching roads end on it.
            if road_degree(c_join) <= 2
                && !settlement_by_cell.contains_key(&c_join)
                && segment_stays_dry_land(state, p_prev, q1, c_join)
                && segment_stays_dry_land(state, q1, q2, c_join)
                && segment_stays_dry_land(state, q2, p_next, c_join)
            {
                let last = acc.len() - 1;
                acc[last] = q1;
                acc.push(q2);
            }
            if forward { acc.extend_from_slice(&ch.pts[1..]); } else { acc.extend(ch.pts[..n_pts - 1].iter().rev().copied()); }
        }
        idx += steps;
    }
    let mut flat: Vec<f32> = Vec::with_capacity(acc.len() * 2);
    for p in &acc {
        flat.push(p[0] as f32);
        flat.push(p[1] as f32);
    }
    Some(Float32Array::from(flat))
}

/// `Piece`.
#[derive(Clone, Debug)]
pub struct Piece {
    pub cells: Vec<usize>,
    pub surface: RoadSurface,
    pub from_settlement_id: u32,
    pub to_settlement_id: u32,
}
