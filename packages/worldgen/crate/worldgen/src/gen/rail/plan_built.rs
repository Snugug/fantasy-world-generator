//! Port of packages/generator/src/rail/plan-built.ts.
//!
//! The network as built: its charged length by land, the built graph and the axis of each station.

use rustc_hash::{FxHashMap, FxHashSet};

use crate::gen::rail::dry_land::edge_key;

use crate::core::WorldState;
use crate::gen::economy_trade::TrafficByClass;
use crate::gen::rail::graph::PlanarRailGraphState;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_economy::{rail_meters_over, RailLinks};
use crate::gen::rail::report::{RailLineKind, ReportLine};
use crate::gen::rail_economics::{rail_journey_cost, share_by_rail, RailEconomy};
use fmg_js::math::hypot2;
use fmg_js::JsMap;

/// `planBuilt`'s part: `{ builtGraph, builtLinks, chainTraffic }`.
#[derive(Default)]
pub struct PlanBuilt<'a> {
    /// `builtGraph` (Some once planBuilt ran).
    pub built_graph: Option<PlanarRailGraphState<'a>>,
    pub built_links: RailLinks,
    /// `chainTraffic`, by `pair_key_of(a, b)`.
    pub chain_traffic: JsMap<(u32, u32), TrafficByClass>,
}

/// The `railFeederTonnes.set(state, (stationId, settlementId, legCost) => ...)` closure as data: it
/// owns what the closure captured (the built links, a copy of the plan's economy, its own cache of
/// rail metres from each station). Kept in `RailReports.feeder_tonnes`.
#[derive(Clone, Debug)]
pub struct FeederTonnes {
    pub built_links: RailLinks,
    pub economy: RailEconomy,
    /// `fromStation`: rail metres from a station to every other, by station id (a pure memo).
    from_station: FxHashMap<u32, JsMap<u32, f64>>,
}

