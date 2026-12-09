//! Port of packages/generator/src/rail/replan-state.ts.
//!
//! What the re-plans share: what is barred so far, the lands and borders, and how many rounds each
//! remedy has had. The TS part is one closure; here it is [`ReplanState`] (its state) and methods
//! of [`Replan`] (its closures `plan`, `served`, `bar`, `passedBeside`).

use super::drawn_steps::twin_half_edge;
use super::lay_layers::LaidGround;
use super::generate_args::GenerateRailArgs;
use super::plan::{plan_engineered_rail_routes, RailReports};
use super::plan_memo::{create_rail_plan_memo, PairProfiles, RailPlanMemo};
use super::replan_checks::ReplanChecks;
use super::replan_loop::ReplanLoop;
use super::replan_main_lines::ReplanMainLines;
use super::report::BarredLine;
use super::rules::{SpurStep, RAILWAY_ENGINEERING_RULES, RAIL_PLAN_RULES};
use crate::core::{Route, RouteMedium, Settlement};
use crate::gen::bulk_exporters::bulk_exporter_ids;
use crate::gen::rail_drawn_journeys::{create_drawn_readings, DrawnReadings, FarRoundLimits};
use crate::gen::road_graph::compute_dry_land_components;
use fmg_js::collections::{js_map, js_set};
use fmg_js::{JsMap, JsSet};
use rustc_hash::{FxHashMap, FxHashSet};

/// The state `replanState` creates and its closures keep.
pub struct ReplanState<'a> {
    pub land_of: Vec<i32>,
    pub exporters: JsSet<u32>,
    /// Bordering polities by landmass, `p:q:land` with p < q.
    pub borders: JsSet<String>,
    pub barred: JsSet<u32>,
    pub pair_profiles: PairProfiles,
    pub exempt: JsSet<u32>,
    /// Settlement id -> the first steps of its dropped spurs (keys iterated in insertion order).
    pub steps_of: JsMap<u32, Vec<u32>>,
    pub no_home_seats: JsSet<u32>,
    pub seats_first: JsSet<u32>,
    /// The exact TS strings (`seat>x`, `seat>a+b`, `seat>a+b+beside`, `end>to`).
    pub late_banned: JsSet<String>,
    /// `end>station` as `(end, station)`.
    pub run_on_first: JsSet<(u32, u32)>,
    /// `a:b` (a < b) as `(a, b)`.
    pub crowding_lines: JsSet<(u32, u32)>,
    /// `spurSteps.now`.
    pub spur_steps: Vec<SpurStep>,
    pub memo: RailPlanMemo<'a>,
    /// The world's lay caches (TS `chordCache` / `DRY_CACHE` WeakMaps): kept across every plan.
    pub laid_ground: LaidGround,
    /// Routes and settlements stay as they are while the network is planned: what the drawn readings work out of them is kept.
    pub drawn: DrawnReadings,
    /// `stepsTooSteepAsDrawn`'s reading of each route, kept (see `SteepKept`).
    pub steep_kept: super::drawn_steps::SteepKept,
    /// Every line barred between plans, with its check and faults: put on the last plan's report.
    pub barred_log: Vec<BarredLine>,
    pub by_id: FxHashMap<u32, &'a Settlement>,
    pub ports: JsSet<u32>,
    pub far_limits: FarRoundLimits,
    pub seat_home_rounds: FxHashMap<u32, u32>,
    pub seat_rounds: u32,
    pub run_on_rounds: u32,
    pub moved_rounds: u32,
    pub crowd_rounds: u32,
    pub idle_rounds: u32,
    pub main_detour_rounds: u32,
}

/// The re-planning: `generateEngineeredRailRoutes`'s parts (replanState, replanChecks,
/// replanMainLines, replanLoop) as one context.
pub struct Replan<'a> {
    pub args: GenerateRailArgs<'a>,
    pub state: ReplanState<'a>,
    pub checks: ReplanChecks,
    pub main_lines: ReplanMainLines,
    pub loop_: ReplanLoop,
    /// The world's `railPlanReports` / `railFeederTonnes` (moved in by the caller, moved back out).
    pub reports: RailReports,
}

