//! Port of packages/generator/src/rail/plan.ts.
//!
//! One plan of the rail network, from the first trunk to the last branch.
//!
//! The TS planner is one closure per part (`planWorld(args, reportPart)`, ...); here every part is a
//! field of [`Plan`] and every closure a method of `Plan` (or of the part struct when it reads that
//! part alone), written in the part's mirror file.

use crate::core::{Route, Settlement, TransportTechParams, WorldState};
use crate::gen::rail::lay_layers::LaidGround;
use crate::gen::rail::plan_args::RailPlanArgs;
use crate::gen::rail::plan_branches::PlanBranches;
use crate::gen::rail::plan_built::{FeederTonnes, PlanBuilt};
use crate::gen::rail::plan_calls::PlanCalls;
use crate::gen::rail::plan_corridor::PlanCorridor;
use crate::gen::rail::plan_crowding::PlanCrowding;
use crate::gen::rail::plan_defects::PlanDefects;
use crate::gen::rail::plan_economy::PlanEconomy;
use crate::gen::rail::plan_emit::PlanEmit;
use crate::gen::rail::plan_gaps::PlanGaps;
use crate::gen::rail::plan_hours::PlanHours;
use crate::gen::rail::plan_leg_search::PlanLegSearch;
use crate::gen::rail::plan_legs::PlanLegs;
use crate::gen::rail::plan_memo::{PairProfiles, RailPlanMemo};
use crate::gen::rail::plan_paths::PlanPaths;
use crate::gen::rail::plan_relay::PlanRelay;
use crate::gen::rail::plan_route_line::PlanRouteLine;
use crate::gen::rail::plan_seats::PlanSeats;
use crate::gen::rail::plan_square_ends::PlanSquareEnds;
use crate::gen::rail::plan_straighten::PlanStraighten;
use crate::gen::rail::plan_through_running::PlanThroughRunning;
use crate::gen::rail::plan_tidy::PlanTidy;
use crate::gen::rail::plan_trunks::PlanTrunks;
use crate::gen::rail::plan_world::{plan_report, PlanReport, PlanWorld};
use crate::gen::rail::report::RailPlanReport;
use crate::gen::rail::rules::SpurStep;
use crate::gen::terrain_ground::TerrainGround;
use fmg_js::JsSet;

/// The TS WeakMaps `railPlanReports` / `railFeederTonnes` for one world, owned by the caller (the
/// replan code): the report of the last plan made, and the feeder tonnes of the last plan that
/// reached planBuilt (a plan that does not set them leaves the previous value).
#[derive(Default)]
pub struct RailReports {
    pub report: Option<RailPlanReport>,
    pub feeder_tonnes: Option<FeederTonnes>,
    /// The world's economies by the graph they were built on (not a TS WeakMap: a pure cache).
    pub economies: crate::gen::rail_economics::RailEconomyCache,
}

/// One plan: its arguments and every part, in the TS order.
pub struct Plan<'a> {
    pub args: RailPlanArgs<'a>,
    pub report: PlanReport,
    pub world: PlanWorld<'a>,
    pub paths: PlanPaths,
    pub defects: PlanDefects,
    pub economy: PlanEconomy,
    pub calls: PlanCalls<'a>,
    pub corridor: PlanCorridor<'a>,
    pub legs: PlanLegs,
    pub leg_search: PlanLegSearch,
    pub route_line: PlanRouteLine,
    pub hours: PlanHours,
    pub crowding: PlanCrowding,
    pub through_running: PlanThroughRunning<'a>,
    pub straighten: PlanStraighten<'a>,
    pub square_ends: PlanSquareEnds<'a>,
    pub trunks: PlanTrunks<'a>,
    pub branches: PlanBranches<'a>,
    pub seats: PlanSeats<'a>,
    pub gaps: PlanGaps<'a>,
    pub relay: PlanRelay<'a>,
    pub tidy: PlanTidy<'a>,
    pub built: PlanBuilt<'a>,
    pub emit: PlanEmit<'a>,
    /// The caller's reports, moved in for the plan (planBuilt sets `feeder_tonnes`), moved back out at the end.
    pub reports: RailReports,
}

