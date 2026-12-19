//! The world as a plan reads it: settlements by cell, the ground, tunnels, the graph with pinned
//! track on it, and which stations are joined.

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use rustc_hash::{FxHashMap, FxHashSet};

use crate::core::geo::lon_lat_to_mercator_normalized;
use crate::core::{AdministrativeTier, CultureStatus, Route, Settlement, WorldState};
use crate::gen::rail::dry_land::{edge_key, unit_vec};
use crate::gen::rail::graph::{PlanarRailGraphState, RingCache, RAIL_GRID_SIZE};
use crate::gen::rail::half_edge_metrics::{create_half_edge_ground, precompute_half_edge_metrics};
use crate::gen::rail::lay_rules::LayRules;
use crate::gen::rail::rail_links::KeptLinks;
use crate::gen::rail::plan_args::RailPlanArgs;
use crate::gen::rail::plan_memo::{sync_half_edge_metrics_for_plan, RailNodes, RailPlanMemo, EARTHWORKS_METERS, GROUND_PROFILE_OPTS};
use crate::gen::rail::rules::RAILWAY_ENGINEERING_RULES;
use crate::gen::rail::search_types::{create_rail_search_scratch, RailSearchScratch};
use crate::gen::rail::step_ground::{HalfEdgeMetrics, TunnelOnFill, RAIL_HEIGHT_CUTOFF_METERS};
use crate::gen::rail_economics::RAIL_ECONOMICS;
use crate::gen::road_graph::compute_dry_land_components;
use std::collections::BTreeSet;

/// Track between two consecutive stations (low id, high id), cells from the low id to the high.
#[derive(Clone, Debug)]
pub struct Chain {
    pub lo: u32,
    pub hi: u32,
    pub chain: Vec<u32>,
    /// Its length (computed lazily on first query).
    pub meters: Cell<Option<f64>>,
    /// Its cells' box: least and greatest lon, least and greatest lat (once asked for).
    pub bbox: Cell<Option<[f64; 4]>>,
}

/// The world as the plan reads it. Pieces kept in the memo between plans (`dist_of`, `dist_rows`,
/// `step_meters`, the metrics, the graph, ...) are moved in for the plan and back out at the end.
pub struct PlanWorld<'a> {
    pub state: &'a WorldState,
    /// Planet radius, m.
    pub r: f64,
    pub avoid: Vec<u8>,
    /// Towns a line could neither run straight through nor keep clear of.
    pub bent_through: FxHashSet<u32>,
    pub capital_cells: Rc<FxHashSet<u32>>,
    pub capitals: Vec<&'a Settlement>,
    /// The index in `chain_list` of the chain between two stations, by `pair_key_of`.
    pub chain_by_pair: FxHashMap<(u32, u32), usize>,
    pub chain_list: Vec<Chain>,
    /// How many times every chain was forgotten (`clear_chains`).
    pub chain_clears: u32,
    /// The links of the chains laid, as last read (`links_with`).
    pub links_kept: RefCell<KeptLinks>,
    /// Rail graphs no longer needed, for `new_rail_graph` to clear and reuse.
    pub spare_graphs: RefCell<Vec<PlanarRailGraphState<'a>>>,
    /// The settlement of each id (identity compared with `std::ptr::eq`), for the kept distances.
    pub dist_of: Vec<Option<&'a Settlement>>,
    /// Straight metres between settlements, by id then id (NaN: not yet worked out).
    pub dist_rows: RefCell<Vec<Option<Vec<f64>>>>,
    /// Metres between the two cell centres of each half-edge (NaN: not yet worked out).
    pub step_meters: RefCell<Vec<f64>>,
    pub he_metrics: HalfEdgeMetrics<'a>,
    /// One more than the highest settlement id.
    pub id_span: u32,
    pub joined_of: FxHashMap<u32, Vec<u32>>,
    pub land_comp: Vec<i32>,
    pub lay_rules: LayRules,
    pub nodes: Rc<RailNodes>,
    pub pinned_edges: FxHashSet<u64>,
    pub rail_graph: PlanarRailGraphState<'a>,
    pub rail_scratch: RailSearchScratch,
    pub ring_cache: Rc<RingCache>,
    pub settlement_by_cell: FxHashMap<u32, &'a Settlement>,
    pub settlement_by_id: FxHashMap<u32, &'a Settlement>,
    pub settlement_cells: FxHashSet<u32>,
    pub stationable: Vec<&'a Settlement>,
    /// The settlements with a station, by id.
    pub stations: BTreeSet<u32>,
    pub tunnel_grade: f64,
    /// Union-find over settlement ids.
    pub parent: FxHashMap<u32, u32>,
    pub seed_root: FxHashSet<u32>,
}