/// `replanState(args)`.
pub fn replan_state<'a>(args: &GenerateRailArgs<'a>) -> ReplanState<'a> {
    let state = args.state;
    let land_of = compute_dry_land_components(state);
    let exporters = bulk_exporter_ids(state, &land_of);
    // Bordering polities by landmass, `p:q:land` with p < q.
    let mut borders: JsSet<String> = js_set();
    {
        let mesh = &state.mesh;
        let cells = &state.cells;
        for u in 0..mesh.cell_count as usize {
            let pu = cells.polity_id[u];
            if pu == 0 || land_of[u] < 0 {
                continue;
            }
            for k in mesh.cell_neighbor_offsets[u]..mesh.cell_neighbor_offsets[u + 1] {
                let v = mesh.cell_neighbor_ids[k as usize] as usize;
                let pv = cells.polity_id[v];
                if pv > pu && land_of[v] == land_of[u] {
                    borders.insert(format!("{}:{}:{}", pu, pv, land_of[u]));
                }
            }
        }
    }
    // The planner reads a step's grade between cell centres; the line is drawn on the ground the map
    // shows, where a step's fall can bunch into a few km (owner, 2026-11-20: grades are what the map
    // shows, ruling grade 3%). So each plan is drawn and measured on that ground, and a step where the
    // drawn line climbs too fast is barred and the network planned again, until none does. Each round
    // bars at least one more step, so it ends.
    // Likewise a spur dropped for leaving its line at more than a right angle: its first step is
    // barred so the next plan may join that town where a train can run on, or leave it off. A seat
    // (capital or provincial) whose spur was dropped, that no plan then joins another way and that a
    // line passes within two cells of keeps its spur: a line laid beside a seat calls there or keeps
    // clear of it, and the plan laid that line with the seat served.
    let mut memo = create_rail_plan_memo();
    memo.services_on_ask = Some(true);
    let mut by_id: FxHashMap<u32, &'a Settlement> = FxHashMap::default();
    for &x in args.ordered_settlements {
        by_id.insert(x.id, x);
    }
    let mut ports: JsSet<u32> = js_set();
    for r in args.base_routes {
        if r.medium == RouteMedium::Sea || r.medium == RouteMedium::River {
            ports.insert(r.from_settlement_id as u32);
            ports.insert(r.to_settlement_id as u32);
        }
    }
    let far_limits = FarRoundLimits {
        neighbour_km: RAIL_PLAN_RULES.neighbour_km,
        neighbour_detour: RAIL_PLAN_RULES.neighbour_detour,
        far_km: RAIL_PLAN_RULES.far_km,
        far_detour: RAIL_PLAN_RULES.far_detour,
        through_deg: RAILWAY_ENGINEERING_RULES.max_rendered_vertex_deflection_deg,
        major_population: RAIL_PLAN_RULES.major_population,
    };
    ReplanState {
        land_of,
        exporters,
        borders,
        barred: js_set(),
        pair_profiles: PairProfiles::default(),
        exempt: js_set(),
        steps_of: js_map(),
        no_home_seats: js_set(),
        seats_first: js_set(),
        late_banned: js_set(),
        run_on_first: js_set(),
        crowding_lines: js_set(),
        spur_steps: Vec::new(),
        memo,
        laid_ground: LaidGround::default(),
        drawn: create_drawn_readings(),
        barred_log: Vec::new(),
        by_id,
        ports,
        far_limits,
        seat_home_rounds: FxHashMap::default(),
        seat_rounds: 0,
        run_on_rounds: 0,
        moved_rounds: 0,
        crowd_rounds: 0,
        idle_rounds: 0,
        main_detour_rounds: 0,
        steep_kept: Default::default(),
    }
}

impl<'a> Replan<'a> {
    /// `plan()`: one plan with what is barred so far.
    pub fn plan(&mut self) -> Vec<Route> {
        let a = &self.args;
        let st = &mut self.state;
        st.spur_steps = Vec::new();
        plan_engineered_rail_routes(
            a.state,
            a.ordered_settlements,
            a.river_threshold,
            a.start_route_id,
            a.existing_pinned_rail_routes,
            a.water_port_ids,
            a.base_routes,
            a.tech,
            &mut st.barred,
            &mut st.spur_steps,
            &mut st.exempt,
            &mut st.pair_profiles,
            &mut st.no_home_seats,
            &mut st.seats_first,
            &mut st.late_banned,
            &mut st.run_on_first,
            &mut st.crowding_lines,
            &mut st.memo,
            &mut self.reports,
            a.ground,
            &mut st.laid_ground,
        )
    }

    /// `served(routes)`: the settlements at either end of a rail route (pinned or in `routes`).
    pub fn served(&self, routes: &[Route]) -> FxHashSet<i32> {
        let mut ids = FxHashSet::default();
        for r in self.args.existing_pinned_rail_routes.iter().chain(routes.iter()) {
            ids.insert(r.from_settlement_id);
            ids.insert(r.to_settlement_id);
        }
        ids
    }

    /// `bar(he, on)`: bars (or frees) a half-edge and its twin.
    pub fn bar(&mut self, he: u32, on: bool) {
        let twin = twin_half_edge(self.args.state, he);
        let mut xs = vec![he];
        if twin >= 0 {
            xs.push(twin as u32);
        }
        for x in xs {
            if on {
                self.state.barred.insert(x);
            } else {
                self.state.barred.shift_remove(&x);
            }
        }
    }

    /// `passedBeside(id, routes)`: whether a line runs within two cells of settlement `id`.
    pub fn passed_beside(&self, id: u32, routes: &[Route]) -> bool {
        let mesh = &self.args.state.mesh;
        let c = self.state.by_id[&id].cell_id;
        let mut near: FxHashSet<u32> = FxHashSet::default();
        near.insert(c);
        let mut order: Vec<u32> = vec![c];
        for _ring in [0, 1] {
            let snapshot = order.clone();
            for u in snapshot {
                for k in mesh.cell_neighbor_offsets[u as usize]..mesh.cell_neighbor_offsets[u as usize + 1] {
                    let v = mesh.cell_neighbor_ids[k as usize];
                    if near.insert(v) {
                        order.push(v);
                    }
                }
            }
        }
        self.args
            .existing_pinned_rail_routes
            .iter()
            .chain(routes.iter())
            .any(|r| r.cell_path.iter().any(|x| near.contains(x)))
    }
}