/// `planEngineeredRailRoutes(...)`. `spur_steps`, `pair_profiles`, `memo` and `reports` are the
/// caller's, mutated as the TS mutates them; `ground` is the world's terrain-ground cache.
#[allow(clippy::too_many_arguments)]
pub fn plan_engineered_rail_routes<'a>(
    state: &'a WorldState,
    ordered_settlements: &'a [&'a Settlement],
    river_threshold: f64,
    start_route_id: u32,
    existing_pinned_rail_routes: &'a [Route],
    water_port_ids: &'a JsSet<u32>,
    base_routes: &'a [Route],
    tech: &'a TransportTechParams,
    barred: &mut JsSet<u32>,
    spur_steps: &mut Vec<SpurStep>,
    spur_exempt: &mut JsSet<u32>,
    pair_profiles: &mut PairProfiles,
    no_home_seats: &mut JsSet<u32>,
    seats_first: &mut JsSet<u32>,
    late_banned: &mut JsSet<String>,
    run_on_first: &mut JsSet<(u32, u32)>,
    crowding_lines: &mut JsSet<(u32, u32)>,
    memo: &mut RailPlanMemo<'a>,
    reports: &mut RailReports,
    ground: &'a TerrainGround,
    laid_ground: &mut LaidGround,
) -> Vec<Route> {
    let mut args = RailPlanArgs {
        state,
        ordered_settlements,
        river_threshold,
        start_route_id,
        existing_pinned_rail_routes,
        water_port_ids,
        base_routes,
        tech,
        barred: std::mem::take(barred),
        spur_steps: std::mem::take(spur_steps),
        spur_exempt: std::mem::take(spur_exempt),
        pair_profiles: std::mem::take(pair_profiles),
        no_home_seats: std::mem::take(no_home_seats),
        seats_first: std::mem::take(seats_first),
        late_banned: std::mem::take(late_banned),
        run_on_first: std::mem::take(run_on_first),
        crowding_lines: std::mem::take(crowding_lines),
        memo: std::mem::take(memo),
        ground,
        laid_ground: std::mem::take(laid_ground),
    };
    let mut report_part = plan_report(&args);
    if ordered_settlements.len() < 2 {
        // railPlanReports.set(state, report) happened in planReport.
        reports.report = Some(report_part.report);
        *spur_steps = args.spur_steps;
        *pair_profiles = args.pair_profiles;
        *memo = args.memo;
        *barred = args.barred;
        *spur_exempt = args.spur_exempt;
        *no_home_seats = args.no_home_seats;
        *seats_first = args.seats_first;
        *late_banned = args.late_banned;
        *run_on_first = args.run_on_first;
        *crowding_lines = args.crowding_lines;
        *laid_ground = args.laid_ground;
        return Vec::new();
    }
    let world = PlanWorld::build(&mut args, &mut report_part);
    let mut plan = Plan {
        args,
        report: report_part,
        world,
        paths: PlanPaths::default(),
        defects: PlanDefects::default(),
        economy: PlanEconomy::default(),
        calls: PlanCalls::default(),
        corridor: PlanCorridor::default(),
        legs: PlanLegs::default(),
        leg_search: PlanLegSearch::default(),
        route_line: PlanRouteLine::default(),
        hours: PlanHours::default(),
        crowding: PlanCrowding::default(),
        through_running: PlanThroughRunning::default(),
        straighten: PlanStraighten::default(),
        square_ends: PlanSquareEnds::default(),
        trunks: PlanTrunks::default(),
        branches: PlanBranches::default(),
        seats: PlanSeats::default(),
        gaps: PlanGaps::default(),
        relay: PlanRelay::default(),
        tidy: PlanTidy::default(),
        built: PlanBuilt::default(),
        emit: PlanEmit::default(),
        reports: std::mem::take(reports),
    };
    let emitted = plan.run();
    *barred = std::mem::take(&mut plan.args.barred);
    *spur_exempt = std::mem::take(&mut plan.args.spur_exempt);
    *no_home_seats = std::mem::take(&mut plan.args.no_home_seats);
    *seats_first = std::mem::take(&mut plan.args.seats_first);
    *late_banned = std::mem::take(&mut plan.args.late_banned);
    *run_on_first = std::mem::take(&mut plan.args.run_on_first);
    *crowding_lines = std::mem::take(&mut plan.args.crowding_lines);
    *laid_ground = std::mem::take(&mut plan.args.laid_ground);
    let (m, s, p, r) = plan.finish();
    *memo = m;
    *spur_steps = s;
    *pair_profiles = p;
    *reports = r;
    emitted
}

