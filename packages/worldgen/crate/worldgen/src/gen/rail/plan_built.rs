//! The network as built: its charged length by land, the built graph and the axis of each station.

use std::rc::Rc;

use rustc_hash::FxHashMap;

use crate::core::WorldState;
use crate::gen::economy_trade::TrafficByClass;
use crate::gen::rail::graph::PlanarRailGraphState;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_built_graphs::LineGraphs;
use crate::gen::rail::plan_economy::{rail_meters_over, RailLinks};
use crate::gen::rail::report::{RailLineKind, ReportLine};
use crate::gen::rail_economics::{rail_journey_cost, share_by_rail, RailEconomy};

/// `planBuilt`'s part: `{ builtGraph, builtLinks, chainTraffic }`.
#[derive(Default)]
pub struct PlanBuilt<'a> {
    /// `builtGraph` (Some once planBuilt ran).
    pub built_graph: Option<PlanarRailGraphState<'a>>,
    pub built_links: RailLinks,
    /// `chainTraffic`, by `pair_key_of(a, b)`.
    pub chain_traffic: FxHashMap<(u32, u32), TrafficByClass>,
}

/// The `railFeederTonnes.set(state, (stationId, settlementId, legCost) => ...)` closure as data: it
/// owns what the closure captured (the built links, a copy of the plan's economy, its own cache of
/// rail metres from each station). Kept in `RailReports.feeder_tonnes`.
#[derive(Clone, Debug)]
pub struct FeederTonnes {
    pub built_links: RailLinks,
    pub economy: Rc<RailEconomy>,
    /// `fromStation`: rail metres from a station to every other, by station id (a pure memo).
    from_station: FxHashMap<u32, FxHashMap<u32, f64>>,
}

/// Graphs kept for reuse at most: a check builds one beside the plan's own at a time.
const SPARE_GRAPHS: usize = 2;

impl FeederTonnes {
    /// Tonnes a year a feeder road from settlement `settlement_id` to station `station_id`, costing
    /// `leg_cost` a tonne, brings onto the railway.
    pub fn call(&mut self, _state: &WorldState, station_id: u32, settlement_id: u32, leg_cost: f64) -> f64 {
        if !self.built_links.contains_key(&station_id) {
            return 0.0;
        }
        if !self.from_station.contains_key(&station_id) {
            let m = rail_meters_over(&self.built_links, station_id).by_station();
            self.from_station.insert(station_id, m);
        }
        let by = &self.from_station[&station_id];
        let economy = &self.economy;
        let mut tonnes = 0.0;
        if let Some(list) = economy.pairs_of.get(&settlement_id) {
            for &i in list {
                let p = &economy.pairs[i];
                let other = if p.a == settlement_id { p.b } else { p.a };
                let m = if other == station_id { None } else { by.get(&other).copied() };
                let Some(m) = m else { continue };
                // Goods whose way today already runs through the station town are on this road already.
                if leg_cost + economy.present_cost(station_id, other) <= p.present_cost * 1.02 {
                    continue;
                }
                tonnes += p.tonnes * share_by_rail(leg_cost + rail_journey_cost(m / 1000.0), p.present_cost);
            }
        }
        tonnes
    }
}

/// How far along a line a station looks for the way its track runs through it.
const THROUGH_SIGHT_M: f64 = 20_000.0;

impl<'a> Plan<'a> {
    /// The lines squared and reported, the built network's graph with each station's axis, its
    /// links and traffic. Returns whether the built graph has any edge.
    pub fn plan_built(&mut self) -> bool {
        for l in &self.route_line.line_paths {
            let st = self.stations_of_path(&l.path);
            self.through_running.station_cells_all.extend(st);
        }
        self.square_lines();
        // ---- What is built: the whole plan (one network; maturity is parked).
        let built_items: Vec<Vec<u32>> = self.route_line.line_paths.iter().map(|l| l.path.clone()).collect();
        self.report_lines();
        for (&land, &km) in &self.corridor.km_on_land {
            self.report.charged_km.insert(land, km);
        }
        let mut built_graph = self.built_graph_of(&built_items);
        let through_axis = self.through_axes(&built_items);
        self.settle_built_axes(&mut built_graph, &through_axis);
        let built_links = self.rail_links(&[]);
        let chain_traffic = self.traffic_over(&built_links);
        self.reports.feeder_tonnes =
            Some(FeederTonnes { built_links: built_links.clone(), economy: self.economy_rc(), from_station: FxHashMap::default() });
        let any = !built_graph.edges.is_empty();
        self.built = PlanBuilt { built_graph: Some(built_graph), built_links, chain_traffic };
        any
    }