/// Two station ids as a map key: `(min, max)`.
#[inline]
pub fn pair_key_of(a: u32, b: u32) -> (u32, u32) {
    if a < b {
        (a, b)
    } else {
        (b, a)
    }
}

/// Two station ids as the string `min:max` (for keys that end in the report).
pub fn pair_key_str(a: u32, b: u32) -> String {
    let (lo, hi) = pair_key_of(a, b);
    format!("{lo}:{hi}")
}

/// A new round of the memo: searches no plan has asked for since the plan before last are let go.
fn start_round(memo: &mut RailPlanMemo<'_>) {
    memo.round += 1;
    memo.services_asked = None;
    let min_round = memo.round.saturating_sub(2);
    memo.legs.retain(|_, list| {
        list.retain(|e| e.round >= min_round);
        !list.is_empty()
    });
}

/// Where track through each cell runs (a settlement's own place in its cell), and its grid bucket.
fn rail_nodes(state: &WorldState, settlement_by_cell: &FxHashMap<u32, &Settlement>) -> RailNodes {
    let mesh = &state.mesh;
    let cell_count = mesh.cell_count as usize;
    let bounds = &state.meta.bounds;
    let [bx0, by0] = lon_lat_to_mercator_normalized(bounds.min_lon, bounds.min_lat);
    let [bx1, by1] = lon_lat_to_mercator_normalized(bounds.max_lon, bounds.max_lat);
    let grid_f = RAIL_GRID_SIZE as f64;
    let (min_nx, min_ny) = (f64::min(bx0, bx1), f64::min(by0, by1));
    let inv_span_nx = grid_f / f64::max(1e-6, (bx1 - bx0).abs());
    let inv_span_ny = grid_f / f64::max(1e-6, (by1 - by0).abs());
    let bucket = |v: f64, min_v: f64, inv_span: f64| -> u16 {
        let b = ((v - min_v) * inv_span).floor();
        if b < 0.0 {
            0
        } else if b >= grid_f {
            (RAIL_GRID_SIZE - 1) as u16
        } else {
            b as u16
        }
    };
    let mut n = RailNodes { nx: vec![0.0; cell_count], ny: vec![0.0; cell_count], lon: vec![0.0; cell_count], lat: vec![0.0; cell_count], cell_bx: vec![0; cell_count], cell_by: vec![0; cell_count] };
    for c in 0..cell_count {
        let (clon, clat) = match settlement_by_cell.get(&(c as u32)) {
            Some(s) => (s.lon, s.lat),
            None => (mesh.cell_lon[c] as f64, mesh.cell_lat[c] as f64),
        };
        let [nx, ny] = lon_lat_to_mercator_normalized(clon, clat);
        n.nx[c] = nx;
        n.ny[c] = ny;
        n.lon[c] = clon;
        n.lat[c] = clat;
        n.cell_bx[c] = bucket(nx, min_nx, inv_span_nx);
        n.cell_by[c] = bucket(ny, min_ny, inv_span_ny);
    }
    n
}

/// Polities whose dominant (living) culture drives tunnels.
fn tunneller_polities(state: &WorldState) -> FxHashSet<u32> {
    let cultures: FxHashSet<u32> = state
        .cultures
        .iter()
        .filter(|c| c.status.unwrap_or(CultureStatus::Living) == CultureStatus::Living && RAIL_ECONOMICS.tunneller_styles.contains(&c.architectural_style.as_str()))
        .map(|c| c.id)
        .collect();
    state.polities.iter().filter(|p| cultures.contains(&p.dominant_culture_id)).map(|p| p.id).collect()
}

