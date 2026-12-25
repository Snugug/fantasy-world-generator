//! What the re-plans share: what is barred so far, the lands and borders, how many rounds each
//! remedy has had, and the readings of the drawn track kept between plans.

use super::drawn_steps::twin_half_edge;
use super::generate_args::GenerateRailArgs;
use super::lay_layers::LaidGround;
use super::plan::{plan_engineered_rail_routes, RailReports};
use super::plan_args::RailPlanArgs;
use super::plan_bans::BanSets;
use super::plan_memo::{PairProfiles, RailPlanMemo};
use super::report::BarredLine;
use super::rules::{SpurStep, DENSITY_KM, DENSITY_LIMIT, RAILWAY_ENGINEERING_RULES, RAIL_PLAN_RULES};
use crate::core::{AdministrativeTier, Route, RouteMedium, Settlement, WorldState};
use crate::gen::bulk_exporters::bulk_exporter_ids;
use crate::gen::rail::drawn_crowding::{drawn_bad_ends_with_by_id, drawn_capitals_apart_with_caps, drawn_crowded_remaining};
use crate::gen::rail::drawn_far_round::{drawn_far_round_remaining, drawn_stop_short_remaining};
use crate::gen::rail_drawn_journeys::{
    create_drawn_readings, drawn_crowded, drawn_far_round_pairs, drawn_stop_short_ends, DrawnReadings, FarRoundLimits,
};
use crate::gen::rail::drawn_readings::DrawnFaults;
use crate::gen::road_graph::compute_dry_land_components;
use rustc_hash::{FxHashMap, FxHashSet};
use std::collections::BTreeSet;

/// A way a seat's second-pass line (or a moved branch) is barred from being laid again.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum LateBan {
    /// From seat or line end `.0` to station `.1`.
    To(u32, u32),
    /// A call at seat `.0` on the stretch between stations `.1 < .2`.
    Call(u32, u32, u32),
    /// A line through seat `.0` beside the stretch between stations `.1 < .2`.
    Beside(u32, u32, u32),
}

/// The re-plans' shared state.
pub struct ReplanState<'a> {
    pub land_of: Vec<i32>,
    pub exporters: FxHashSet<u32>,
    /// Bordering polities by landmass, `(p, q, land)` with p < q.
    pub borders: BTreeSet<(u32, u32, i32)>,
    pub barred: FxHashSet<u32>,
    pub pair_profiles: PairProfiles,
    pub exempt: FxHashSet<u32>,
    /// Settlement id -> the first steps of its dropped spurs.
    pub steps_of: FxHashMap<u32, Vec<u32>>,
    pub no_home_seats: FxHashSet<u32>,
    pub seats_first: FxHashSet<u32>,
    pub late_banned: FxHashSet<LateBan>,
    /// `(end, station)`: ends run on to a station they stopped short of, in a second try.
    pub run_on_first: BTreeSet<(u32, u32)>,
    /// Ends `(a, b)` (a < b) of main or bulk lines not laid again.
    pub crowding_lines: FxHashSet<(u32, u32)>,
    /// What the last plan left the next to carry on from.
    pub resume: super::plan_resume::PlanResume<'a>,
    /// The spurs the last plan dropped.
    pub spur_steps: Vec<SpurStep>,
    pub memo: RailPlanMemo<'a>,
    /// The world's lay caches: kept across every plan.
    pub laid_ground: LaidGround,
    /// Routes and settlements stay as they are while the network is planned: what the drawn readings work out of them is kept.
    pub drawn: DrawnReadings,
    /// `stepsTooSteepAsDrawn`'s reading of each route, kept (see `SteepKept`).
    pub steep_kept: super::drawn_steps::SteepKept,
    /// Every line barred between plans, with its check and faults: put on the last plan's report.
    pub barred_log: Vec<BarredLine>,
    pub by_id: FxHashMap<u32, &'a Settlement>,
    pub capital_of: FxHashMap<u32, &'a Settlement>,
    pub ports: FxHashSet<u32>,
    pub far_limits: FarRoundLimits,
    pub seat_home_rounds: FxHashMap<u32, u32>,
    pub seat_rounds: u32,
    pub run_on_rounds: u32,
    pub moved_rounds: u32,
    pub crowd_rounds: u32,
    pub idle_rounds: u32,
    pub main_detour_rounds: u32,
}

/// The re-planning: the generator's arguments, the shared state, the last plan's routes and the reports.
pub struct Replan<'a> {
    pub args: GenerateRailArgs<'a>,
    pub state: ReplanState<'a>,
    /// The last plan's routes.
    pub out: Vec<Route>,
    /// The world's plan reports (moved in by the caller, moved back out).
    pub reports: RailReports,
}

