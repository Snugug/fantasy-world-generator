//! One plan of the rail network, from the first trunk to the last branch.
//!
//! Every part of the plan is a field of [`Plan`]; what a part does is a method of `Plan` (or of the
//! part when it reads that part alone), written in the part's own file.

use crate::core::{Route, Settlement, TransportTechParams, WorldState};
use crate::gen::rail::lay_layers::LaidGround;
use crate::gen::rail::plan_args::RailPlanArgs;
use crate::gen::rail::plan_branches::PlanBranches;
use crate::gen::rail::plan_built::{FeederTonnes, PlanBuilt};
use crate::gen::rail::plan_calls::PlanCalls;
use crate::gen::rail::plan_corridor::PlanCorridor;
use crate::gen::rail::plan_crowding::PlanCrowding;
use crate::gen::rail::plan_economy::PlanEconomy;
use crate::gen::rail::plan_emit::PlanEmit;
use crate::gen::rail::plan_gaps::PlanGaps;
use crate::gen::rail::plan_hours::PlanHours;
use crate::gen::rail::plan_legs::PlanLegs;
use crate::gen::rail::plan_memo::{PairProfiles, RailPlanMemo};
use crate::gen::rail::plan_relay::PlanRelay;
use crate::gen::rail::plan_route_line::PlanRouteLine;
use crate::gen::rail::plan_straighten::PlanStraighten;
use crate::gen::rail::plan_through_running::PlanThroughRunning;
use crate::gen::rail::plan_trunks::PlanTrunks;
use crate::gen::rail::plan_world::PlanWorld;
use crate::gen::rail::report::RailPlanReport;
use crate::gen::rail::rules::{SpurStep, STATION_START_COS_TIERS};
use crate::gen::rail::replan_state::LateBan;
use crate::gen::terrain_ground::TerrainGround;
use fmg_js::JsSet;
use rustc_hash::FxHashSet;

/// What the plans of one world leave their caller: the report of the last plan made, and the
/// feeder tonnes of the last plan that reached planBuilt (a plan that does not set them leaves the
/// previous value).
#[derive(Default)]
pub struct RailReports {
    pub report: Option<RailPlanReport>,
    pub feeder_tonnes: Option<FeederTonnes>,
    /// The world's economies by the graph they were built on (a pure cache).
    pub economies: crate::gen::rail_economics::RailEconomyCache,
}

/// One plan: its arguments and every part, in the order they are made.
pub struct Plan<'a> {
    pub args: RailPlanArgs<'a>,
    pub report: RailPlanReport,
    pub world: PlanWorld<'a>,
    pub economy: PlanEconomy,
    pub calls: PlanCalls<'a>,
    pub corridor: PlanCorridor<'a>,
    pub legs: PlanLegs,
    pub route_line: PlanRouteLine,
    pub hours: PlanHours,
    pub crowding: PlanCrowding,
    pub through_running: PlanThroughRunning,
    pub straighten: PlanStraighten,
    pub trunks: PlanTrunks<'a>,
    pub branches: PlanBranches<'a>,
    pub gaps: PlanGaps,
    pub relay: PlanRelay,
    pub built: PlanBuilt<'a>,
    pub emit: PlanEmit,
    /// The caller's reports, moved in for the plan (planBuilt sets `feeder_tonnes`), moved back out at the end.
    pub reports: RailReports,
}

