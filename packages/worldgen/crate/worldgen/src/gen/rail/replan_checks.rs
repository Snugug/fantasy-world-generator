//! Port of packages/generator/src/rail/replan-checks.ts.
//!
//! The checks a plan is read with once drawn: home lines far round, a line crowding a station,
//! branches moved badly, seats passed over. (The part keeps no state: its closures are methods of
//! [`Replan`].)

use super::replan_state::Replan;
use super::report::RailLineKind;
use super::rules::{DENSITY_KM, DENSITY_LIMIT, RAIL_PLAN_RULES};
use crate::core::{AdministrativeTier, Route};
use crate::gen::rail_drawn_journeys::{
    drawn_bad_ends, drawn_capitals_apart, drawn_crowded, drawn_far_round_pairs, drawn_stop_short_ends,
};
use fmg_js::collections::{js_map, js_set};
use fmg_js::{JsMap, JsSet};
use rustc_hash::{FxHashMap, FxHashSet};

/// `replanChecks(args, statePart)`: no state of its own.
#[derive(Default)]
pub struct ReplanChecks;

/// One entry of `homeLinesFarRound`'s result.
#[derive(Clone, Debug)]
pub struct HomeBad {
    pub seat: u32,
    pub late: bool,
    pub call: bool,
    pub join: bool,
    pub stations: Vec<u32>,
    pub faults: Vec<String>,
}

/// `${Math.min(a, b)}:${Math.max(a, b)}` as a tuple.
#[inline]
pub fn pair_of(a: u32, b: u32) -> (u32, u32) {
    (a.min(b), a.max(b))
}

/// The `a:b` pair of a route's ends.
#[inline]
pub fn route_pair(r: &Route) -> (u32, u32) {
    pair_of(r.from_settlement_id as u32, r.to_settlement_id as u32)
}

/// `a:b` as the TS string.
#[inline]
pub fn pair_str(p: (u32, u32)) -> String {
    format!("{}:{}", p.0, p.1)
}

/// The distinct `a:b` pairs of consecutive stations, in order.
pub fn station_pairs(ids: &[u32]) -> Vec<(u32, u32)> {
    let mut out: Vec<(u32, u32)> = Vec::new();
    for k in 1..ids.len() {
        let p = pair_of(ids[k - 1], ids[k]);
        if !out.contains(&p) {
            out.push(p);
        }
    }
    out
}

/// `linesOn`: how many of the report's lines run over each stretch.
pub fn lines_on<'l>(lines: impl IntoIterator<Item = &'l [u32]>) -> FxHashMap<(u32, u32), u32> {
    let mut m: FxHashMap<(u32, u32), u32> = FxHashMap::default();
    for ids in lines {
        for key in station_pairs(ids) {
            *m.entry(key).or_insert(0) += 1;
        }
    }
    m
}

struct Home<'r> {
    kind: RailLineKind,
    station_ids: &'r [u32],
    seat_id: Option<u32>,
    call: bool,
    join: bool,
}

impl<'a> Replan<'a> {
    /// `[...existingPinnedRailRoutes, ...routes]`.
    pub fn all_rail<'s>(&'s self, routes: &'s [Route]) -> Vec<&'s Route> {
        self.args.existing_pinned_rail_routes.iter().chain(routes.iter()).collect()
    }

