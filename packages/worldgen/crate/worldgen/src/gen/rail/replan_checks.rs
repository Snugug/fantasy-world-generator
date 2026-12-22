//! The checks a plan is read with once drawn: home lines far round, a line crowding a station,
//! branches moved badly, seats passed over; and the stretch helpers the re-plans share.

use super::drawn_readings::{DrawnFault, DrawnFaults};
use super::plan_world::pair_key_of;
use super::replan_state::{Replan, ReplanState};
use super::report::{RailLineKind, RailPlanReport};
use super::rules::RAIL_PLAN_RULES;
use crate::core::{AdministrativeTier, Route, Settlement, WorldState};
use rustc_hash::{FxHashMap, FxHashSet};

/// A seat whose home (or late) line, as drawn, adds a journey far round by rail.
#[derive(Clone, Debug)]
pub struct HomeBad {
    pub seat: u32,
    pub late: bool,
    pub call: bool,
    pub join: bool,
    pub stations: Vec<u32>,
    pub faults: Vec<DrawnFault>,
}

/// The `(min, max)` ids of a route's ends.
#[inline]
pub fn route_pair(r: &Route) -> (u32, u32) {
    pair_key_of(r.from_settlement_id as u32, r.to_settlement_id as u32)
}

/// A line that crowds a station: its ends `(a, b)` (a < b) and its stretches.
pub type CrowdingLine = ((u32, u32), FxHashSet<(u32, u32)>);

/// The stretches between consecutive stations of `ids`.
pub fn stretches(ids: &[u32]) -> impl Iterator<Item = (u32, u32)> + '_ {
    ids.windows(2).map(|w| pair_key_of(w[0], w[1]))
}

/// The distinct stretches between consecutive stations, in order.
pub fn station_pairs(ids: &[u32]) -> Vec<(u32, u32)> {
    let mut out: Vec<(u32, u32)> = Vec::new();
    for p in stretches(ids) {
        if !out.contains(&p) {
            out.push(p);
        }
    }
    out
}

/// How many of the report's lines run over each stretch.
pub fn lines_on<'l>(lines: impl IntoIterator<Item = &'l [u32]>) -> FxHashMap<(u32, u32), u32> {
    let mut m: FxHashMap<(u32, u32), u32> = FxHashMap::default();
    for ids in lines {
        for key in station_pairs(ids) {
            *m.entry(key).or_insert(0) += 1;
        }
    }
    m
}

/// The stretches of the report's home and late lines: a seat's track, not held to the crowding limit.
pub fn seat_track(rep: &RailPlanReport) -> FxHashSet<(u32, u32)> {
    let home = |l: &&super::report::ReportLine| l.kind == RailLineKind::Home || l.kind == RailLineKind::Late;
    rep.lines.iter().filter(home).flat_map(|l| stretches(&l.station_ids)).collect()
}

/// The bulk lines' end stations.
pub fn bulk_line(rep: &RailPlanReport) -> FxHashSet<u32> {
    rep.bulk_station_ids.iter().copied().collect()
}

/// The routes of `all` that do not run over any of the stretches `own`.
pub fn without<'r>(all: &[&'r Route], own: impl Fn(&(u32, u32)) -> bool) -> Vec<&'r Route> {
    all.iter().copied().filter(|r| !own(&route_pair(r))).collect()
}

/// Each settlement at a route's end, with how many routes end there.
fn track_counts<'r>(routes: impl Iterator<Item = &'r Route>) -> FxHashMap<i32, u32> {
    let mut tracks: FxHashMap<i32, u32> = FxHashMap::default();
    for r in routes {
        for id in [r.from_settlement_id, r.to_settlement_id] {
            *tracks.entry(id).or_insert(0) += 1;
        }
    }
    tracks
}

/// The places under 5,000 that end exactly one route.
fn small_line_ends<'a>(tracks: &FxHashMap<i32, u32>, by_id: &FxHashMap<u32, &'a Settlement>) -> Vec<&'a Settlement> {
    tracks.iter().filter(|&(_, &n)| n == 1).map(|(&id, _)| by_id[&(id as u32)]).filter(|s| s.population < 5_000.0).collect()
}