impl<'a> Plan<'a> {
    /// The parts in the TS order, from planPaths on; the routes emitted.
    fn run(&mut self) -> Vec<Route> {
        self.plan_paths();
        self.plan_defects();
        self.plan_economy();
        self.plan_calls();
        self.plan_corridor();
        self.plan_legs();
        self.plan_leg_search();
        self.plan_route_line();
        self.plan_hours();
        self.plan_crowding();
        self.plan_through_running();
        self.plan_straighten();
        self.plan_square_ends();
        self.plan_trunks();
        self.plan_branches();
        self.plan_seats();
        self.plan_gaps();
        self.plan_relay();
        self.plan_tidy();
        // `const { builtGraph } = planBuilt(...); if (builtGraph.edges.size === 0) return [];`
        if !self.plan_built() {
            return Vec::new();
        }
        self.plan_emit()
    }

    /// Ends the plan: the report goes to the caller's reports (railPlanReports), the memo's pieces
    /// moved into the parts go back to the memo, and the caller's mutable arguments are handed back.
    fn finish(mut self) -> (RailPlanMemo<'a>, Vec<SpurStep>, PairProfiles, RailReports) {
        let mut memo = std::mem::take(&mut self.args.memo);
        memo.dist_of = Some(std::mem::take(&mut self.world.dist_of));
        memo.dist_rows = Some(self.world.dist_rows.take());
        memo.land_comp = Some(std::mem::take(&mut self.world.land_comp));
        memo.rail_scratch = Some(std::mem::take(&mut self.world.rail_scratch));
        memo.gate_steps = self.world.lay_rules.gate_steps.take();
        memo.he_metrics = Some(self.world.he_metrics);
        memo.rail_graph = Some(self.world.rail_graph);
        if let Some(bg) = self.built.built_graph.take() {
            memo.built_scratch.get_or_insert_with(Default::default).built_graph = Some(bg);
        }
        memo.plain_step_costs = Some(std::mem::take(&mut self.corridor.plain_step_costs));
        memo.bridge_spans = std::mem::take(&mut self.corridor.bridge_spans);
        // (planPaths and planLegs always ran: `run` returns only after planBuilt.)
        memo.step_meters = Some(self.paths.step_meters.take());
        memo.turn_base = Some(std::mem::take(&mut self.legs.turn_base));
        memo.turn_of = Some(std::mem::take(&mut self.legs.turn_of));
        memo.legs_scratch = Some(super::plan_memo::PlanLegsScratch {
            leg_scratch_g: std::mem::take(&mut self.legs.leg_scratch_g),
            leg_scratch_prev: std::mem::take(&mut self.legs.leg_scratch_prev),
            leg_scratch_stamp: std::mem::take(&mut self.legs.leg_scratch_stamp),
            he_dir_x: std::mem::take(&mut self.legs.he_dir_x),
            he_dir_y: std::mem::take(&mut self.legs.he_dir_y),
            dry_flag: std::mem::take(&mut self.legs.dry_flag),
            heur_of: std::mem::take(&mut self.legs.heur_of),
            heur_stamp: std::mem::take(&mut self.legs.heur_stamp),
            leg_touch_stamp: std::mem::take(&mut self.legs.leg_touch_stamp),
            goal_stamp: std::mem::take(&mut self.legs.goal_stamp),
            goal_extra: std::mem::take(&mut self.legs.goal_extra),
            junction_stamp: std::mem::take(&mut self.legs.junction_stamp),
            end_zone_stamp: std::mem::take(&mut self.legs.end_zone_stamp),
            leg_heap: std::mem::take(&mut self.legs.leg_heap),
            leg_distinct_stamp: std::mem::take(&mut self.legs.leg_distinct_stamp),
        });
        let mut reports = std::mem::take(&mut self.reports);
        reports.report = Some(std::mem::replace(&mut self.report.report, RailPlanReport::new()));
        let spur_steps = std::mem::take(&mut self.args.spur_steps);
        let pair_profiles = std::mem::take(&mut self.args.pair_profiles);
        (memo, spur_steps, pair_profiles, reports)
    }
}