    /// `seatsPassedOverIn(routes)`: provincial seats without rail while a place of their polity under
    /// 5,000 on their landmass ends a line, in `routes` (the pinned rail routes are put before them).
    pub fn seats_passed_over_in(&self, routes: &[&Route]) -> Vec<u32> {
        let st = &self.state;
        let mut tracks: JsMap<i32, u32> = js_map();
        for r in self.args.existing_pinned_rail_routes.iter().chain(routes.iter().copied()) {
            for id in [r.from_settlement_id, r.to_settlement_id] {
                *tracks.entry(id).or_insert(0) += 1;
            }
        }
        let ends: Vec<&crate::core::Settlement> = tracks
            .iter()
            .filter(|(&id, &n)| n == 1 && st.by_id[&(id as u32)].population < 5_000.0)
            .map(|(&id, _)| st.by_id[&(id as u32)])
            .collect();
        self.args
            .ordered_settlements
            .iter()
            .filter(|x| x.administrative_tier == AdministrativeTier::Provincial && !tracks.contains_key(&(x.id as i32)))
            .filter(|x| {
                ends.iter().any(|t| {
                    t.polity_id == x.polity_id && st.land_of[t.cell_id as usize] == st.land_of[x.cell_id as usize]
                })
            })
            .map(|x| x.id)
            .collect()
    }

