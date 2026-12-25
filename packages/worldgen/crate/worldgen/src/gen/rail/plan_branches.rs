//! The branches: lines laid from the trunks' queue while each land wants rail, then places joined
//! to the network they are nearest, capitals and seats first.

use crate::core::{AdministrativeTier, Settlement};
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_calls::{larger_first, nearer_first};
use crate::gen::rail::plan_resume::ResumeAt;
use crate::gen::rail::plan_route_line::RouteLineOpts;
use crate::gen::rail::plan_trunks::Candidate;
use crate::gen::rail::plan_world::pair_key_of;
use crate::gen::rail::replan_state::LateBan;
use crate::gen::rail::report::{RailLineKind, SkippedLine};
use crate::gen::rail::rules::RAIL_PLAN_RULES;
use rustc_hash::FxHashSet;

const RULES: &crate::gen::rail::rules::RailPlanRules = &RAIL_PLAN_RULES;

/// The branch stage's result: the major places (provincial seats and ports at least `majorPopulation`).
#[derive(Default)]
pub struct PlanBranches<'a> {
    pub major_places: Vec<&'a Settlement>,
}

impl<'a> Plan<'a> {
    /// Lays the queued lines, then joins capitals and major places still without rail (the major
    /// places' second pass is `join_major_places_late`).
    pub fn plan_branches(&mut self) {
        self.branches = PlanBranches::default();
        self.lay_from_queue();
        self.join_capitals_lacking_rail();
        self.join_major_places();
    }

    /// Lines by hours saved per kilometre, lazily re-scored, until each landmass has its rail.
    fn lay_from_queue(&mut self) {
        let mut waiting: Vec<u32> = Vec::new();
        let mut guard = 0;
        while guard < 100_000 && self.trunks.pq.size() > 0 {
            guard += 1;
            let ci = self.trunks.pq.pop().unwrap().0 as usize;
            let land = self.trunks.candidates[ci].land;
            if self.trunks.candidates[ci].dead || self.corridor.km_on_land.get(&land).copied().unwrap_or(0.0) >= self.trunks.target_km[&land] {
                continue;
            }
            if !self.joins_network(&self.trunks.candidates[ci]) {
                waiting.push(ci as u32);
                continue;
            }
            if !self.candidate_fresh(ci) {
                continue;
            }
            // Fresh and routed against the network as it stands: the rules are checked again and it is laid.
            let path = self.trunks.candidates[ci].path.clone().unwrap();
            if !self.rules_hold(&path, true, true).is_empty() {
                let c = &mut self.trunks.candidates[ci];
                c.path = None;
                c.gen = -1;
                let s = c.score;
                self.trunks.pq.push(ci as u32, -s);
                continue;
            }
            if self.lone_bulk_too_long(&path) {
                self.trunks.candidates[ci].dead = true;
                continue;
            }
            let (a, b) = (self.trunks.candidates[ci].a, self.trunks.candidates[ci].b);
            let bulk = self.calls.bulk_ids.contains(&a.id) || self.calls.bulk_ids.contains(&b.id);
            self.lay_line(path, if bulk { RailLineKind::Bulk } else { RailLineKind::Main }, None);
            self.trunks.candidates[ci].dead = true;
            // Lines held back for not touching the network may touch it now.
            for w in waiting.drain(..) {
                let s = self.trunks.candidates[w as usize].score;
                self.trunks.pq.push(w, -s);
            }
        }
    }

    /// Whether candidate `ci` is routed and scored against the network as it stands; where not,
    /// it is routed (or dropped) and queued again at its new score.
    fn candidate_fresh(&mut self, ci: usize) -> bool {
        // A candidate's path is moved out, validated, and only put back if still valid.
        if let Some(p) = self.trunks.candidates[ci].path.take() {
            if self.still_free(&p) {
                self.trunks.candidates[ci].path = Some(p);
            }
        }
        if self.trunks.candidates[ci].gen == self.trunks.gen && self.trunks.candidates[ci].path.is_some() {
            return true;
        }
        if self.trunks.candidates[ci].path.is_none() {
            self.trunks.candidates[ci].path = self.route_candidate(ci);
            if self.trunks.candidates[ci].path.is_none() {
                self.trunks.candidates[ci].dead = true;
                return false;
            }
        }
        let s = self.estimates(&[ci])[0];
        let gen = self.trunks.gen;
        let c = &mut self.trunks.candidates[ci];
        c.score = s;
        c.gen = gen;
        if s > 0.0 {
            self.trunks.pq.push(ci as u32, -s);
        }
        false
    }

    /// A lone bulk line (touching no capital's piece) must stay a single line within maxLoneBulkKm.
    fn lone_bulk_too_long(&mut self, path: &[u32]) -> bool {
        let mut touches_station = false;
        for &c in path {
            let Some(&s) = self.world.settlement_by_cell.get(&c) else { continue };
            let r = self.world.find(s.id);
            if self.world.capitals.iter().any(|cap| {
                self.world.stations.contains(&cap.id) && crate::gen::rail::plan_seats::find_ro(&self.world.parent, cap.id) == r
            }) {
                return false;
            }
            if self.world.stations.contains(&s.id) {
                touches_station = true;
            }
        }
        touches_station || self.world.path_meters(path) > RULES.max_lone_bulk_km * 1000.0
    }