/// The half-edge metrics: the memo's, brought up to date with what is barred now, or worked out anew.
fn half_edge_metrics<'a>(args: &mut RailPlanArgs<'a>, tunnellers: &FxHashSet<u32>) -> HalfEdgeMetrics<'a> {
    let (state, tech, river_threshold) = (args.state, args.tech, args.river_threshold);
    let memo = &mut args.memo;
    let total = state.mesh.cell_neighbor_ids.len();
    let kept_ground = memo.ground.get_or_insert_with(|| Rc::new(RefCell::new(create_half_edge_ground(total)))).clone();
    let mut m = match memo.he_metrics.take() {
        Some(mut m) if m.filled.len() == total => {
            sync_half_edge_metrics_for_plan(&mut m, &mut memo.prev_barred, memo.plain_step_costs.as_deref_mut(), &args.barred);
            m
        }
        _ => {
            memo.prev_barred = args.barred.iter().copied().collect();
            precompute_half_edge_metrics(args.ground, state, river_threshold, args.barred.iter().copied(), Some(kept_ground))
        }
    };
    if tech.rail_tunnels && m.on_fill.is_none() {
        m.on_fill = Some(TunnelOnFill::new(total, GROUND_PROFILE_OPTS.tunnel_grade, tunnellers.clone(), tech.rail_maturity, river_threshold));
    }
    m
}

/// What laying a line on the ground holds it to: the planner's own rules and prices.
fn lay_rules(args: &mut RailPlanArgs<'_>, tunneller_polities: FxHashSet<u32>) -> LayRules {
    let r = &RAILWAY_ENGINEERING_RULES;
    LayRules {
        ruling_gradient: r.ruling_gradient,
        steep_grade_onset: r.steep_grade_onset,
        climb_cost_meters_per_meter: r.climb_cost_meters_per_meter,
        curve_grade_compensation_factor: r.curve_grade_compensation_factor,
        height_cutoff_meters: RAIL_HEIGHT_CUTOFF_METERS,
        bridge_cost_factor: r.bridge_cost_factor,
        earthworks_meters: EARTHWORKS_METERS,
        tunnel_grade: args.tech.rail_tunnels.then_some(GROUND_PROFILE_OPTS.tunnel_grade),
        river_threshold: args.river_threshold,
        rail_maturity: args.tech.rail_maturity,
        tunneller_polities,
        gate_steps: RefCell::new(std::mem::take(&mut args.memo.gate_steps)),
    }
}

/// The settlement of each id, kept for the straight distances (none when the ids are too sparse).
fn dist_of<'a>(ordered: &[&'a Settlement], id_span: u32) -> Vec<Option<&'a Settlement>> {
    let mut dist_of: Vec<Option<&'a Settlement>> = Vec::new();
    if (id_span as f64) <= 4.0 * ordered.len() as f64 + 4096.0 {
        for &s in ordered {
            let i = s.id as usize;
            if dist_of.len() <= i {
                dist_of.resize(i + 1, None);
            }
            dist_of[i].get_or_insert(s);
        }
    }
    dist_of
}

/// The memo's graph made ready for a new plan (or a new one), and the rings it shares.
fn rail_graph<'a>(args: &mut RailPlanArgs<'a>, nodes: &Rc<RailNodes>, capital_cells: &Rc<FxHashSet<u32>>) -> (PlanarRailGraphState<'a>, Rc<RingCache>) {
    let memo = &mut args.memo;
    let ring_cache = memo.rings.get_or_insert_with(|| Rc::new(RingCache::default())).clone();
    let graph = match memo.rail_graph.take() {
        Some(mut g) => {
            g.reset_for_plan(capital_cells.clone());
            g
        }
        None => PlanarRailGraphState::new(args.ground, args.state, nodes.clone(), capital_cells.clone(), ring_cache.clone()),
    };
    (graph, ring_cache)
}