    /// `homeLinesFarRound(routes)`: seats whose home line, as drawn in `routes`, adds a journey far round by rail.
    pub fn home_lines_far_round(&mut self, routes: &[Route]) -> Vec<HomeBad> {
        let state = self.args.state;
        let pinned = self.args.existing_pinned_rail_routes;
        let st = &mut self.state;
        let rep = self.reports.report.as_ref();
        let mut homes: Vec<Home> = Vec::new();
        if let Some(rep) = rep {
            for l in &rep.lines {
                if l.kind == RailLineKind::Home || l.kind == RailLineKind::Late {
                    homes.push(Home { kind: l.kind, station_ids: &l.station_ids, seat_id: l.seat_id, call: false, join: false });
                }
            }
            for c in rep.seat_calls.iter().flatten() {
                homes.push(Home {
                    kind: RailLineKind::Late,
                    station_ids: &c.station_ids,
                    seat_id: Some(c.seat_id),
                    call: true,
                    join: false,
                });
            }
            for c in rep.relaxed_joins.iter().flatten() {
                homes.push(Home {
                    kind: RailLineKind::Late,
                    station_ids: &c.station_ids,
                    seat_id: Some(c.seat_id),
                    call: false,
                    join: true,
                });
            }
        }
        if homes.is_empty() {
            return Vec::new();
        }
        let all: Vec<&Route> = pinned.iter().chain(routes.iter()).collect();
        // Track of home and late lines is not held to the crowding limit (a seat's way home, its first rail).
        let mut seat_track: FxHashSet<(u32, u32)> = FxHashSet::default();
        for h in &homes {
            for k in 1..h.station_ids.len() {
                seat_track.insert(pair_of(h.station_ids[k - 1], h.station_ids[k]));
            }
        }
        let skip_crowd = |r: &Route| -> bool { seat_track.contains(&route_pair(r)) };
        let rep = rep.unwrap();
        let mut bulk_line: JsSet<u32> = js_set();
        for &id in &rep.bulk_station_ids {
            bulk_line.insert(id);
        }
        let unreachable: FxHashSet<&str> = rep.unreachable_ahead.iter().flatten().map(|s| s.as_str()).collect();
        let base_far = drawn_far_round_pairs(state, &all, &st.ports, &st.far_limits, Some(&mut st.drawn));
        let mut base_short: JsSet<String> = js_set();
        for k in drawn_stop_short_ends(
            state,
            &all,
            RAIL_PLAN_RULES.far_km,
            RAIL_PLAN_RULES.far_detour,
            RAIL_PLAN_RULES.drawn_stop_short_cone_deg,
            Some(&mut st.drawn),
        ) {
            if !unreachable.contains(k.as_str()) {
                base_short.insert(k);
            }
        }
        let base_ends = drawn_bad_ends(state, &all, &st.ports, &st.exporters, &bulk_line);
        let base_cap_apart = drawn_capitals_apart(state, &all, &st.borders, &st.land_of);
        let base_crowd = drawn_crowded(state, &all, DENSITY_KM, DENSITY_LIMIT, skip_crowd, Some(&mut st.drawn));
        let mut with_all: JsSet<String> = js_set();
        for k in base_far.iter().chain(base_short.iter()).chain(base_ends.iter()).chain(base_cap_apart.iter()).chain(base_crowd.iter()) {
            with_all.insert(k.clone());
        }
        if with_all.is_empty() {
            return Vec::new();
        }

        // Re-evaluates only the rule classes that actually faulted in `withAll`.
        let mut drawn_bad = |rs: &[&Route], cap_apart: Option<&JsSet<String>>| -> JsSet<String> {
            let mut set = if !base_far.is_empty() {
                drawn_far_round_pairs(state, rs, &st.ports, &st.far_limits, Some(&mut st.drawn))
            } else {
                js_set()
            };
            if !base_short.is_empty() {
                for k in drawn_stop_short_ends(
                    state,
                    rs,
                    RAIL_PLAN_RULES.far_km,
                    RAIL_PLAN_RULES.far_detour,
                    RAIL_PLAN_RULES.drawn_stop_short_cone_deg,
                    Some(&mut st.drawn),
                ) {
                    if !unreachable.contains(k.as_str()) {
                        set.insert(k);
                    }
                }
            }
            if !base_ends.is_empty() {
                for k in drawn_bad_ends(state, rs, &st.ports, &st.exporters, &bulk_line) {
                    set.insert(k);
                }
            }
            if !base_cap_apart.is_empty() {
                match cap_apart {
                    Some(c) => {
                        for k in c.iter() {
                            set.insert(k.clone());
                        }
                    }
                    None => {
                        for k in drawn_capitals_apart(state, rs, &st.borders, &st.land_of) {
                            set.insert(k);
                        }
                    }
                }
            }
            if !base_crowd.is_empty() {
                for k in drawn_crowded(state, rs, DENSITY_KM, DENSITY_LIMIT, skip_crowd, Some(&mut st.drawn)) {
                    set.insert(k);
                }
            }
            set
        };
        let mut bad: Vec<HomeBad> = Vec::new();
        // A stretch another planned line runs over too is not this line's alone: a line laid out over
        // track already there (out to a junction, or on through it) lists every station on that track,
        // and taking that track away would take the other lines' faults with it.
        let lines_on = lines_on(rep.lines.iter().map(|l| l.station_ids.as_slice()));
        for h in &homes {
            let mut pairs: FxHashSet<(u32, u32)> = FxHashSet::default();
            for k in 1..h.station_ids.len() {
                let key = pair_of(h.station_ids[k - 1], h.station_ids[k]);
                if lines_on.get(&key).copied().unwrap_or(0) <= 1 {
                    pairs.insert(key);
                }
            }
            if pairs.is_empty() {
                continue;
            }
            let without_routes: Vec<&Route> = all.iter().copied().filter(|r| !pairs.contains(&route_pair(r))).collect();
            // Never drop a capital-joining link if doing so would split bordering capitals.
            let mut after_cap_apart: Option<JsSet<String>> = None;
            if h.join {
                let a = drawn_capitals_apart(state, &without_routes, &st.borders, &st.land_of);
                if a.iter().any(|k| !base_cap_apart.contains(k)) {
                    continue;
                }
                after_cap_apart = Some(a);
            }
            let without = drawn_bad(&without_routes, after_cap_apart.as_ref());
            let seat_id = h.seat_id.unwrap_or(h.station_ids[0]);
            let faults: Vec<String> = with_all.iter().filter(|k| !without.contains(*k)).cloned().collect();
            if !faults.is_empty() {
                bad.push(HomeBad {
                    seat: seat_id,
                    late: h.kind == RailLineKind::Late,
                    call: h.call,
                    join: h.join,
                    stations: h.station_ids.iter().copied().filter(|&x| x != seat_id).collect(),
                    faults,
                });
            }
        }
        bad
    }