    /// Capitals that still lack rail, largest first: their best candidate, else a line to the
    /// nearest stations on their landmass.
    fn join_capitals_lacking_rail(&mut self) {
        let mut caps: Vec<&'a Settlement> = self.world.capitals.clone();
        caps.sort_unstable_by(larger_first);
        for cap in caps {
            let land = self.world.land_comp[cap.cell_id as usize];
            if !self.has_paved(cap.polity_id, land) || self.world.stations.contains(&cap.id) {
                continue;
            }
            let want = |_p: &Plan<'a>, c: &Candidate<'a>| std::ptr::eq(c.a, cap) || std::ptr::eq(c.b, cap);
            if self.lay_best_where(&want, RailLineKind::Main, None) {
                continue;
            }
            let pool = self.on_land_stations(land);
            let r = self.line_to(cap, &pool, 2000.0, true);
            let why = match r.path {
                Some(path) if self.rules_hold(&path, true, true).is_empty() => {
                    self.lay_line(path, RailLineKind::Main, None);
                    continue;
                }
                Some(_) => self.corridor.neighbours_why.clone(),
                None => r.why,
            };
            self.report.skipped.push(SkippedLine { target_id: cap.id, why: format!("capital {}: {}", cap.name, why), score: 0.0 });
        }
    }

    /// The other major places that still lack rail, largest first, the same way.
    fn join_major_places(&mut self) {
        let wp = self.args.water_port_ids;
        let mut major_places: Vec<&'a Settlement> = self
            .world
            .stationable
            .iter()
            .copied()
            .filter(|&s| {
                s.administrative_tier != AdministrativeTier::Capital
                    && s.population >= RULES.major_population
                    && (s.administrative_tier == AdministrativeTier::Provincial || wp.contains(&s.id))
            })
            .filter(|&s| self.legs.lands.contains(&self.world.land_comp[s.cell_id as usize]))
            .collect();
        major_places.sort_unstable_by(larger_first);
        self.branches.major_places = major_places;
        self.crowding.rings_are_no_journey = false;
        for m in self.branches.major_places.clone() {
            self.join_major_place(m, false);
        }
    }

    /// The major places' second pass, as late lines, and the seats passed over after them; from
    /// place `next` of `list` where the plan is picked up there. A plan can be picked up before
    /// each place.
    pub(crate) fn join_major_places_late(&mut self, from: ResumeAt<'a>) {
        let (list, first) = match from {
            ResumeAt::SecondPass { list, next } => (list, next),
            _ => {
                self.crowding.rings_are_no_journey = true;
                let mut list: Vec<&'a Settlement> = self.branches.major_places.clone();
                list.extend(self.seats_passed_over());
                self.mark(|| ResumeAt::SecondPass { list: list.clone(), next: 0 });
                (list, 0)
            }
        };
        for next in first..list.len() {
            if next > first {
                self.mark(|| ResumeAt::SecondPass { list: list.clone(), next });
            }
            self.join_major_place(list[next], true);
        }
        self.crowding.rings_are_no_journey = false;
    }

    /// Whether a branch from `m` to `x` was barred: a seat's late line barred from it (second
    /// pass), or a crowding line (first pass).
    fn branch_banned(&self, m: &Settlement, x: &Settlement, rings_ok: bool) -> bool {
        if rings_ok {
            self.args.late_ban(LateBan::To(m.id, x.id))
        } else {
            self.args.crowding_line(pair_key_of(m.id, x.id))
        }
    }

    /// Joins major place `m` by its best candidate, else by a line to the nearest station that takes one within the rules.
    fn join_major_place(&mut self, m: &'a Settlement, rings_ok: bool) {
        let land = self.world.land_comp[m.cell_id as usize];
        if !self.has_paved(m.polity_id, land) || self.world.stations.contains(&m.id) || (rings_ok && self.args.no_home_seat(m.id)) {
            return;
        }
        let want = |p: &Plan<'a>, c: &Candidate<'a>| -> bool {
            (std::ptr::eq(c.a, m) || std::ptr::eq(c.b, m))
                && p.joins_network(c)
                && !p.branch_banned(m, if std::ptr::eq(c.a, m) { c.b } else { c.a }, rings_ok)
        };
        let kind = if rings_ok { RailLineKind::Late } else { RailLineKind::Main };
        let seat = if rings_ok { Some(m.id) } else { None };
        if self.lay_best_where(&want, kind, seat) {
            return;
        }
        for st in self.major_tries(m, land, rings_ok) {
            if self.join_major_to(m, st, kind, seat, rings_ok) {
                break;
            }
        }
    }

