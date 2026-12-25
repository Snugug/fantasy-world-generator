//! One plan of the rail network, from the first trunk to the last branch.
//!
//! Every part of the plan is a field of [`Plan`]; what a part does is a method of `Plan` (or of the
//! part when it reads that part alone), written in the part's own file.

use crate::core::Route;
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
use crate::gen::rail::plan_relay::PlanRelay;
use crate::gen::rail::plan_resume::ResumeAt;
use crate::gen::rail::plan_route_line::PlanRouteLine;
use crate::gen::rail::plan_straighten::PlanStraighten;
use crate::gen::rail::plan_through_running::PlanThroughRunning;
use crate::gen::rail::plan_trunks::PlanTrunks;
use crate::gen::rail::plan_world::PlanWorld;
use crate::gen::rail::report::RailPlanReport;
use crate::gen::rail::rules::STATION_START_COS_TIERS;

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

/// Plans the engineered rail routes of the world `args` describes. What the plans carry between
/// them (`barred` to `laid_ground`) is moved in for the plan and handed back changed with the routes;
/// `reports` are the caller's.
pub fn plan_engineered_rail_routes<'a>(args: RailPlanArgs<'a>, reports: &mut RailReports) -> (Vec<Route>, RailPlanArgs<'a>) {
    if args.ordered_settlements.len() < 2 {
        reports.report = Some(RailPlanReport::new());
        return (Vec::new(), args);
    }
    let mut plan = Plan::new(args, std::mem::take(reports));
    let emitted = plan.run();
    let (args, back) = plan.finish();
    *reports = back;
    (emitted, args)
}

impl<'a> Plan<'a> {
    /// A plan of the world `args` describes, every part still empty.
    fn new(mut args: RailPlanArgs<'a>, reports: RailReports) -> Self {
        let world = PlanWorld::build(&mut args);
        let route_line = PlanRouteLine {
            scratch: args.memo.route_line_scratch.take().unwrap_or_default(),
            ..PlanRouteLine::default()
        };
        Plan {
            args,
            report: RailPlanReport::new(),
            world,
            economy: PlanEconomy::default(),
            calls: PlanCalls::default(),
            corridor: PlanCorridor::default(),
            legs: PlanLegs::default(),
            route_line,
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
        let from = self.resume();
        self.lay_lines_from(from);
        self.keep_asked();
        // No track built: nothing to emit.
        if !self.plan_built() {
            return Vec::new();
        }
        self.plan_emit()
    }

    /// The parts that lay lines, from `from` on. A mark is left before each part a plan can be
    /// picked up at (the place a plan is picked up at has its mark already).
    fn lay_lines_from(&mut self, from: ResumeAt<'a>) {
        let rank = from.rank();
        if rank == 0 {
            self.plan_trunks();
            self.plan_branches();
        }
        if rank <= 1 {
            self.join_major_places_late(from);
        }
        for at in [ResumeAt::Seats, ResumeAt::Gaps, ResumeAt::Relay, ResumeAt::Tidy] {
            if rank > at.rank() {
                continue;
            }
            if rank < at.rank() {
                self.mark(|| at.clone());
            }
            match at {
                ResumeAt::Seats => self.plan_seats(),
                ResumeAt::Gaps => self.plan_gaps(),
                ResumeAt::Relay => self.plan_relay(),
                ResumeAt::Tidy => self.plan_tidy(),
                ResumeAt::Start | ResumeAt::SecondPass { .. } => {}
            }
        }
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
        memo.straighten = Some(take(&mut self.straighten));
        memo.hours_scratch = Some(take(&mut self.hours));
        memo.through_scratch = Some(take(&mut self.through_running.scratch));
        memo.route_line_scratch = Some(take(&mut self.route_line.scratch));
        self.reports.report = Some(self.report);
        (self.args, self.reports)
    }
}
