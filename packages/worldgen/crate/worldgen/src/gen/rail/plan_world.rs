//! Port of packages/generator/src/rail/plan-world.ts.
//!
//! The report of a plan, and the world as the plan reads it: settlements by cell, the ground,
//! tunnels, the graph with pinned track on it, and which stations are joined.

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use rustc_hash::{FxHashMap, FxHashSet};

use crate::core::{AdministrativeTier, CultureStatus, Settlement, WorldState};
use crate::gen::det_geo::{haversine_meters, lon_lat_to_mercator_normalized};
use crate::gen::rail::dry_land::{edge_key, unit_vec};
use crate::gen::rail::graph::{PlanarRailGraphState, RingCache};
use crate::gen::rail::half_edge_metrics::{create_half_edge_ground, precompute_half_edge_metrics};
use crate::gen::rail::lay_rules::LayRules;
use crate::gen::rail::plan_args::RailPlanArgs;
use crate::gen::rail::plan_memo::{RailNodes, EARTHWORKS_METERS, GROUND_PROFILE_OPTS};
use crate::gen::rail::report::RailPlanReport;
use crate::gen::rail::rules::RAILWAY_ENGINEERING_RULES;
use crate::gen::rail::search_types::{create_rail_search_scratch, RailSearchScratch};
use crate::gen::rail::step_ground::{HalfEdgeMetrics, TunnelOnFill, RAIL_HEIGHT_CUTOFF_METERS};
use crate::gen::rail_economics::RAIL_ECONOMICS;
use crate::gen::road_graph::compute_dry_land_components;
use fmg_js::{JsMap, JsSet};

/// `planReport`'s part: the report of this plan (TS also returns `cells`, `mesh`, `meta`: read them
/// from `args.state`). The TS sets `railPlanReports.set(state, report)` here; the entry function
/// hands the report to the caller's `RailReports` when the plan ends.
pub struct PlanReport {
    pub report: RailPlanReport,
}

/// `planReport(args)`.
pub fn plan_report(_args: &RailPlanArgs<'_>) -> PlanReport {
    PlanReport { report: RailPlanReport::new() }
}

/// One entry of `chainList`: track between two consecutive stations (low id, high id), cells low id → high id.
#[derive(Clone, Debug)]
pub struct Chain {
    pub lo: u32,
    pub hi: u32,
    pub chain: Vec<u32>,
    /// Its length (NaN until asked for).
    pub meters: Cell<f64>,
    /// Its cells' box: least and greatest lon, least and greatest lat (once asked for).
    pub bbox: Cell<Option<[f64; 4]>>,
}

/// `planWorld`'s part.
pub struct PlanWorld<'a> {
    pub state: &'a WorldState,
    /// `R` (planet radius, m).
    pub r: f64,
    pub avoid: Vec<u8>,
    /// Towns a line could neither run straight through nor keep clear of.
    pub bent_through: FxHashSet<u32>,
    pub capital_cells: Rc<FxHashSet<u32>>,
    pub capitals: Vec<&'a Settlement>,
    /// `chainByPair`: by `pair_key_of(a, b)`, the index of the chain in `chain_list` (the TS map holds
    /// the same arrays as chainList, added and cleared together: `chainByPair.get(k)` is
    /// `chain_list[i].chain`, `chainByPair.values()` is `chain_list` in order).
    pub chain_by_pair: JsMap<(u32, u32), usize>,
    pub chain_list: Vec<Chain>,
    /// `memo.distOf` (moved out of the memo for the plan, put back at the end).
    pub dist_of: Vec<Option<&'a Settlement>>,
    /// `memo.distRows` (moved out of the memo for the plan, put back at the end).
    pub dist_rows: RefCell<Vec<Option<Vec<f64>>>>,
    pub he_metrics: HalfEdgeMetrics<'a>,
    /// `idSpan.now`.
    pub id_span: u32,
    pub joined_of: FxHashMap<u32, Vec<u32>>,
    pub land_comp: Vec<i32>,
    pub lay_rules: LayRules,
    /// `nodeNx`, `nodeNy`, `nodeLon`, `nodeLat` (= memo.nodes).
    pub nodes: Rc<RailNodes>,
    pub pinned_edges: FxHashSet<u64>,
    /// `railGraph.now`.
    pub rail_graph: PlanarRailGraphState<'a>,
    pub rail_scratch: RailSearchScratch,
    pub ring_cache: Rc<RingCache>,
    pub settlement_by_cell: FxHashMap<u32, &'a Settlement>,
    pub settlement_by_id: FxHashMap<u32, &'a Settlement>,
    pub settlement_cells: FxHashSet<u32>,
    pub stationable: Vec<&'a Settlement>,
    pub stations: JsSet<u32>,
    pub tunnel_grade: f64,
    /// Union-find over settlement ids.
    pub parent: FxHashMap<u32, u32>,
    pub seed_root: FxHashSet<u32>,
}