    /// The stations a line from `m` is tried to: in the second pass the small line ends of its
    /// polity first, then the nearest; none barred.
    fn major_tries(&self, m: &'a Settlement, land: i32, rings_ok: bool) -> Vec<&'a Settlement> {
        let small_end = |x: &Settlement| {
            rings_ok
                && x.polity_id == m.polity_id
                && x.population < 5_000.0
                && self.world.joined_stations(x.id).len() == 1
                && self.world.dist(m, x) <= RULES.max_line_km * 1000.0
        };
        let (mut small_ends, mut nearest): (Vec<_>, Vec<_>) =
            self.on_land_stations(land).into_iter().map(|x| (self.world.dist(m, x), x)).partition(|&(_, x)| small_end(x));
        small_ends.sort_unstable_by(nearer_first);
        let tries = RULES.join_tries as usize;
        if nearest.len() > tries {
            nearest.select_nth_unstable_by(tries, nearer_first);
            nearest.truncate(tries);
        }
        nearest.sort_unstable_by(nearer_first);
        small_ends.into_iter().chain(nearest).map(|(_, x)| x).filter(|&x| !self.branch_banned(m, x, rings_ok)).collect()
    }

    /// Lays a line from `m` to `st` (run on or calling where it must) if it keeps the rules; else reported skipped.
    fn join_major_to(&mut self, m: &'a Settlement, st: &'a Settlement, kind: RailLineKind, seat: Option<u32>, rings_ok: bool) -> bool {
        let r = self.route_line_banded(&[m, st], &RouteLineOpts::default());
        let why = match r.path {
            None => r.why,
            Some(path) => {
                let (path, why) = self.run_on_or_call(m, st, path);
                if why.is_empty() && (rings_ok || !self.ends_crowding(&path)) {
                    self.lay_line(path, kind, seat);
                    return true;
                }
                why
            }
        };
        self.report.skipped.push(SkippedLine { target_id: m.id, why: format!("major place {} to {}: {}", m.name, st.name, why), score: 0.0 });
        false
    }

    /// `path` held to the rules; a line that would stop short runs on to that station instead,
    /// and one that passes a station too far round by rail calls at it, where it fits best (up to
    /// three times). The line and why it still breaks a rule (empty if none).
    fn run_on_or_call(&mut self, m: &'a Settlement, st: &'a Settlement, mut path: Vec<u32>) -> (Vec<u32>, String) {
        let mut why = self.rules_hold(&path, true, true);
        let mut stops: Vec<&'a Settlement> = vec![m, st];
        let mut more = 0;
        while !why.is_empty() && (self.corridor.stops_short.is_some() || self.corridor.far_apart.is_some()) && more < 3 {
            more += 1;
            if !self.add_fixing_stop(&mut stops, &path) {
                break;
            }
            // An end already joined by track to the stop beside it is reached over that track.
            let linked = self.rail_links(&[]);
            let joined = |a: &Settlement, b: &Settlement| -> bool { linked.of(a.id).any(|(o, _)| o == b.id) };
            while stops.len() > 2 && joined(stops[stops.len() - 1], stops[stops.len() - 2]) {
                stops.pop();
            }
            while stops.len() > 2 && joined(stops[0], stops[1]) {
                stops.remove(0);
            }
            let p2 = self.route_line_banded(&stops, &RouteLineOpts::default()).path;
            let Some(p2) = p2 else { break };
            path = p2;
            self.corridor.running_on = true;
            why = self.rules_hold(&path, true, true);
            self.corridor.running_on = false;
        }
        (path, why)
    }

    /// Adds the stop the last rule check asks for: the station an end stops short of, or the one
    /// of a far-round pair `path` misses. Returns false where there is none to add.
    fn add_fixing_stop(&self, stops: &mut Vec<&'a Settlement>, path: &[u32]) -> bool {
        if let Some(ss) = &self.corridor.stops_short {
            let (at, to) = (ss.at, ss.to);
            if stops.iter().any(|x| x.id == to.id) {
                return false;
            }
            if stops[0].id == at {
                stops.insert(0, to);
            } else if stops[stops.len() - 1].id == at {
                stops.push(to);
            } else {
                return false;
            }
            return true;
        }
        let (p, q) = self.corridor.far_apart.unwrap();
        let on_line: FxHashSet<u32> = path.iter().filter_map(|c| self.world.settlement_by_cell.get(c).map(|s| s.id)).collect();
        let add = match (on_line.contains(&p), on_line.contains(&q)) {
            (true, false) => q,
            (false, true) => p,
            _ => return false,
        };
        if p == q || stops.iter().any(|x| x.id == add) {
            return false;
        }
        let t: &'a Settlement = self.world.settlement_by_id[&add];
        // Where it lengthens the stops' way least.
        let mut best_at: usize = 0;
        let mut best_len = f64::INFINITY;
        for k in 0..=stops.len() {
            let mut try_stops: Vec<&'a Settlement> = stops[..k].to_vec();
            try_stops.push(t);
            try_stops.extend_from_slice(&stops[k..]);
            let len = try_stops.windows(2).fold(0.0, |len, w| len + self.world.dist(w[0], w[1]));
            if len < best_len {
                best_len = len;
                best_at = k;
            }
        }
        stops.insert(best_at, t);
        true
    }
}