    /// Each line, in turn, has its detours skipped, is pulled tight and has its ends squared against
    /// the pinned routes and every other line as they stand (see LineGraphs).
    fn square_lines(&mut self) {
        let n_lines = self.route_line.line_paths.len();
        if n_lines == 0 {
            return;
        }
        let existing_paths: Vec<&[u32]> = self.args.existing_pinned_rail_routes.iter().map(|r| &r.cell_path[..]).collect();
        let lines: Vec<Vec<u32>> = self.route_line.line_paths.iter().map(|l| l.path.clone()).collect();
        let kept = self.args.memo.built_scratch.as_mut().and_then(|s| s.rolled.take());
        let mut rolled = kept.unwrap_or_else(|| LineGraphs::new(self.new_rail_graph()));
        rolled.reset(self.world.capital_cells.clone(), &existing_paths, &lines);
        let first = rolled.first_line;
        for k in 0..first {
            rolled.track(k, true);
        }
        for k in 0..n_lines {
            rolled.stations(first + k, true, &self.world.settlement_cells);
            if k != 0 {
                rolled.track(first + k, true);
            }
        }
        rolled.flush();
        let now = &self.world.rail_graph;
        rolled.g.station_axis.extend(now.station_axis.iter().map(|(&cell, &axis)| (cell, axis)));
        for &cell in &now.head_on {
            rolled.g.head_on.insert(cell);
        }
        rolled.g.start_cos = now.start_cos;
        for li in 0..n_lines {
            self.square_built_line(li, &mut rolled.g);
            if li + 1 < n_lines {
                // The line as now laid goes in, the next comes out.
                rolled.stations(first + li, false, &self.world.settlement_cells);
                rolled.paths[first + li] = self.route_line.line_paths[li].path.clone();
                rolled.stations(first + li, true, &self.world.settlement_cells);
                rolled.track(first + li, true);
                rolled.track(first + li + 1, false);
                rolled.flush();
            }
        }
        self.args.memo.built_scratch.get_or_insert_with(Default::default).rolled = Some(rolled);
    }

    /// Line `li` with its detours skipped, pulled tight and its ends squared on `g`.
    fn square_built_line(&mut self, li: usize, g: &mut PlanarRailGraphState<'a>) {
        let path = self.route_line.line_paths[li].path.clone();
        let skipped = self.skip_detours(&path, g);
        let tight = self.pull_tight(&skipped, g);
        // (Its own path is in `linePaths` by now, so the station check skips it.)
        self.route_line.line_paths[li].path = tight.clone();
        // A branch laid again keeps the station it was laid to.
        let run_on = !self.relay.reattached.contains(&self.route_line.line_paths[li].uid);
        self.route_line.line_paths[li].path = self.square_ends(&tight, Some(li), g, run_on);
    }

    /// Each line on the plan report, and the bulk lines' end stations.
    fn report_lines(&mut self) {
        for l in &self.route_line.line_paths {
            let ids: Vec<u32> = l.path.iter().filter_map(|c| self.world.settlement_by_cell.get(c).map(|s| s.id)).collect();
            let km = self.world.path_meters(&l.path) / 1000.0;
            let report = &mut self.report;
            if l.kind == RailLineKind::Bulk {
                report.bulk_station_ids.push(ids[0]);
                report.bulk_station_ids.push(ids[ids.len() - 1]);
            }
            let line = ReportLine { kind: l.kind, station_ids: ids, km, cost_km: km, tonnes: 0.0, score: 0.0, seat_id: l.seat, origin_ends: l.origin_ends };
            report.lines.push(line);
        }
    }