/// Provincial seats without rail in `pinned` and `routes` while a place of their polity under
/// 5,000 on their landmass ends a line.
pub fn seats_passed_over(pinned: &[Route], routes: &[&Route], st: &ReplanState<'_>, ordered: &[&Settlement]) -> Vec<u32> {
    let tracks = track_counts(pinned.iter().chain(routes.iter().copied()));
    let ends = small_line_ends(&tracks, &st.by_id);
    ordered
        .iter()
        .filter(|x| x.administrative_tier == AdministrativeTier::Provincial && !tracks.contains_key(&(x.id as i32)))
        .filter(|x| ends.iter().any(|t| t.polity_id == x.polity_id && st.land_of[t.cell_id as usize] == st.land_of[x.cell_id as usize]))
        .map(|x| x.id)
        .collect()
}

/// `PassedSeat(small, seat)` for each seat without rail in `routes` and each place of its polity
/// under 5,000 on its landmass that ends a line.
pub fn passed_seat_pairs(routes: &[&Route], st: &ReplanState<'_>, ordered: &[&Settlement]) -> DrawnFaults {
    let tracks = track_counts(routes.iter().copied());
    let ends = small_line_ends(&tracks, &st.by_id);
    let mut out = DrawnFaults::new();
    for x in ordered {
        let seat = x.administrative_tier == AdministrativeTier::Capital || x.administrative_tier == AdministrativeTier::Provincial;
        if !seat || tracks.contains_key(&(x.id as i32)) {
            continue;
        }
        for t in &ends {
            if t.polity_id == x.polity_id && st.land_of[t.cell_id as usize] == st.land_of[x.cell_id as usize] {
                out.insert(DrawnFault::PassedSeat(t.id, x.id));
            }
        }
    }
    out
}

/// A seat's line read by `homeLinesFarRound`.
struct Home<'r> {
    kind: RailLineKind,
    station_ids: &'r [u32],
    seat_id: Option<u32>,
    call: bool,
    join: bool,
}

/// The report's home and late lines, seat calls and relaxed joins.
fn homes_of(rep: &RailPlanReport) -> Vec<Home<'_>> {
    let lines = rep.lines.iter().filter(|l| l.kind == RailLineKind::Home || l.kind == RailLineKind::Late);
    let mut homes: Vec<Home> =
        lines.map(|l| Home { kind: l.kind, station_ids: &l.station_ids, seat_id: l.seat_id, call: false, join: false }).collect();
    for c in rep.seat_calls.iter().flatten() {
        homes.push(Home { kind: RailLineKind::Late, station_ids: &c.station_ids, seat_id: Some(c.seat_id), call: true, join: false });
    }
    for c in rep.relaxed_joins.iter().flatten() {
        homes.push(Home { kind: RailLineKind::Late, station_ids: &c.station_ids, seat_id: Some(c.seat_id), call: false, join: true });
    }
    homes
}

/// The drawn faults of the whole network, by rule, that the home lines are read against.
struct HomeCheck<'c, 'a> {
    state: &'a WorldState,
    st: &'c mut ReplanState<'a>,
    seat_track: FxHashSet<(u32, u32)>,
    bulk: FxHashSet<u32>,
    unreachable: FxHashSet<(u32, u32)>,
    far: DrawnFaults,
    short: DrawnFaults,
    ends: DrawnFaults,
    cap_apart: DrawnFaults,
    crowd: DrawnFaults,
}

/// Whether `f` is a stop-short end no line could reach.
pub fn unreachable_end(f: &DrawnFault, unreachable: &FxHashSet<(u32, u32)>) -> bool {
    matches!(*f, DrawnFault::StopShort(e, s) if unreachable.contains(&(e, s)))
}

/// Stop-short ends of `rs` on the drawn track but those no line could reach.
fn short_of(st: &mut ReplanState<'_>, state: &WorldState, rs: &[&Route], unreachable: &FxHashSet<(u32, u32)>) -> DrawnFaults {
    let mut found = st.stop_short(state, rs, RAIL_PLAN_RULES.drawn_stop_short_cone_deg);
    found.retain(|f| !unreachable_end(f, unreachable));
    found
}

