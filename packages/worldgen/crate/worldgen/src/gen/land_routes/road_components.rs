//! Port of packages/generator/src/land-routes/road-components.ts.

use crate::core::{LandRouteSurface, Route, RouteMedium, WorldState};
use crate::gen::det_math::det_log1p;
use crate::gen::land_network::{LandNetwork, RoadSurface};
use crate::gen::road_economy::RoadEconomyResult;
use crate::gen::road_graph::{road_edge_key, segment_stays_dry_land, smooth_single_road_chain_coords, RoadEdgeKey, SettlementByCell};
use crate::gen::spline::Point2D;
use fmg_js::fround;
use fmg_js::jsb::Float32Array;
use rustc_hash::{FxHashMap, FxHashSet};
use std::rc::Rc;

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
        s.population = fmg_js::round(result.population.get(&s.id).copied().unwrap_or(s.population));
        s.economy.prosperity = result.prosperity.get(&s.id).copied().unwrap_or(s.economy.prosperity);
        match goods {
            Some(g) => {
                s.economy.production = g.production.to_js_object();
                s.economy.demand = g.demand.to_js_object();
                s.economy.surplus_deficit = g.surplus_deficit.to_js_object();
            }
            None => {
                s.economy.production = fmg_js::JsObject::new();
                s.economy.demand = fmg_js::JsObject::new();
                s.economy.surplus_deficit = fmg_js::JsObject::new();
            }
        }
        s.economy.trade_throughput = result.throughput.get(&s.id).copied().unwrap_or(0.0);
    }
}

/// log1p(tonnes) / log1p(maxTonnes), clamped to 0..1; 0 when maxTonnes is 0.
pub fn scale_traffic(tonnes: f64, max_tonnes: f64) -> f64 {
    if !(max_tonnes > 0.0) {
        return 0.0;
    }
    let v = det_log1p(fmg_js::max(0.0, tonnes)) / det_log1p(max_tonnes);
    fmg_js::min(1.0, fmg_js::max(0.0, v))
}

/// `laneKey(mode, a, b)` as `(is sea, low, high)`.
fn lane_key(medium: RouteMedium, a: i32, b: i32) -> (bool, i32, i32) {
    (medium == RouteMedium::Sea, a.min(b), a.max(b))
}

