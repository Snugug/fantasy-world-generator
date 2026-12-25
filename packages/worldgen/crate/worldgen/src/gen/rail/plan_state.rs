//! What a plan has decided so far, as a copy another plan can carry on from.
//!
//! A plan's fields are of three kinds. Some are worked out from the world and the barred steps
//! before the first line is laid, and never change after (the settlements by cell, the lands, the
//! bulk exporters, the barred steps' signature): any plan of the same world with the same steps
//! barred has them alike. Some are caches and scratch that hold nothing a decision reads but what
//! can be worked out again from the first kind and the third (the half-edge metrics, the distance
//! rows, the leg searches' stamps, the kept rail links): they stay as they are, the kept links
//! being let go as they are numbered by the chains. The third kind is what the lines laid so far
//! made, and [`PlanState`] is exactly that: the report, the network (graph, chains, stations and
//! the pieces they form), the lines and their crossings, the candidates and their queue, the
//! hours the lines taken save, and the flags and small sets the later parts read.

use crate::core::Settlement;
use crate::gen::rail::graph::PlanarRailGraphState;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_corridor::{PlannedLine, StopsShort};
use crate::gen::rail::plan_hours::LegHours;
use crate::gen::rail::plan_route_line::{CrossingTangent, LinePath};
use crate::gen::rail::plan_trunks::PlanTrunks;
use crate::gen::rail::plan_world::Chain;
use crate::gen::rail::report::RailPlanReport;
use rustc_hash::{FxHashMap, FxHashSet};
use std::collections::{BTreeMap, BTreeSet};

/// The network as the lines laid so far made it.
#[derive(Clone)]
struct NetworkState<'a> {
    rail_graph: PlanarRailGraphState<'a>,
    chain_by_pair: FxHashMap<(u32, u32), usize>,
    chain_list: Vec<Chain>,
    chain_clears: u32,
    joined_of: FxHashMap<u32, Vec<u32>>,
    stations: BTreeSet<u32>,
    parent: FxHashMap<u32, u32>,
    seed_root: FxHashSet<u32>,
}

/// The lines laid so far and what was read of them.
#[derive(Clone)]
struct LinesState<'a> {
    line_paths: Vec<LinePath>,
    crossing_tangent: FxHashMap<u32, Vec<CrossingTangent>>,
    next_uid: u32,
    planned: Vec<PlannedLine>,
    km_on_land: BTreeMap<i32, f64>,
    /// Every line taken into the hours, in order.
    taken: Vec<LegHours>,
    neighbours_why: String,
    stops_short: Option<StopsShort<'a>>,
    far_apart: Option<(u32, u32)>,
    running_on: bool,
    reachable_ahead: FxHashMap<(u32, u32), bool>,
    rings_are_no_journey: bool,
    station_cells_all: FxHashSet<u32>,
}

/// The flags and small sets of the parts that lay lines.
#[derive(Clone)]
struct PartsState<'a> {
    head_on_left: u32,
    leg_stats: String,
    junctions_allowed: bool,
    villages_passed_as_last_resort: bool,
    villages_to_pass: BTreeSet<u32>,
    trunks: PlanTrunks<'a>,
    major_places: Vec<&'a Settlement>,
    home_lines: FxHashSet<u32>,
    reattached: FxHashSet<u32>,
}

/// Everything the lines laid so far made of a plan (see the module's notes).
#[derive(Clone)]
pub struct PlanState<'a> {
    report: RailPlanReport,
    network: NetworkState<'a>,
    lines: LinesState<'a>,
    parts: PartsState<'a>,
}