impl HomeCheck<'_, '_> {
    /// The faults of `rs` from the whole network's existing faults (only checks stations in those faults).
    fn faults_of(&mut self, rs: &[&Route], cap_apart: Option<&DrawnFaults>) -> DrawnFaults {
        let (state, seat_track) = (self.state, &self.seat_track);
        let mut set = if self.far.is_empty() { DrawnFaults::new() } else { self.st.far_round_remaining(state, rs, &self.far) };
        if !self.short.is_empty() {
            set.extend(self.st.stop_short_remaining(state, rs, RAIL_PLAN_RULES.drawn_stop_short_cone_deg, &self.short));
        }
        if !self.ends.is_empty() {
            set.extend(self.st.bad_ends(state, rs, &self.bulk));
        }
        if !self.cap_apart.is_empty() {
            match cap_apart {
                Some(c) => set.extend(c.iter().copied()),
                None => set.extend(self.st.capitals_apart(state, rs)),
            }
        }
        if !self.crowd.is_empty() {
            set.extend(self.st.crowded_remaining(state, rs, |r| seat_track.contains(&route_pair(r)), &self.crowd));
        }
        set
    }
}

impl<'a> Replan<'a> {
    /// Seats whose home line, as drawn in `routes`, adds a journey far round by rail (or another fault the network has).
    pub fn home_lines_far_round(&mut self, routes: &[Route]) -> Vec<HomeBad> {
        let Some(rep) = self.reports.report.as_ref() else { return Vec::new() };
        let homes = homes_of(rep);
        if homes.is_empty() {
            return Vec::new();
        }
        let all: Vec<&Route> = self.args.existing_pinned_rail_routes.iter().chain(routes.iter()).collect();
        let state = self.args.state;
        let mut ck = HomeCheck {
            state,
            st: &mut self.state,
            // Track of home and late lines is not held to the crowding limit (a seat's way home, its first rail).
            seat_track: homes.iter().flat_map(|h| stretches(h.station_ids)).collect(),
            bulk: bulk_line(rep),
            unreachable: rep.unreachable_ahead.iter().copied().collect(),
            far: DrawnFaults::new(),
            short: DrawnFaults::new(),
            ends: DrawnFaults::new(),
            cap_apart: DrawnFaults::new(),
            crowd: DrawnFaults::new(),
        };
        ck.far = ck.st.far_round(state, &all);
        ck.short = short_of(ck.st, state, &all, &ck.unreachable);
        ck.ends = ck.st.bad_ends(state, &all, &ck.bulk);
        ck.cap_apart = ck.st.capitals_apart(state, &all);
        let seat_track = &ck.seat_track;
        ck.crowd = ck.st.crowded(state, &all, |r| seat_track.contains(&route_pair(r)));
        let with_all: DrawnFaults = [&ck.far, &ck.short, &ck.ends, &ck.cap_apart, &ck.crowd].into_iter().flatten().copied().collect();
        if with_all.is_empty() {
            return Vec::new();
        }
        // A stretch another planned line runs over too is not this line's alone: a line laid out over
        // track already there (out to a junction, or on through it) lists every station on that track,
        // and taking that track away would take the other lines' faults with it.
        let with_lands = fault_lands(&with_all, ck.st);
        let lines_on = lines_on(rep.lines.iter().map(|l| l.station_ids.as_slice()));
        homes.iter().filter_map(|h| home_bad(&mut ck, h, &all, &with_all, &with_lands, &lines_on)).collect()
    }

    /// Ends `(a, b)` of a main or bulk line whose track crowds a station on the drawn track and
    /// whose stations all keep rail without it, with its stretches, if any.
    pub fn crowding_line(&mut self, routes: &[&Route]) -> Option<CrowdingLine> {
        let state = self.args.state;
        let st = &mut self.state;
        let rep = self.reports.report.as_ref()?;
        let seat_track = seat_track(rep);
        let skip = |r: &Route| -> bool { seat_track.contains(&route_pair(r)) };
        let all: Vec<&Route> = self.args.existing_pinned_rail_routes.iter().chain(routes.iter().copied()).collect();
        let crowded = st.crowded(state, &all, skip);
        if crowded.is_empty() {
            return None;
        }
        let main = rep.lines.iter().filter(|l| (l.kind == RailLineKind::Main || l.kind == RailLineKind::Bulk) && !l.station_ids.is_empty());
        for l in main {
            let ends = pair_key_of(l.station_ids[0], l.station_ids[l.station_ids.len() - 1]);
            if st.crowding_lines.contains(&ends) {
                continue;
            }
            let own: FxHashSet<(u32, u32)> = stretches(&l.station_ids).collect();
            let rest = without(&all, |p| own.contains(p));
            let served: FxHashSet<i32> = rest.iter().flat_map(|r| [r.from_settlement_id, r.to_settlement_id]).collect();
            if !l.station_ids.iter().all(|&id| served.contains(&(id as i32))) {
                continue;
            }
            if st.crowded_remaining(state, &rest, skip, &crowded).len() == crowded.len() {
                continue;
            }
            let after = st.crowded(state, &rest, skip);
            if crowded.iter().any(|k| !after.contains(k)) && after.iter().all(|k| crowded.contains(k)) {
                return Some((ends, own));
            }
        }
        None
    }