/// Bordering polities by landmass, `(p, q, land)` with p < q.
fn bordering_by_land(state: &WorldState, land_of: &[i32]) -> BTreeSet<(u32, u32, i32)> {
    let mesh = &state.mesh;
    let polity = &state.cells.polity_id;
    let mut borders = BTreeSet::new();
    for u in 0..mesh.cell_count as usize {
        let pu = polity[u];
        if pu == 0 || land_of[u] < 0 {
            continue;
        }
        for k in mesh.cell_neighbor_offsets[u]..mesh.cell_neighbor_offsets[u + 1] {
            let v = mesh.cell_neighbor_ids[k as usize] as usize;
            if polity[v] > pu && land_of[v] == land_of[u] {
                borders.insert((pu as u32, polity[v] as u32, land_of[u]));
            }
        }
    }
    borders
}

/// The re-plans' state at the start.
///
/// The planner reads a step's grade between cell centres; the line is drawn on the ground the map
/// shows, where a step's fall can bunch into a few km (owner, 2026-11-20: grades are what the map
/// shows, ruling grade 3%). So each plan is drawn and measured on that ground, and a step where the
/// drawn line climbs too fast is barred and the network planned again, until none does. Likewise a
/// spur dropped for leaving its line at more than a right angle: its first step is barred so the
/// next plan may join that town where a train can run on, or leave it off.
pub fn replan_state<'a>(args: &GenerateRailArgs<'a>) -> ReplanState<'a> {
    let state = args.state;
    let land_of = compute_dry_land_components(state);
    let exporters = bulk_exporter_ids(state, &land_of);
    let borders = bordering_by_land(state, &land_of);
    let mut memo = RailPlanMemo::default();
    memo.services_on_ask = Some(true);
    let by_id: FxHashMap<u32, &'a Settlement> = args.ordered_settlements.iter().map(|&x| (x.id, x)).collect();
    let capital_of: FxHashMap<u32, &'a Settlement> = state
        .settlements
        .iter()
        .filter(|s| s.administrative_tier == AdministrativeTier::Capital)
        .map(|s| (s.polity_id, s))
        .collect();
    let ports: FxHashSet<u32> = args
        .base_routes
        .iter()
        .filter(|r| r.medium == RouteMedium::Sea || r.medium == RouteMedium::River)
        .flat_map(|r| [r.from_settlement_id as u32, r.to_settlement_id as u32])
        .collect();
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
        barred: FxHashSet::default(),
        pair_profiles: PairProfiles::default(),
        exempt: FxHashSet::default(),
        steps_of: FxHashMap::default(),
        no_home_seats: FxHashSet::default(),
        seats_first: FxHashSet::default(),
        late_banned: FxHashSet::default(),
        run_on_first: BTreeSet::new(),
        crowding_lines: FxHashSet::default(),
        resume: Default::default(),
        spur_steps: Vec::new(),
        memo,
        laid_ground: LaidGround::default(),
        drawn: create_drawn_readings(),
        barred_log: Vec::new(),
        by_id,
        capital_of,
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

impl ReplanState<'_> {
    /// Pairs of places the drawn track `all` makes far round.
    pub fn far_round(&mut self, state: &WorldState, all: &[&Route]) -> DrawnFaults {
        drawn_far_round_pairs(state, all, &self.ports, &self.far_limits, Some(&mut self.drawn))
    }

    /// Line ends of `all` that stop short of a station, read within `cone_deg`.
    pub fn stop_short(&mut self, state: &WorldState, all: &[&Route], cone_deg: f64) -> DrawnFaults {
        drawn_stop_short_ends(state, all, RAIL_PLAN_RULES.far_km, RAIL_PLAN_RULES.far_detour, cone_deg, Some(&mut self.drawn))
    }

    /// Stations `all` crowds, `skip`ping the routes not held to the limit.
    pub fn crowded(&mut self, state: &WorldState, all: &[&Route], skip: impl Fn(&Route) -> bool) -> DrawnFaults {
        drawn_crowded(state, all, DENSITY_KM, DENSITY_LIMIT, skip, Some(&mut self.drawn))
    }

    /// Subset of `only` that are still far-round faults in `all`.
    pub fn far_round_remaining(&mut self, state: &WorldState, all: &[&Route], only: &DrawnFaults) -> DrawnFaults {
        drawn_far_round_remaining(state, all, &self.ports, &self.far_limits, Some(&mut self.drawn), only)
    }

    /// Subset of `only` that are still stop-short ends in `all`.
    pub fn stop_short_remaining(&mut self, state: &WorldState, all: &[&Route], cone_deg: f64, only: &DrawnFaults) -> DrawnFaults {
        drawn_stop_short_remaining(state, all, RAIL_PLAN_RULES.far_km, RAIL_PLAN_RULES.far_detour, cone_deg, Some(&mut self.drawn), only)
    }

    /// Subset of `only` that are still crowded in `all`.
    pub fn crowded_remaining(&mut self, state: &WorldState, all: &[&Route], skip: impl Fn(&Route) -> bool, only: &DrawnFaults) -> DrawnFaults {
        drawn_crowded_remaining(state, all, DENSITY_KM, DENSITY_LIMIT, skip, Some(&mut self.drawn), only)
    }

    /// Line ends of `all` where none may end (`bulk`: the bulk lines' end stations).
    pub fn bad_ends(&self, _state: &WorldState, all: &[&Route], bulk: &FxHashSet<u32>) -> DrawnFaults {
        drawn_bad_ends_with_by_id(&self.by_id, all, &self.ports, &self.exporters, bulk)
    }

    /// Bordering capitals `all` leaves apart.
    pub fn capitals_apart(&self, _state: &WorldState, all: &[&Route]) -> DrawnFaults {
        drawn_capitals_apart_with_caps(&self.capital_of, all, &self.borders, &self.land_of)
    }
}