/// Total tonnage (market + goods + state) of the busiest water lane.
pub fn busiest_lane_tonnes(result: &RoadEconomyResult) -> f64 {
    let mut max = 0.0;
    for t in result.lane_traffic.values() {
        max = fmg_js::max(max, t.market + t.goods + t.state);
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
pub fn road_components(state: &WorldState, routes: &[Route]) -> fmg_js::JsMap<u32, u32> {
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
    let mut out = fmg_js::collections::js_map();
    let mut label_of_root: FxHashMap<u32, u32> = FxHashMap::default();
    let mut sorted: Vec<&crate::core::Settlement> = state.settlements.iter().collect();
    fmg_js::sort::sort_by(&mut sorted, |a, b| a.id as f64 - b.id as f64);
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

/// Decomposes the road graph into chains between topological nodes and smooths each chain once.
/// `class_of_edge` returns a comparable class (the TS builds a string; only equality is used).
pub fn build_road_chains<C: PartialEq>(
    state: &WorldState,
    net: &LandNetwork,
    settlement_by_cell: &SettlementByCell,
    class_of_edge: &dyn Fn(&RoadEdgeKey) -> C,
) -> FxHashMap<RoadEdgeKey, Rc<RoadChain>> {
    let road_graph = &net.road_graph;
    let mut topo_nodes: FxHashSet<usize> = FxHashSet::default();
    for (&cell, nbs) in road_graph.node_neighbors.iter() {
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

    let mut chain_by_edge: FxHashMap<RoadEdgeKey, Rc<RoadChain>> = FxHashMap::default();
    let mut visited: FxHashSet<RoadEdgeKey> = FxHashSet::default();
    let mut starts: Vec<usize> = topo_nodes.iter().copied().collect();
    fmg_js::sort::v8_sort_copy(&mut starts, |a, b| a as f64 - b as f64);
    for start_node in starts {
        let mut nbs: Vec<usize> =
            road_graph.node_neighbors.get(&start_node).map(|s| s.iter().copied().collect()).unwrap_or_default();
        fmg_js::sort::v8_sort_copy(&mut nbs, |a, b| a as f64 - b as f64);
        for first_step in nbs {
            let fk = road_edge_key(start_node, first_step);
            if visited.contains(&fk) {
                continue;
            }
            visited.insert(fk);
            let mut chain_cells = vec![start_node, first_step];
            let mut prev = start_node;
            let mut curr = first_step;
            while !topo_nodes.contains(&curr) {
                let Some(cnbs) = road_graph.node_neighbors.get(&curr) else { break };
                let mut next: Option<usize> = None;
                for &cand in cnbs.iter() {
                    if cand != prev && !visited.contains(&road_edge_key(curr, cand)) {
                        next = Some(cand);
                        break;
                    }
                }
                let Some(next) = next else { break };
                visited.insert(road_edge_key(curr, next));
                chain_cells.push(next);
                prev = curr;
                curr = next;
            }
            let pts = smooth_single_road_chain_coords(state, &chain_cells, settlement_by_cell);
            let chain = Rc::new(RoadChain { u: start_node, v: chain_cells[chain_cells.len() - 1], cells: chain_cells, pts });
            for i in 0..chain.cells.len() - 1 {
                chain_by_edge.insert(road_edge_key(chain.cells[i], chain.cells[i + 1]), chain.clone());
            }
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
    road_degree: &dyn Fn(usize) -> usize,
) -> Option<Float32Array> {
    let mut acc: Vec<Point2D> = Vec::new();
    let mut idx = 0usize;
    while idx + 1 < sub_cells.len() {
        let ch = chain_by_edge.get(&road_edge_key(sub_cells[idx], sub_cells[idx + 1]))?;
        let forward = ch.u == sub_cells[idx];
        let c_cells: Vec<usize> = if forward { ch.cells.clone() } else { ch.cells.iter().rev().copied().collect() };
        let c_pts: Vec<Point2D> = if forward { ch.pts.clone() } else { ch.pts.iter().rev().copied().collect() };
        let steps = c_cells.len() - 1;
        if idx + steps >= sub_cells.len() {
            return None;
        }
        for k in 1..=steps {
            if sub_cells[idx + k] != c_cells[k] {
                return None;
            }
        }
        if acc.is_empty() {
            acc.extend_from_slice(&c_pts);
        } else {
            let p_prev = acc[acc.len() - 2];
            let p_join = acc[acc.len() - 1];
            let p_next = c_pts[1];
            let c_join = sub_cells[idx];
            let q1: Point2D = [fround(p_prev[0] * 0.35 + p_join[0] * 0.65), fround(p_prev[1] * 0.35 + p_join[1] * 0.65)];
            let q2: Point2D = [fround(p_join[0] * 0.65 + p_next[0] * 0.35), fround(p_join[1] * 0.65 + p_next[1] * 0.35)];
            // Fix (crate::compat): a join where a third road meets (degree > 2) keeps its point, so
            // the roads that end there end on this one. The TS cuts the corner there too.
            let junction = !crate::compat::ts_compat() && road_degree(c_join) > 2;
            if !junction
                && !settlement_by_cell.contains_key(&c_join)
                && segment_stays_dry_land(state, p_prev, q1, c_join)
                && segment_stays_dry_land(state, q1, q2, c_join)
                && segment_stays_dry_land(state, q2, p_next, c_join)
            {
                let last = acc.len() - 1;
                acc[last] = q1;
                acc.push(q2);
                acc.extend_from_slice(&c_pts[1..]);
            } else {
                acc.extend_from_slice(&c_pts[1..]);
            }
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