    /// `(end, to)` of each moved branch whose station left behind (the one it left) stops short or
    /// ends a line where none may end, in `routes`.
    pub fn moved_branches_bad(&mut self, routes: &[Route]) -> Vec<(u32, u32)> {
        let state = self.args.state;
        let st = &mut self.state;
        let Some(rep) = self.reports.report.as_ref() else { return Vec::new() };
        let Some(moved) = rep.moved_branches.as_ref().filter(|m| !m.is_empty()) else { return Vec::new() };
        let all: Vec<&Route> = self.args.existing_pinned_rail_routes.iter().chain(routes.iter()).collect();
        let mut keys = st.stop_short(state, &all, RAIL_PLAN_RULES.stop_short_cone_deg);
        keys.extend(st.bad_ends(state, &all, &bulk_line(rep)));
        let left_bad = |from: u32| keys.iter().any(|&k| matches!(k, DrawnFault::StopShort(e, _) | DrawnFault::BadEnd(e) if e == from));
        moved.iter().filter(|m| left_bad(m.from_id)).map(|m| (m.end_id, m.to_id)).collect()
    }
}

/// The landmasses touched by any fault in `faults`.
pub(super) fn fault_lands(faults: &DrawnFaults, st: &ReplanState<'_>) -> FxHashSet<i32> {
    let mut lands = FxHashSet::default();
    for &f in faults {
        let id = match f {
            DrawnFault::FarRound(a, _) | DrawnFault::StopShort(a, _) | DrawnFault::Crowded(a) | DrawnFault::BadEnd(a) | DrawnFault::Apart(a, _) | DrawnFault::Stretch(a, _) | DrawnFault::PassedSeat(a, _) => a,
        };
        if let Some(&s) = st.by_id.get(&id) {
            lands.insert(st.land_of[s.cell_id as usize]);
        }
    }
    lands
}

/// Home line `h`, if taking away the stretches it alone runs over fixes faults of the drawn network
/// (never splitting bordering capitals where it joins them).
fn home_bad(
    ck: &mut HomeCheck<'_, '_>,
    h: &Home<'_>,
    all: &[&Route],
    with_all: &DrawnFaults,
    with_lands: &FxHashSet<i32>,
    lines_on: &FxHashMap<(u32, u32), u32>,
) -> Option<HomeBad> {
    if let Some(&s0) = h.station_ids.first().and_then(|id| ck.st.by_id.get(id)) {
        if !with_lands.contains(&ck.st.land_of[s0.cell_id as usize]) {
            return None;
        }
    }
    let pairs: FxHashSet<(u32, u32)> = stretches(h.station_ids).filter(|key| lines_on.get(key).copied().unwrap_or(0) <= 1).collect();
    if pairs.is_empty() {
        return None;
    }
    let without_routes = without(all, |p| pairs.contains(p));
    // Never drop a capital-joining link if doing so would split bordering capitals.
    let mut after_cap_apart: Option<DrawnFaults> = None;
    if h.join {
        let a = ck.st.capitals_apart(ck.state, &without_routes);
        if a.iter().any(|k| !ck.cap_apart.contains(k)) {
            return None;
        }
        after_cap_apart = Some(a);
    }
    let without_faults = ck.faults_of(&without_routes, after_cap_apart.as_ref());
    let seat = h.seat_id.unwrap_or(h.station_ids[0]);
    let faults: Vec<DrawnFault> = with_all.difference(&without_faults).copied().collect();
    if faults.is_empty() {
        return None;
    }
    let stations = h.station_ids.iter().copied().filter(|&x| x != seat).collect();
    Some(HomeBad { seat, late: h.kind == RailLineKind::Late, call: h.call, join: h.join, stations, faults })
}