/// `pairKeyOf(a, b)` as a map key: `(min, max)`.
#[inline]
pub fn pair_key_of(a: u32, b: u32) -> (u32, u32) {
    if a < b {
        (a, b)
    } else {
        (b, a)
    }
}

/// `pairKeyOf(a, b)` as the TS string `min:max` (for keys that end in the report).
pub fn pair_key_str(a: u32, b: u32) -> String {
    let (lo, hi) = pair_key_of(a, b);
    format!("{lo}:{hi}")
}

impl<'a> PlanWorld<'a> {
    /// `planWorld(args, reportPart)`. Mutates the memo as the TS does (round, servicesAsked, legs
    /// pruning, nodes, ground, rings, distOf/distRows which are moved into the world).
    pub fn build(args: &mut RailPlanArgs<'a>, _report: &mut PlanReport) -> PlanWorld<'a> {
        let state: &'a WorldState = args.state;
        let ordered = args.ordered_settlements;
        let river_threshold = args.river_threshold;
        let tech = args.tech;
        let mesh = &state.mesh;
        let cells = &state.cells;
        let memo = &mut args.memo;
        // Searches no plan has asked for since the plan before last are let go.
        memo.round += 1;
        memo.services_asked = None;
        {
            let round = memo.round;
            let mut i = 0;
            while i < memo.legs.len() {
                let list = &memo.legs[i];
                let kept_n = list.iter().filter(|e| e.round as f64 >= round as f64 - 2.0).count();
                if kept_n == 0 {
                    memo.legs.shift_remove_index(i);
                    continue;
                } else if kept_n != list.len() {
                    let list = &mut memo.legs[i];
                    list.retain(|e| e.round as f64 >= round as f64 - 2.0);
                }
                i += 1;
            }
        }
        let r = state.meta.planet_radius_meters;
        let mut settlement_by_cell: FxHashMap<u32, &'a Settlement> = FxHashMap::default();
        for &s in ordered {
            settlement_by_cell.entry(s.cell_id).or_insert(s);
        }
        let settlement_cells: FxHashSet<u32> = settlement_by_cell.keys().copied().collect();
        // Only the settlement that owns its cell can be a station.
        let stationable: Vec<&'a Settlement> =
            ordered.iter().copied().filter(|s| std::ptr::eq(*settlement_by_cell.get(&s.cell_id).unwrap(), *s)).collect();
        // Where track through each cell runs: the same in every plan, so worked out once; only read.
        let cell_count = mesh.cell_count as usize;
        let nodes: Rc<RailNodes> = match &memo.nodes {
            Some(n) => n.clone(),
            None => {
                let mut n = RailNodes {
                    nx: vec![0.0; cell_count],
                    ny: vec![0.0; cell_count],
                    lon: vec![0.0; cell_count],
                    lat: vec![0.0; cell_count],
                };
                for c in 0..cell_count {
                    let s = settlement_by_cell.get(&(c as u32)).copied();
                    let [nx, ny] = match s {
                        Some(s) => lon_lat_to_mercator_normalized(s.lon, s.lat),
                        None => lon_lat_to_mercator_normalized(mesh.cell_lon[c] as f64, mesh.cell_lat[c] as f64),
                    };
                    n.nx[c] = nx;
                    n.ny[c] = ny;
                    n.lon[c] = match s {
                        Some(s) => s.lon,
                        None => mesh.cell_lon[c] as f64,
                    };
                    n.lat[c] = match s {
                        Some(s) => s.lat,
                        None => mesh.cell_lat[c] as f64,
                    };
                }
                let n = Rc::new(n);
                memo.nodes = Some(n.clone());
                n
            }
        };
        let capitals: Vec<&'a Settlement> =
            stationable.iter().copied().filter(|s| s.administrative_tier == AdministrativeTier::Capital).collect();
        let capital_cells: Rc<FxHashSet<u32>> = Rc::new(capitals.iter().map(|s| s.cell_id).collect());
        let total = mesh.cell_neighbor_ids.len();
        let kept_ground = memo.ground.get_or_insert_with(|| Rc::new(RefCell::new(create_half_edge_ground(total)))).clone();
        let mut he_metrics =
            precompute_half_edge_metrics(args.ground, state, river_threshold, args.barred.iter().copied(), Some(kept_ground));
        let mut settlement_by_id: FxHashMap<u32, &'a Settlement> = FxHashMap::default();
        for &s in ordered {
            // `new Map(entries)`: a later entry of the same id wins.
            settlement_by_id.insert(s.id, s);
        }
        // One more than the highest settlement id: two ids `a`, `b` make the one number `a * idSpan + b`.
        let mut id_span: u32 = 1;
        for s in ordered {
            if s.id >= id_span {
                id_span = s.id + 1;
            }
        }
        // Tunnels.
        let tunnel_grade = GROUND_PROFILE_OPTS.tunnel_grade;
        let tunneller_cultures: FxHashSet<u32> = state
            .cultures
            .iter()
            .filter(|c| {
                c.status.unwrap_or(CultureStatus::Living) == CultureStatus::Living
                    && RAIL_ECONOMICS.tunneller_styles.contains(&c.architectural_style.as_str())
            })
            .map(|c| c.id)
            .collect();
        let tunneller_polities: FxHashSet<u32> =
            state.polities.iter().filter(|p| tunneller_cultures.contains(&p.dominant_culture_id)).map(|p| p.id).collect();
        if tech.rail_tunnels {
            he_metrics.on_fill =
                Some(TunnelOnFill::new(total, tunnel_grade, tunneller_polities.clone(), tech.rail_maturity, river_threshold));
        }
        // What laying a line on the ground holds it to: the planner's own rules and prices.
        let lay_rules = LayRules {
            ruling_gradient: RAILWAY_ENGINEERING_RULES.ruling_gradient,
            steep_grade_onset: RAILWAY_ENGINEERING_RULES.steep_grade_onset,
            climb_cost_meters_per_meter: RAILWAY_ENGINEERING_RULES.climb_cost_meters_per_meter,
            curve_grade_compensation_factor: RAILWAY_ENGINEERING_RULES.curve_grade_compensation_factor,
            height_cutoff_meters: RAIL_HEIGHT_CUTOFF_METERS,
            bridge_cost_factor: RAILWAY_ENGINEERING_RULES.bridge_cost_factor,
            earthworks_meters: EARTHWORKS_METERS,
            tunnel_grade: if tech.rail_tunnels { Some(tunnel_grade) } else { None },
            river_threshold,
            rail_maturity: tech.rail_maturity,
            tunneller_polities,
            gate_steps: Default::default(),
        };
        let rail_scratch = create_rail_search_scratch(total);
        let ring_cache = memo.rings.get_or_insert_with(|| Rc::new(RingCache::default())).clone();
        let rail_graph = PlanarRailGraphState::new(args.ground, state, nodes.clone(), capital_cells.clone(), ring_cache.clone());
        let land_comp = compute_dry_land_components(state);
        // Straight distances between settlements, kept by id (see the TS).
        if memo.dist_of.is_none() {
            let mut dist_of: Vec<Option<&'a Settlement>> = Vec::new();
            if (id_span as f64) <= 4.0 * ordered.len() as f64 + 4096.0 {
                for &s in ordered {
                    let i = s.id as usize;
                    if dist_of.len() <= i {
                        dist_of.resize(i + 1, None);
                    }
                    if dist_of[i].is_none() {
                        dist_of[i] = Some(s);
                    }
                }
            }
            memo.dist_of = Some(dist_of);
            memo.dist_rows = Some(Vec::new());
        }
        let dist_of = memo.dist_of.take().unwrap();
        let dist_rows = RefCell::new(memo.dist_rows.take().unwrap_or_default());

        let mut world = PlanWorld {
            state,
            r,
            avoid: vec![0; cell_count],
            bent_through: FxHashSet::default(),
            capital_cells,
            capitals,
            chain_by_pair: JsMap::default(),
            chain_list: Vec::new(),
            dist_of,
            dist_rows,
            he_metrics,
            id_span,
            joined_of: FxHashMap::default(),
            land_comp,
            lay_rules,
            nodes,
            pinned_edges: FxHashSet::default(),
            rail_graph,
            rail_scratch,
            ring_cache,
            settlement_by_cell,
            settlement_by_id,
            settlement_cells,
            stationable,
            stations: JsSet::default(),
            tunnel_grade,
            parent: FxHashMap::default(),
            seed_root: FxHashSet::default(),
        };
        for r in args.existing_pinned_rail_routes {
            let path: Vec<u32> = r.cell_path.iter().copied().collect();
            world.rail_graph.add_path(&path);
            for i in 0..path.len().saturating_sub(1) {
                world.pinned_edges.insert(edge_key(path[i], path[i + 1]));
            }
            world.register_path(&path);
            world.stations.insert(r.from_settlement_id as u32);
            world.stations.insert(r.to_settlement_id as u32);
            world.union(r.from_settlement_id as u32, r.to_settlement_id as u32);
            // A pinned route keeps its geometry, so the tangent it has at a station is that station's axis.
            let n = r.coordinates.len();
            if path.len() >= 2 && n >= 4 {
                let ends: [(u32, usize, usize); 2] = [(path[0], 0, 2), (path[path.len() - 1], n - 2, n - 4)];
                for (cell, at, next) in ends {
                    if !world.settlement_cells.contains(&cell) || world.rail_graph.pinned_tangent.contains_key(&cell) {
                        continue;
                    }
                    let [x0, y0] = lon_lat_to_mercator_normalized(r.coordinates[at] as f64, r.coordinates[at + 1] as f64);
                    let [x1, y1] = lon_lat_to_mercator_normalized(r.coordinates[next] as f64, r.coordinates[next + 1] as f64);
                    if fmg_js::math::hypot2(x1 - x0, y1 - y0) > 1e-12 {
                        world.rail_graph.pinned_tangent.insert(cell, unit_vec(x1 - x0, y1 - y0));
                    }
                }
            }
        }
        for r in args.existing_pinned_rail_routes {
            for &c in r.cell_path.iter() {
                if world.settlement_cells.contains(&c) {
                    world.rail_graph.settle_axis(c);
                }
            }
        }
        world
    }

    /// `dist(a, b)`: straight metres between two settlements (kept by id, see the TS).
    pub fn dist(&self, a: &Settlement, b: &Settlement) -> f64 {
        let i = a.id as usize;
        let j = b.id as usize;
        let same = |k: usize, s: &Settlement| matches!(self.dist_of.get(k), Some(Some(x)) if std::ptr::eq(*x, s));
        if !same(i, a) || !same(j, b) {
            return haversine_meters(a.lon, a.lat, b.lon, b.lat, self.r);
        }
        let mut rows = self.dist_rows.borrow_mut();
        if rows.len() <= i {
            rows.resize(i + 1, None);
        }
        let row = rows[i].get_or_insert_with(|| vec![f64::NAN; self.id_span as usize]);
        let mut m = row[j];
        if m.is_nan() {
            m = haversine_meters(a.lon, a.lat, b.lon, b.lat, self.r);
            row[j] = m;
        }
        m
    }

    /// `find(x)` (union-find with path compression).
    pub fn find(&mut self, x: u32) -> u32 {
        let mut root = x;
        while self.parent.get(&root).copied().unwrap_or(root) != root {
            root = self.parent[&root];
        }
        let mut cur = x;
        while cur != root {
            let next = self.parent.get(&cur).copied().unwrap_or(cur);
            self.parent.insert(cur, root);
            cur = next;
        }
        root
    }

    /// `union(a, b)`.
    pub fn union(&mut self, a: u32, b: u32) {
        let ra = self.find(a);
        let rb = self.find(b);
        if ra == rb {
            return;
        }
        let (keep, drop) = if ra < rb { (ra, rb) } else { (rb, ra) };
        self.parent.insert(drop, keep);
        if self.seed_root.contains(&drop) {
            self.seed_root.remove(&drop);
            self.seed_root.insert(keep);
        }
    }

    /// `splitAtStations(path)`: the pieces of `path` between consecutive settlement cells (inclusive).
    pub fn split_at_stations(&self, path: &[u32]) -> Vec<Vec<u32>> {
        let mut out = Vec::new();
        let mut start: i64 = -1;
        for i in 0..path.len() {
            if !self.settlement_cells.contains(&path[i]) {
                continue;
            }
            if start >= 0 && i as i64 > start {
                out.push(path[start as usize..=i].to_vec());
            }
            start = i as i64;
        }
        out
    }

    /// Same pieces as `split_at_stations`, as index ranges `(start, end)` inclusive (no copies).
    pub fn split_ranges_at_stations(&self, path: &[u32]) -> Vec<(usize, usize)> {
        let mut out = Vec::new();
        let mut start: i64 = -1;
        for i in 0..path.len() {
            if !self.settlement_cells.contains(&path[i]) {
                continue;
            }
            if start >= 0 && i as i64 > start {
                out.push((start as usize, i));
            }
            start = i as i64;
        }
        out
    }

    /// `registerPath(path)`.
    pub fn register_path(&mut self, path: &[u32]) {
        for &c in path {
            if let Some(s) = self.settlement_by_cell.get(&c).copied() {
                self.stations.insert(s.id);
                self.rail_graph.mark_station(c);
            }
        }
        for (lo, hi) in self.split_ranges_at_stations(path) {
            let seg = &path[lo..=hi];
            let a = self.settlement_by_cell[&seg[0]];
            let b = self.settlement_by_cell[&seg[seg.len() - 1]];
            if a.id == b.id {
                continue;
            }
            let key = pair_key_of(a.id, b.id);
            if !self.chain_by_pair.contains_key(&key) {
                let chain: Vec<u32> = if a.id < b.id { seg.to_vec() } else { seg.iter().rev().copied().collect() };
                self.chain_by_pair.insert(key, self.chain_list.len());
                self.chain_list.push(Chain {
                    lo: a.id.min(b.id),
                    hi: a.id.max(b.id),
                    chain,
                    meters: Cell::new(f64::NAN),
                    bbox: Cell::new(None),
                });
                self.joined_of.entry(a.id).or_default().push(b.id);
                self.joined_of.entry(b.id).or_default().push(a.id);
            }
            self.union(a.id, b.id);
        }
    }

    /// `chainByPair.get(pairKeyOf(a, b))`.
    #[inline]
    pub fn chain_of(&self, a: u32, b: u32) -> Option<&Vec<u32>> {
        self.chain_by_pair.get(&pair_key_of(a, b)).map(|&i| &self.chain_list[i].chain)
    }

    /// `chainByPair.clear(); chainList.length = 0; joinedOf.clear()` (planBuilt).
    pub fn clear_chains(&mut self) {
        self.chain_by_pair.clear();
        self.chain_list.clear();
        self.joined_of.clear();
    }

    /// `halfEdgeOf(u, v)`: the half-edge from `u` to its neighbour `v`, or -1.
    #[inline]
    pub fn half_edge_of(&self, u: u32, v: u32) -> i32 {
        let mesh = &self.state.mesh;
        let e = mesh.cell_neighbor_offsets[u as usize + 1];
        let mut he = mesh.cell_neighbor_offsets[u as usize];
        while he < e {
            if mesh.cell_neighbor_ids[he as usize] == v {
                return he as i32;
            }
            he += 1;
        }
        -1
    }

    /// `isNeighbour(u, v)`.
    #[inline]
    pub fn is_neighbour(&self, u: u32, v: u32) -> bool {
        self.half_edge_of(u, v) >= 0
    }

    /// `tunnelMetersOfHalfEdge(u, v)`.
    pub fn tunnel_meters_of_half_edge(&mut self, u: u32, v: u32) -> f64 {
        let he = self.half_edge_of(u, v);
        if he >= 0 && self.he_metrics.tunnel().is_some() && self.he_metrics.ensure(he as u32) > 0 && self.he_metrics.steep[he as usize] == 1 {
            self.he_metrics.tunnel().unwrap().meters[he as usize] as f64
        } else {
            0.0
        }
    }

    /// `tunnelCostOfStep(u, v)`.
    pub fn tunnel_cost_of_step(&mut self, u: u32, v: u32) -> f64 {
        let he = self.half_edge_of(u, v);
        if he >= 0 && self.he_metrics.tunnel().is_some() && self.he_metrics.ensure(he as u32) > 0 {
            self.he_metrics.tunnel().unwrap().cost_per_meter[he as usize] as f64
        } else {
            0.0
        }
    }

    /// `tunnelRules.now !== undefined`.
    #[inline]
    pub fn tunnels_on(&self) -> bool {
        self.he_metrics.tunnel().is_some()
    }

    /// `nodeNx[c]` etc.
    #[inline]
    pub fn node_nx(&self, c: u32) -> f64 {
        self.nodes.nx[c as usize]
    }
    #[inline]
    pub fn node_ny(&self, c: u32) -> f64 {
        self.nodes.ny[c as usize]
    }
}