impl<'a> PlanWorld<'a> {
    /// The world for one plan. Mutates the memo (round, legs pruning, nodes, ground, rings) and moves
    /// its kept pieces into the world.
    pub fn build(args: &mut RailPlanArgs<'a>) -> PlanWorld<'a> {
        let state: &'a WorldState = args.state;
        let ordered = args.ordered_settlements;
        let cell_count = state.mesh.cell_count as usize;
        let total = state.mesh.cell_neighbor_ids.len();
        start_round(&mut args.memo);
        let mut settlement_by_cell: FxHashMap<u32, &'a Settlement> = FxHashMap::default();
        for &s in ordered {
            settlement_by_cell.entry(s.cell_id).or_insert(s);
        }
        // Only the settlement that owns its cell can be a station.
        let stationable: Vec<&'a Settlement> = ordered.iter().copied().filter(|s| std::ptr::eq(settlement_by_cell[&s.cell_id], *s)).collect();
        let nodes = args.memo.nodes.get_or_insert_with(|| Rc::new(rail_nodes(state, &settlement_by_cell))).clone();
        let capitals: Vec<&'a Settlement> = stationable.iter().copied().filter(|s| s.administrative_tier == AdministrativeTier::Capital).collect();
        let capital_cells: Rc<FxHashSet<u32>> = Rc::new(capitals.iter().map(|s| s.cell_id).collect());
        // A later settlement of the same id wins.
        let settlement_by_id: FxHashMap<u32, &'a Settlement> = ordered.iter().map(|&s| (s.id, s)).collect();
        // Two ids `a`, `b` make the one number `a * idSpan + b`.
        let id_span = ordered.iter().map(|s| s.id + 1).fold(1, u32::max);
        let tunnellers = tunneller_polities(state);
        let he_metrics = half_edge_metrics(args, &tunnellers);
        let lay_rules = lay_rules(args, tunnellers);
        let (rail_graph, ring_cache) = rail_graph(args, &nodes, &capital_cells);
        let memo = &mut args.memo;
        let rail_scratch = memo.rail_scratch.take().unwrap_or_else(|| create_rail_search_scratch(total));
        let land_comp = memo.land_comp.take().unwrap_or_else(|| compute_dry_land_components(state));
        let dist_of = memo.dist_of.take().unwrap_or_else(|| dist_of(ordered, id_span));
        let mut world = PlanWorld {
            state,
            r: state.meta.planet_radius_meters,
            avoid: vec![0; cell_count],
            bent_through: FxHashSet::default(),
            capital_cells,
            capitals,
            chain_by_pair: FxHashMap::default(),
            chain_list: Vec::new(),
            chain_clears: 0,
            links_kept: RefCell::new(KeptLinks::default()),
            spare_graphs: RefCell::new(Vec::new()),
            dist_of,
            dist_rows: RefCell::new(memo.dist_rows.take().unwrap_or_default()),
            step_meters: RefCell::new(memo.step_meters.take().unwrap_or_else(|| vec![f64::NAN; total])),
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
            settlement_cells: settlement_by_cell.keys().copied().collect(),
            settlement_by_cell,
            settlement_by_id,
            stationable,
            stations: BTreeSet::new(),
            tunnel_grade: GROUND_PROFILE_OPTS.tunnel_grade,
            parent: FxHashMap::default(),
            seed_root: FxHashSet::default(),
        };
        world.pin_routes(args.existing_pinned_rail_routes);
        world
    }

    /// Puts the pinned routes on the graph: their track, stations, joins and station axes.
    fn pin_routes(&mut self, routes: &[Route]) {
        for r in routes {
            let path: &[u32] = &r.cell_path;
            self.rail_graph.add_path(path);
            for w in path.windows(2) {
                self.pinned_edges.insert(edge_key(w[0], w[1]));
            }
            self.register_path(path);
            self.stations.insert(r.from_settlement_id as u32);
            self.stations.insert(r.to_settlement_id as u32);
            self.union(r.from_settlement_id as u32, r.to_settlement_id as u32);
            // A pinned route keeps its geometry, so the tangent it has at a station is that station's axis.
            let n = r.coordinates.len();
            if path.len() < 2 || n < 4 {
                continue;
            }
            for (cell, at, next) in [(path[0], 0, 2), (path[path.len() - 1], n - 2, n - 4)] {
                if !self.settlement_cells.contains(&cell) || self.rail_graph.pinned_tangent.contains_key(&cell) {
                    continue;
                }
                let [x0, y0] = lon_lat_to_mercator_normalized(r.coordinates[at] as f64, r.coordinates[at + 1] as f64);
                let [x1, y1] = lon_lat_to_mercator_normalized(r.coordinates[next] as f64, r.coordinates[next + 1] as f64);
                if crate::math::len2(x1 - x0, y1 - y0) > 1e-12 {
                    self.rail_graph.pinned_tangent.insert(cell, unit_vec(x1 - x0, y1 - y0));
                }
            }
        }
        for r in routes {
            for &c in r.cell_path.iter() {
                if self.settlement_cells.contains(&c) {
                    self.rail_graph.settle_axis(c);
                }
            }
        }
    }
}