impl FeederTonnes {
    /// Tonnes a year a feeder road from settlement `settlement_id` to station `station_id`, costing
    /// `leg_cost` a tonne, brings onto the railway.
    pub fn call(&mut self, _state: &WorldState, station_id: u32, settlement_id: u32, leg_cost: f64) -> f64 {
        if !self.built_links.contains_key(&station_id) {
            return 0.0;
        }
        if !self.from_station.contains_key(&station_id) {
            let m = rail_meters_over(&self.built_links, station_id).meters;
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

const THROUGH_SIGHT_M: f64 = 20_000.0;

/// The graphs planBuilt squares each line against: the pinned routes and every line but that one,
/// with the stations of every line marked. The TS builds one afresh per line; here one graph is
/// rolled from line to line (the line just squared goes in as it now is, the next comes out), kept
/// by counts so that every mark the readers use comes out as a fresh build leaves it:
/// * nodes and their ring marks follow from which cells are on track (counts per cell);
/// * edges, half-edges, segments and the squares' sums follow from which edges are laid (a count per
///   edge); a segment taken up leaves its squares (the crossing test reads no order among them);
/// * a node's neighbours are listed again, whenever a path through it comes or goes, in the order a
///   fresh build adds them: the paths in build order (pinned routes, then lines by index), each
///   path's edges in order;
/// * station rings follow from which settlement cells are on some line (counts).
///
/// Only the Map's node order is not kept (the readers only look nodes up; NodeNbs panics if it is
/// iterated).
struct LineGraphs<'a> {
    g: PlanarRailGraphState<'a>,
    /// Paths by slot: pinned routes first, then the lines.
    paths: Vec<Vec<u32>>,
    /// The first line's slot.
    first_line: usize,
    /// Slots of the paths on track through each cell, ascending (one entry per path).
    slots_of: Vec<Vec<u32>>,
    c1: Vec<u32>,
    c2: Vec<u32>,
    /// Lines whose path holds each settlement cell (one per line).
    station_lines: FxHashMap<u32, u32>,
    ring_cnt: Vec<u32>,
    /// Laid edges: (paths laying it, its segment).
    edge_cnt: FxHashMap<u64, (u32, u32)>,
    ring_dirty: Vec<u32>,
    ring_flag: Vec<u8>,
    nb_dirty: Vec<u32>,
    nb_flag: Vec<u8>,
    seen: Vec<u32>,
    seen_gen: u32,
    scratch: Vec<u32>,
}

impl<'a> LineGraphs<'a> {
    fn new(g: PlanarRailGraphState<'a>, existing: &[&[u32]], lines: &[Vec<u32>]) -> Self {
        let n = g.state.mesh.cell_count as usize;
        let mut paths: Vec<Vec<u32>> = existing.iter().map(|p| p.to_vec()).collect();
        let first_line = paths.len();
        paths.extend(lines.iter().cloned());
        LineGraphs {
            g,
            paths,
            first_line,
            slots_of: vec![Vec::new(); n],
            c1: vec![0; n],
            c2: vec![0; n],
            station_lines: FxHashMap::default(),
            ring_cnt: vec![0; n],
            edge_cnt: FxHashMap::default(),
            ring_dirty: Vec::new(),
            ring_flag: vec![0; n],
            nb_dirty: Vec::new(),
            nb_flag: vec![0; n],
            seen: vec![0; n],
            seen_gen: 0,
            scratch: Vec::new(),
        }
    }

    fn next_gen(&mut self) -> u32 {
        self.seen_gen = self.seen_gen.wrapping_add(1);
        if self.seen_gen == 0 {
            self.seen.fill(0);
            self.seen_gen = 1;
        }
        self.seen_gen
    }

    #[inline]
    fn ring_mark(&mut self, c: u32) {
        if self.ring_flag[c as usize] == 0 {
            self.ring_flag[c as usize] = 1;
            self.ring_dirty.push(c);
        }
    }

    /// Cell `c` comes onto track (`on`) or leaves it: the counts round it.
    fn node_turn(&mut self, c: u32, on: bool) {
        let state = self.g.state;
        let mesh = &state.mesh;
        self.ring_mark(c);
        for k in mesh.cell_neighbor_offsets[c as usize] as usize..mesh.cell_neighbor_offsets[c as usize + 1] as usize {
            let x = mesh.cell_neighbor_ids[k];
            self.ring_mark(x);
            let before = self.c1[x as usize];
            self.c1[x as usize] = if on { before + 1 } else { before - 1 };
            let now = self.c1[x as usize];
            if (before == 0) != (now == 0) {
                for k2 in mesh.cell_neighbor_offsets[x as usize] as usize..mesh.cell_neighbor_offsets[x as usize + 1] as usize {
                    let y = mesh.cell_neighbor_ids[k2];
                    self.ring_mark(y);
                    if now > 0 {
                        self.c2[y as usize] += 1;
                    } else {
                        self.c2[y as usize] -= 1;
                    }
                }
            }
        }
    }

    /// Slot `slot`'s path goes on track (`on`) or comes off it.
    fn track(&mut self, slot: usize, on: bool) {
        let gen = self.next_gen();
        let path = std::mem::take(&mut self.paths[slot]);
        for &c in &path {
            let cu = c as usize;
            if self.nb_flag[cu] == 0 {
                self.nb_flag[cu] = 1;
                self.nb_dirty.push(c);
            }
            if self.seen[cu] == gen {
                continue;
            }
            self.seen[cu] = gen;
            let slots = &mut self.slots_of[cu];
            let at = slots.partition_point(|&x| (x as usize) < slot);
            if on {
                slots.insert(at, slot as u32);
            } else {
                slots.remove(at);
            }
            let len = slots.len();
            if (on && len == 1) || (!on && len == 0) {
                self.node_turn(c, on);
            }
        }
        for i in 0..path.len().saturating_sub(1) {
            let (u, v) = (path[i], path[i + 1]);
            if u == v {
                continue;
            }
            let key = edge_key(u, v);
            if on {
                let e = self.edge_cnt.entry(key).or_insert((0, 0));
                e.0 += 1;
                if e.0 == 1 {
                    e.1 = self.g.edge_on(u, v);
                }
            } else {
                let e = self.edge_cnt.get_mut(&key).expect("edge laid");
                e.0 -= 1;
                if e.0 == 0 {
                    let seg = e.1;
                    self.edge_cnt.remove(&key);
                    self.g.edge_off(u, v, seg);
                }
            }
        }
        self.paths[slot] = path;
    }

    /// Line slot `slot`'s stations marked (`on`) or unmarked.
    fn stations(&mut self, slot: usize, on: bool, settlement_cells: &FxHashSet<u32>) {
        let gen = self.next_gen();
        let path = std::mem::take(&mut self.paths[slot]);
        for &c in &path {
            if self.seen[c as usize] == gen || !settlement_cells.contains(&c) {
                continue;
            }
            self.seen[c as usize] = gen;
            let cnt = self.station_lines.entry(c).or_insert(0);
            let flips = if on {
                *cnt += 1;
                *cnt == 1
            } else {
                *cnt -= 1;
                *cnt == 0
            };
            if flips {
                let ring = self.g.ring_of(c);
                for &x in ring.iter() {
                    let r = &mut self.ring_cnt[x as usize];
                    if on {
                        *r += 1;
                    } else {
                        *r -= 1;
                    }
                    let lit = *r > 0;
                    self.g.set_station_ring(x, lit);
                }
            }
        }
        self.paths[slot] = path;
    }

    /// The marks and neighbour lists of the cells touched since the last flush.
    fn flush(&mut self) {
        for i in 0..self.ring_dirty.len() {
            let c = self.ring_dirty[i];
            self.ring_flag[c as usize] = 0;
            let on = !self.slots_of[c as usize].is_empty();
            self.g.set_ring_marks(c, on, self.c1[c as usize], self.c2[c as usize]);
        }
        self.ring_dirty.clear();
        for i in 0..self.nb_dirty.len() {
            let c = self.nb_dirty[i];
            self.nb_flag[c as usize] = 0;
            // The order a fresh build adds them in: paths in slot order, edges along each path.
            self.scratch.clear();
            for &slot in &self.slots_of[c as usize] {
                let p = &self.paths[slot as usize];
                for k in 0..p.len() {
                    if p[k] != c {
                        continue;
                    }
                    if k > 0 && p[k - 1] != c && !self.scratch.contains(&p[k - 1]) {
                        self.scratch.push(p[k - 1]);
                    }
                    if k + 1 < p.len() && p[k + 1] != c && !self.scratch.contains(&p[k + 1]) {
                        self.scratch.push(p[k + 1]);
                    }
                }
            }
            self.g.node_neighbors.replace(c, &self.scratch);
        }
        self.nb_dirty.clear();
    }
}

impl<'a> Plan<'a> {
    /// `planBuilt(...)`. Returns whether the built graph has any edge (plan.ts returns `[]` otherwise).
    pub fn plan_built(&mut self) -> bool {
        let state = self.args.state;
        let tg = self.args.ground;
        let existing = self.args.existing_pinned_rail_routes;
        for l in &self.route_line.line_paths {
            for &c in &l.path {
                if self.world.settlement_cells.contains(&c) {
                    self.through_running.station_cells_all.insert(c);
                }
            }
        }
        // `g` for line li: the pinned routes and every other line, every line's stations marked (see LineGraphs).
        let n_lines = self.route_line.line_paths.len();
        if n_lines > 0 {
            let existing_paths: Vec<&[u32]> = existing.iter().map(|r| &r.cell_path[..]).collect();
            let lines: Vec<Vec<u32>> = self.route_line.line_paths.iter().map(|l| l.path.clone()).collect();
            let mut rolled = LineGraphs::new(self.new_rail_graph(), &existing_paths, &lines);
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
            for (&cell, &axis) in &now.station_axis {
                rolled.g.station_axis.insert(cell, axis);
            }
            for &cell in &now.head_on {
                rolled.g.head_on.insert(cell);
            }
            rolled.g.start_cos = now.start_cos;
            for li in 0..n_lines {
                let g = &mut rolled.g;
                let path = self.route_line.line_paths[li].path.clone();
                let skipped = self.skip_detours(&path, g);
                let tight = self.pull_tight(&skipped, g);
                self.route_line.line_paths[li].path = tight;
                // (Its own path is in `linePaths` by now, so the station check skips it.)
                // A branch laid again keeps the station it was laid to.
                let run_on = !self.relay.reattached.contains(&self.route_line.line_paths[li].uid);
                let path = self.route_line.line_paths[li].path.clone();
                self.route_line.line_paths[li].path = self.square_ends(&path, Some(li), g, run_on);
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
        }
        let _ = tg;
        // ---- What is built: the whole plan (one network; maturity is parked).
        let built_items: Vec<Vec<u32>> = self.route_line.line_paths.iter().map(|l| l.path.clone()).collect();
        for li in 0..self.route_line.line_paths.len() {
            let l = &self.route_line.line_paths[li];
            let ids2: Vec<u32> = l.path.iter().filter(|c| self.world.settlement_cells.contains(c)).map(|c| self.world.settlement_by_cell[c].id).collect();
            let km = self.path_meters(&l.path) / 1000.0;
            let (kind, seat, origin_ends) = (l.kind, l.seat, l.origin_ends.clone().filter(|s| !s.is_empty()));
            self.report.report.lines.push(ReportLine { kind, station_ids: ids2.clone(), km, cost_km: km, tonnes: 0.0, score: 0.0, seat_id: seat, origin_ends });
            if kind == RailLineKind::Bulk {
                self.report.report.bulk_station_ids.push(ids2[0]);
                self.report.report.bulk_station_ids.push(ids2[ids2.len() - 1]);
            }
        }
        for (&land, &km) in &self.corridor.km_on_land {
            self.report.report.charged_km.insert_num(land as f64, km);
        }
        // The built network: its own graph, with the station layouts of the mature plan.
        let mut built_graph = self.new_rail_graph();
        self.world.clear_chains();
        for r in existing {
            let path: Vec<u32> = r.cell_path.to_vec();
            built_graph.add_path(&path);
            self.world.register_path(&path);
        }
        for p in &built_items {
            built_graph.add_path(p);
            self.world.register_path(p);
        }
        for (&cell, &tangent) in &self.world.rail_graph.pinned_tangent {
            built_graph.pinned_tangent.insert(cell, tangent);
        }
        // A station two tracks run through lies along the line through it as finally laid.
        let mut through_axis: FxHashMap<u32, [f64; 2]> = FxHashMap::default();
        {
            let mut sights: JsMap<u32, Vec<[f64; 2]>> = JsMap::default();
            for p in &built_items {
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
                        let mut far = way_at(way_len - 1);
                        for k in 0..way_len {
                            let c = way_at(k);
                            if self.world.settlement_cells.contains(&c) || self.cell_meters(st, c) >= THROUGH_SIGHT_M {
                                far = c;
                                break;
                            }
                        }
                        let d = self.dir_of(st, far);
                        sights.entry(st).or_default().push(d);
                    }
                }
            }
            for (&st, ds) in &sights {
                if ds.len() != 2 || self.world.rail_graph.pinned_tangent.contains_key(&st) {
                    continue;
                }
                let (d1, d2) = (ds[0], ds[1]);
                if d1[0] * d2[0] + d1[1] * d2[1] > 0.0 {
                    continue; // the line turns back here: not run through
                }
                let ax = d1[0] - d2[0];
                let ay = d1[1] - d2[1];
                let l = hypot2(ax, ay);
                if l > 0.0 {
                    through_axis.insert(st, [ax / l, ay / l]);
                }
            }
        }
        let cells_nbs: Vec<(u32, usize)> = built_graph.node_neighbors.iter().map(|(&c, nbs)| (c, nbs.len())).collect();
        for (cell, size) in cells_nbs {
            // A head-on terminus has no axis: each line ends there in its own direction.
            if !self.world.settlement_cells.contains(&cell) || size < 2 || self.world.rail_graph.head_on.contains(&cell) {
                continue;
            }
            let axis = (if size == 2 { through_axis.get(&cell).copied() } else { None }).or_else(|| self.world.rail_graph.station_axis.get(&cell).copied());
            match axis {
                Some(axis) => {
                    built_graph.station_axis.insert(cell, axis);
                }
                None => built_graph.settle_axis(cell),
            }
        }
        let built_links = self.rail_links(&[]);
        let chain_traffic = self.traffic_over(&built_links);
        self.reports.feeder_tonnes =
            Some(FeederTonnes { built_links: built_links.clone(), economy: self.economy().clone(), from_station: FxHashMap::default() });
        let _ = state;
        let any = !built_graph.edges.is_empty();
        self.built = PlanBuilt { built_graph: Some(built_graph), built_links, chain_traffic };
        any
    }

    /// `new PlanarRailGraphState(state, nodeNx, nodeNy, capitalCells, ringCache)`.
    pub fn new_rail_graph(&self) -> PlanarRailGraphState<'a> {
        PlanarRailGraphState::new(
            self.args.ground,
            self.args.state,
            self.world.nodes.clone(),
            self.world.capital_cells.clone(),
            self.world.ring_cache.clone(),
        )
    }
}