/// Plans the engineered rail routes. `barred` to `laid_ground` are the caller's, moved in for the
/// plan and handed back changed; `ground` is the world's terrain-ground cache.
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
    late_banned: &mut FxHashSet<LateBan>,
    run_on_first: &mut JsSet<(u32, u32)>,
    crowding_lines: &mut JsSet<(u32, u32)>,
    memo: &mut RailPlanMemo<'a>,
    reports: &mut RailReports,
    ground: &'a TerrainGround,
    laid_ground: &mut LaidGround,
) -> Vec<Route> {
    use std::mem::take;
    let mut args = RailPlanArgs {
        state,
        ordered_settlements,
        river_threshold,
        start_route_id,
        existing_pinned_rail_routes,
        water_port_ids,
        base_routes,
        tech,
        barred: take(barred),
        spur_steps: take(spur_steps),
        spur_exempt: take(spur_exempt),
        pair_profiles: take(pair_profiles),
        no_home_seats: take(no_home_seats),
        seats_first: take(seats_first),
        late_banned: take(late_banned),
        run_on_first: take(run_on_first),
        crowding_lines: take(crowding_lines),
        memo: take(memo),
        ground,
        laid_ground: take(laid_ground),
    };
    let emitted = if ordered_settlements.len() < 2 {
        reports.report = Some(RailPlanReport::new());
        Vec::new()
    } else {
        let mut plan = Plan::new(args, take(reports));
        let emitted = plan.run();
        (args, *reports) = plan.finish();
        emitted
    };
    *barred = args.barred;
    *spur_steps = args.spur_steps;
    *spur_exempt = args.spur_exempt;
    *pair_profiles = args.pair_profiles;
    *no_home_seats = args.no_home_seats;
    *seats_first = args.seats_first;
    *late_banned = args.late_banned;
    *run_on_first = args.run_on_first;
    *crowding_lines = args.crowding_lines;
    *memo = args.memo;
    *laid_ground = args.laid_ground;
    emitted
}

impl<'a> Plan<'a> {
    /// A plan of the world `args` describes, every part still empty.
    fn new(mut args: RailPlanArgs<'a>, reports: RailReports) -> Self {
        let world = PlanWorld::build(&mut args);
        Plan {
            args,
            report: RailPlanReport::new(),
            world,
            economy: PlanEconomy::default(),
            calls: PlanCalls::default(),
            corridor: PlanCorridor::default(),
            legs: PlanLegs::default(),
            route_line: PlanRouteLine::default(),
            hours: PlanHours::default(),
            crowding: PlanCrowding::default(),
            through_running: PlanThroughRunning::default(),
            straighten: PlanStraighten::default(),
            trunks: PlanTrunks::default(),
            branches: PlanBranches::default(),
            gaps: PlanGaps::default(),
            relay: PlanRelay::default(),
            built: PlanBuilt::default(),
            emit: PlanEmit::default(),
            reports,
        }
    }

    /// The parts in order; the routes emitted.
    fn run(&mut self) -> Vec<Route> {
        self.plan_economy();
        self.plan_calls();
        self.plan_corridor();
        self.plan_legs();
        // New track may carry on from a station's track at up to the open-country limit, at a cost.
        self.world.rail_graph.start_cos = STATION_START_COS_TIERS[1];
        self.plan_hours();
        self.plan_through_running();
        self.plan_straighten();
        self.plan_trunks();
        self.plan_branches();
        self.plan_seats();
        self.plan_gaps();
        self.plan_relay();
        self.plan_tidy();
        // No track built: nothing to emit.
        if !self.plan_built() {
            return Vec::new();
        }
        self.plan_emit()
    }

    /// Ends the plan: the memo's pieces moved into the parts go back to the memo, the report to the
    /// caller's reports; the arguments and reports are handed back.
    fn finish(mut self) -> (RailPlanArgs<'a>, RailReports) {
        use std::mem::take;
        let memo = &mut self.args.memo;
        let world = self.world;
        memo.dist_of = Some(world.dist_of);
        memo.dist_rows = Some(world.dist_rows.into_inner());
        memo.step_meters = Some(world.step_meters.into_inner());
        memo.land_comp = Some(world.land_comp);
        memo.rail_scratch = Some(world.rail_scratch);
        memo.gate_steps = world.lay_rules.gate_steps.into_inner();
        memo.he_metrics = Some(world.he_metrics);
        memo.rail_graph = Some(world.rail_graph);
        if let Some(bg) = self.built.built_graph.take() {
            memo.built_scratch.get_or_insert_with(Default::default).built_graph = Some(bg);
        }
        memo.plain_step_costs = Some(take(&mut self.corridor.plain_step_costs));
        memo.bridge_spans = take(&mut self.corridor.bridge_spans);
        memo.legs_scratch = Some(take(&mut self.legs.scratch));
        self.reports.report = Some(self.report);
        (self.args, self.reports)
    }
}