impl<'a> Replan<'a> {
    /// One plan with what is barred so far. Where nothing a plan reads has changed since the last
    /// plan, that plan stands: its routes, dropped spurs and reports are what this one would make.
    pub fn plan(&mut self) -> Vec<Route> {
        let st = &self.state;
        if st.resume.same_again(&st.barred, &st.exempt, &BanSets::of_state(st)) {
            return std::mem::take(&mut self.out);
        }
        self.state.spur_steps = Vec::new();
        let args = self.plan_args();
        let (emitted, args) = plan_engineered_rail_routes(args, &mut self.reports);
        self.take_back(args);
        emitted
    }

    /// The plan's arguments: the world's, and what the plans carry between them (moved in).
    fn plan_args(&mut self) -> RailPlanArgs<'a> {
        use std::mem::take;
        let (a, st) = (&self.args, &mut self.state);
        RailPlanArgs {
            state: a.state,
            ordered_settlements: a.ordered_settlements,
            river_threshold: a.river_threshold,
            start_route_id: a.start_route_id,
            existing_pinned_rail_routes: a.existing_pinned_rail_routes,
            water_port_ids: a.water_port_ids,
            base_routes: a.base_routes,
            tech: a.tech,
            barred: take(&mut st.barred),
            spur_steps: take(&mut st.spur_steps),
            spur_exempt: take(&mut st.exempt),
            pair_profiles: take(&mut st.pair_profiles),
            no_home_seats: take(&mut st.no_home_seats),
            seats_first: take(&mut st.seats_first),
            late_banned: take(&mut st.late_banned),
            run_on_first: take(&mut st.run_on_first),
            crowding_lines: take(&mut st.crowding_lines),
            asked: Default::default(),
            resume: take(&mut st.resume),
            memo: take(&mut st.memo),
            ground: a.ground,
            laid_ground: take(&mut st.laid_ground),
        }
    }

    /// What the plan carried between plans, moved back changed.
    fn take_back(&mut self, args: RailPlanArgs<'a>) {
        let st = &mut self.state;
        st.barred = args.barred;
        st.spur_steps = args.spur_steps;
        st.exempt = args.spur_exempt;
        st.pair_profiles = args.pair_profiles;
        st.no_home_seats = args.no_home_seats;
        st.seats_first = args.seats_first;
        st.late_banned = args.late_banned;
        st.run_on_first = args.run_on_first;
        st.crowding_lines = args.crowding_lines;
        st.resume = args.resume;
        st.memo = args.memo;
        st.laid_ground = args.laid_ground;
    }

    /// The settlements at either end of a rail route (pinned or in `routes`).
    pub fn served(&self, routes: &[Route]) -> FxHashSet<i32> {
        self.args.existing_pinned_rail_routes.iter().chain(routes.iter()).flat_map(|r| [r.from_settlement_id, r.to_settlement_id]).collect()
    }

    /// Bars (or frees) a half-edge and its twin.
    pub fn bar(&mut self, he: u32, on: bool) {
        let twin = twin_half_edge(self.args.state, he);
        for x in std::iter::once(he).chain((twin >= 0).then_some(twin as u32)) {
            if on {
                self.state.barred.insert(x);
            } else {
                self.state.barred.remove(&x);
            }
        }
    }

    /// Whether a line runs within two cells of settlement `id`.
    pub fn passed_beside(&self, id: u32, routes: &[Route]) -> bool {
        let mesh = &self.args.state.mesh;
        let c = self.state.by_id[&id].cell_id;
        let mut near: FxHashSet<u32> = FxHashSet::default();
        near.insert(c);
        let mut order: Vec<u32> = vec![c];
        for _ring in [0, 1] {
            for i in 0..order.len() {
                let u = order[i] as usize;
                for k in mesh.cell_neighbor_offsets[u]..mesh.cell_neighbor_offsets[u + 1] {
                    let v = mesh.cell_neighbor_ids[k as usize];
                    if near.insert(v) {
                        order.push(v);
                    }
                }
            }
        }
        self.args.existing_pinned_rail_routes.iter().chain(routes.iter()).any(|r| r.cell_path.iter().any(|x| near.contains(x)))
    }
}