impl<'a> Plan<'a> {
    /// A copy of what the lines laid so far made of this plan.
    pub(crate) fn state_now(&self) -> PlanState<'a> {
        PlanState { report: self.report.clone(), network: self.network_now(), lines: self.lines_now(), parts: self.parts_now() }
    }

    fn network_now(&self) -> NetworkState<'a> {
        let w = &self.world;
        NetworkState {
            rail_graph: w.rail_graph.clone(),
            chain_by_pair: w.chain_by_pair.clone(),
            chain_list: w.chain_list.clone(),
            chain_clears: w.chain_clears,
            joined_of: w.joined_of.clone(),
            stations: w.stations.clone(),
            parent: w.parent.clone(),
            seed_root: w.seed_root.clone(),
        }
    }

    fn lines_now(&self) -> LinesState<'a> {
        LinesState {
            line_paths: self.route_line.line_paths.clone(),
            crossing_tangent: self.route_line.crossing_tangent.clone(),
            next_uid: self.route_line.next_uid,
            planned: self.corridor.planned.clone(),
            km_on_land: self.corridor.km_on_land.clone(),
            taken: self.hours.lines.clone(),
            neighbours_why: self.corridor.neighbours_why.clone(),
            stops_short: self.corridor.stops_short,
            far_apart: self.corridor.far_apart,
            running_on: self.corridor.running_on,
            reachable_ahead: self.crowding.reachable_ahead.clone(),
            rings_are_no_journey: self.crowding.rings_are_no_journey,
            station_cells_all: self.through_running.station_cells_all.clone(),
        }
    }

    fn parts_now(&self) -> PartsState<'a> {
        PartsState {
            head_on_left: self.legs.head_on_left,
            leg_stats: self.legs.leg_stats.clone(),
            junctions_allowed: self.legs.junctions_allowed,
            villages_passed_as_last_resort: self.legs.villages_passed_as_last_resort,
            villages_to_pass: self.legs.villages_to_pass.clone(),
            trunks: self.trunks.clone(),
            major_places: self.branches.major_places.clone(),
            home_lines: self.gaps.home_lines.clone(),
            reattached: self.relay.reattached.clone(),
        }
    }

    /// Makes this plan, on which no line has been laid, what `state` was copied from. The hours
    /// are not copied: the lines taken are taken again in order, which is what they are made of.
    pub(crate) fn put_state(&mut self, state: PlanState<'a>) {
        self.report = state.report;
        self.put_network(state.network);
        let taken = self.put_lines(state.lines);
        let p = state.parts;
        self.legs.head_on_left = p.head_on_left;
        self.legs.leg_stats = p.leg_stats;
        self.legs.junctions_allowed = p.junctions_allowed;
        self.legs.villages_passed_as_last_resort = p.villages_passed_as_last_resort;
        self.legs.villages_to_pass = p.villages_to_pass;
        self.trunks = p.trunks;
        self.branches.major_places = p.major_places;
        self.gaps.home_lines = p.home_lines;
        self.relay.reattached = p.reattached;
        for line in &taken {
            self.take_line(&line.stops, &line.hours);
        }
    }

    fn put_network(&mut self, n: NetworkState<'a>) {
        let w = &mut self.world;
        w.rail_graph = n.rail_graph;
        w.chain_by_pair = n.chain_by_pair;
        w.chain_list = n.chain_list;
        w.chain_clears = n.chain_clears;
        w.joined_of = n.joined_of;
        w.stations = n.stations;
        w.parent = n.parent;
        w.seed_root = n.seed_root;
        // Numbered by the chains, which are other chains now.
        *w.links_kept.borrow_mut() = Default::default();
    }

    /// Puts the lines' state back; the lines to take into the hours again.
    fn put_lines(&mut self, l: LinesState<'a>) -> Vec<LegHours> {
        self.route_line.line_paths = l.line_paths;
        self.route_line.crossing_tangent = l.crossing_tangent;
        self.route_line.next_uid = l.next_uid;
        self.corridor.planned = l.planned;
        self.corridor.km_on_land = l.km_on_land;
        self.corridor.neighbours_why = l.neighbours_why;
        self.corridor.stops_short = l.stops_short;
        self.corridor.far_apart = l.far_apart;
        self.corridor.running_on = l.running_on;
        self.crowding.reachable_ahead = l.reachable_ahead;
        self.crowding.rings_are_no_journey = l.rings_are_no_journey;
        self.through_running.station_cells_all = l.station_cells_all;
        l.taken
    }
}