    /// `crowdingLine(routes)`: `a:b` ends of a main or bulk line whose track crowds a station on the
    /// drawn track and whose stations all keep rail without it, if any.
    pub fn crowding_line(&mut self, routes: &[Route]) -> Option<(u32, u32)> {
        let state = self.args.state;
        let pinned = self.args.existing_pinned_rail_routes;
        let st = &mut self.state;
        let rep = self.reports.report.as_ref()?;
        let mut seat_track: FxHashSet<(u32, u32)> = FxHashSet::default();
        for l in &rep.lines {
            if l.kind == RailLineKind::Home || l.kind == RailLineKind::Late {
                for k in 1..l.station_ids.len() {
                    seat_track.insert(pair_of(l.station_ids[k - 1], l.station_ids[k]));
                }
            }
        }
        let skip = |r: &Route| -> bool { seat_track.contains(&route_pair(r)) };
        let all: Vec<&Route> = pinned.iter().chain(routes.iter()).collect();
        let crowded = drawn_crowded(state, &all, DENSITY_KM, DENSITY_LIMIT, skip, Some(&mut st.drawn));
        if crowded.is_empty() {
            return None;
        }
        for l in &rep.lines {
            if l.kind != RailLineKind::Main && l.kind != RailLineKind::Bulk {
                continue;
            }
            // (An empty line's ends are `NaN:NaN`, it owns no track and every check below passes it by.)
            if l.station_ids.is_empty() {
                continue;
            }
            let ends = pair_of(l.station_ids[0], l.station_ids[l.station_ids.len() - 1]);
            if st.crowding_lines.contains(&ends) {
                continue;
            }
            let own: FxHashSet<(u32, u32)> = station_pairs(&l.station_ids).into_iter().collect();
            let rest: Vec<&Route> = all.iter().copied().filter(|r| !own.contains(&route_pair(r))).collect();
            let mut served: FxHashSet<i32> = FxHashSet::default();
            for r in &rest {
                served.insert(r.from_settlement_id);
                served.insert(r.to_settlement_id);
            }
            if !l.station_ids.iter().all(|&id| served.contains(&(id as i32))) {
                continue;
            }
            let after = drawn_crowded(state, &rest, DENSITY_KM, DENSITY_LIMIT, skip, Some(&mut st.drawn));
            if crowded.iter().any(|k| !after.contains(k)) && after.iter().all(|k| crowded.contains(k)) {
                return Some(ends);
            }
        }
        None
    }

    /// `movedBranchesBad(routes)`: `end>to` of each moved branch whose station left behind (the one it
    /// left) stops short or ends a line where none may end, in `routes`.
    pub fn moved_branches_bad(&mut self, routes: &[Route]) -> Vec<String> {
        let state = self.args.state;
        let pinned = self.args.existing_pinned_rail_routes;
        let st = &mut self.state;
        let Some(rep) = self.reports.report.as_ref() else { return Vec::new() };
        let moved = match &rep.moved_branches {
            Some(m) if !m.is_empty() => m,
            _ => return Vec::new(),
        };
        let all: Vec<&Route> = pinned.iter().chain(routes.iter()).collect();
        let mut keys: JsSet<String> = drawn_stop_short_ends(
            state,
            &all,
            RAIL_PLAN_RULES.far_km,
            RAIL_PLAN_RULES.far_detour,
            RAIL_PLAN_RULES.stop_short_cone_deg,
            Some(&mut st.drawn),
        );
        let mut bulk: JsSet<u32> = js_set();
        for &id in &rep.bulk_station_ids {
            bulk.insert(id);
        }
        for k in drawn_bad_ends(state, &all, &st.ports, &st.exporters, &bulk) {
            keys.insert(k);
        }
        let mut bad: Vec<String> = Vec::new();
        for m in moved {
            let prefix = format!("{}>", m.from_id);
            let end = format!("end:{}", m.from_id);
            if keys.iter().any(|k| k.starts_with(&prefix) || *k == end) {
                bad.push(format!("{}>{}", m.end_id, m.to_id));
            }
        }
        bad
    }
}