    /// The built network's own graph (the pinned routes and `built_items`), its stretches registered.
    fn built_graph_of(&mut self, built_items: &[Vec<u32>]) -> PlanarRailGraphState<'a> {
        let mut built_graph = match self.args.memo.built_scratch.as_mut().and_then(|s| s.built_graph.take()) {
            Some(mut bg) => {
                bg.reset_for_plan(self.world.capital_cells.clone());
                bg
            }
            None => self.new_rail_graph(),
        };
        self.world.clear_chains();
        for r in self.args.existing_pinned_rail_routes {
            built_graph.add_path(&r.cell_path);
            self.world.register_path(&r.cell_path);
        }
        for p in built_items {
            built_graph.add_path(p);
            self.world.register_path(p);
        }
        for (&cell, &tangent) in &self.world.rail_graph.pinned_tangent {
            built_graph.pinned_tangent.insert(cell, tangent);
        }
        built_graph
    }

    /// The axis of each station two tracks of one line run through: along the line through it as
    /// finally laid (read to the next station or THROUGH_SIGHT_M out each way).
    fn through_axes(&self, built_items: &[Vec<u32>]) -> FxHashMap<u32, [f64; 2]> {
        let mut sights: FxHashMap<u32, (u8, [[f64; 2]; 2])> = FxHashMap::default();
        for p in built_items {
            for i in 0..p.len() {
                let st = p[i];
                if !self.world.settlement_cells.contains(&st) {
                    continue;
                }
                // `p.slice(i + 1)`, then `p.slice(0, i).reverse()`.
                for back in [false, true] {
                    let way_len = if back { i } else { p.len() - i - 1 };
                    if way_len == 0 {
                        continue;
                    }
                    let way_at = |k: usize| if back { p[i - 1 - k] } else { p[i + 1 + k] };
                    let far = (0..way_len)
                        .map(way_at)
                        .find(|&c| self.world.settlement_cells.contains(&c) || self.world.cell_meters(st, c) >= THROUGH_SIGHT_M)
                        .unwrap_or_else(|| way_at(way_len - 1));
                    let entry = sights.entry(st).or_insert((0, [[0.0; 2]; 2]));
                    if (entry.0 as usize) < 2 {
                        entry.1[entry.0 as usize] = self.world.dir_of(st, far);
                    }
                    entry.0 = entry.0.saturating_add(1);
                }
            }
        }
        let mut through_axis: FxHashMap<u32, [f64; 2]> = FxHashMap::default();
        for (&st, &(cnt, ds)) in &sights {
            if cnt != 2 || self.world.rail_graph.pinned_tangent.contains_key(&st) {
                continue;
            }
            let (d1, d2) = (ds[0], ds[1]);
            if d1[0] * d2[0] + d1[1] * d2[1] > 0.0 {
                continue; // the line turns back here: not run through
            }
            let (ax, ay) = (d1[0] - d2[0], d1[1] - d2[1]);
            let l = crate::math::len2(ax, ay);
            if l > 0.0 {
                through_axis.insert(st, [ax / l, ay / l]);
            }
        }
        through_axis
    }

    /// Each station of the built graph with two or more tracks gets its axis: the through axis
    /// where two run through, else the plan's, else one settled afresh. A head-on terminus has none.
    fn settle_built_axes(&self, built_graph: &mut PlanarRailGraphState<'a>, through_axis: &FxHashMap<u32, [f64; 2]>) {
        let cells_nbs: Vec<(u32, usize)> = built_graph.node_neighbors.iter().map(|(&c, nbs)| (c, nbs.len())).collect();
        for (cell, size) in cells_nbs {
            if !self.world.settlement_cells.contains(&cell) || size < 2 || self.world.rail_graph.head_on.contains(&cell) {
                continue;
            }
            let through = if size == 2 { through_axis.get(&cell).copied() } else { None };
            match through.or_else(|| self.world.rail_graph.station_axis.get(&cell).copied()) {
                Some(axis) => {
                    built_graph.station_axis.insert(cell, axis);
                }
                None => built_graph.settle_axis(cell),
            }
        }
    }

    /// Keeps graph `g`, no longer needed, for the next `new_rail_graph` to clear and reuse.
    pub fn spare_graph(&self, g: PlanarRailGraphState<'a>) {
        let mut spare = self.world.spare_graphs.borrow_mut();
        if spare.len() < SPARE_GRAPHS {
            spare.push(g);
        }
    }

    /// A rail graph of the world's nodes, with nothing laid (a spare one cleared, if there is one).
    pub fn new_rail_graph(&self) -> PlanarRailGraphState<'a> {
        if let Some(mut g) = self.world.spare_graphs.borrow_mut().pop() {
            g.reset_for_plan(self.world.capital_cells.clone());
            return g;
        }
        PlanarRailGraphState::new(
            self.args.ground,
            self.args.state,
            self.world.nodes.clone(),
            self.world.capital_cells.clone(),
            self.world.ring_cache.clone(),
        )
    }

    /// Adds `path` to `g` with its stations marked.
    pub fn add_line_to(&self, g: &mut PlanarRailGraphState<'a>, path: &[u32]) {
        g.add_path(path);
        for &c in path {
            if self.world.settlement_cells.contains(&c) {
                g.mark_station(c);
            }
        }
    }
}
