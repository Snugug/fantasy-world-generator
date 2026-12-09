//! Port of packages/generator/src/rail/replan-loop.ts.
//!
//! Plans, reads the drawn track, bars what broke a rule and plans again, until nothing is barred or
//! the rounds run out.

use super::drawn_steps::{steps_too_steep_as_drawn_kept, steps_tunnelled_over_cap};
use super::replan_checks::{pair_of, pair_str};
use super::replan_main_lines::MainLineCheck;
use super::replan_state::Replan;
use super::report::{BarredLine, RailLineKind};
use super::rules::{MAX_GRADE_REPLANS, MAX_HOME_REPLANS, RAIL_PLAN_RULES};
use crate::core::{AdministrativeTier, LandRouteSurface, Route, RouteMedium};
use crate::gen::rail_drawn_journeys::{drawn_idle_rail_stretches, drawn_stop_short_ends};
use crate::gen::rail_economics::{build_rail_economy, build_rail_economy_kept};
use crate::gen::transport_networks::compute_city_metrics::simulate_post_rail_base;
use fmg_js::JsSet;
use rustc_hash::FxHashSet;

/// What `replanLoop` keeps: `out.now`, the last plan's routes.
#[derive(Default)]
pub struct ReplanLoop {
    pub out: Vec<Route>,
}

fn barred_line(what: &str, ids: Vec<u32>, check: &str, faults: Vec<String>) -> BarredLine {
    BarredLine { what: what.to_string(), ids, check: check.to_string(), faults }
}

impl<'a> Replan<'a> {
    /// `replanLoop(args, statePart, checksPart, mainLinesPart)`.
    pub fn replan_loop(&mut self) {
        let state = self.args.state;
        let tech = self.args.tech;
        let ground = self.args.ground;
        let base_routes = self.args.base_routes;
        let pinned = self.args.existing_pinned_rail_routes;
        self.loop_.out = self.plan();
        let seat: FxHashSet<u32> = self
            .args
            .ordered_settlements
            .iter()
            .filter(|x| {
                x.administrative_tier == AdministrativeTier::Capital || x.administrative_tier == AdministrativeTier::Provincial
            })
            .map(|x| x.id)
            .collect();
        for _round in 0..(MAX_GRADE_REPLANS + 5 * MAX_HOME_REPLANS) {
            for s in &self.state.spur_steps {
                self.state.steps_of.entry(s.end).or_default().push(s.he);
            }
            let fresh: Vec<u32> = {
                let out: Vec<&Route> = self.loop_.out.iter().collect();
                let mut v = steps_too_steep_as_drawn_kept(ground, state, &out, &mut self.state.steep_kept);
                let barred = &self.state.barred;
                v.extend(steps_tunnelled_over_cap(
                    ground,
                    state,
                    &out,
                    tech,
                    |he| barred.contains(&he),
                    &mut self.state.pair_profiles,
                ));
                v.extend(self.state.spur_steps.iter().map(|x| x.he));
                v.into_iter().filter(|he| !self.state.barred.contains(he)).collect()
            };
            if !fresh.is_empty() {
                for he in fresh {
                    self.bar(he, true);
                }
            } else {
                let out = std::mem::take(&mut self.loop_.out);
                let next = self.replan_round(&out, &seat, base_routes, pinned);
                self.loop_.out = out;
                match next {
                    RoundEnd::Replan => {
                        self.loop_.out = self.plan();
                        continue;
                    }
                    RoundEnd::Done => break,
                    RoundEnd::Freed => {}
                }
            }
            self.loop_.out = self.plan();
        }
    }

    /// The `else` branch of a round (no fresh step to bar): each check in turn.
    fn replan_round(
        &mut self,
        out: &[Route],
        seat: &FxHashSet<u32>,
        base_routes: &'a [Route],
        pinned: &'a [Route],
    ) -> RoundEnd {
        let state = self.args.state;
        // A home line that makes a journey far round on the drawn track (a loop a train runs round
        // without reversing, where the plan's reading of station sides saw none) is not laid.
        let home_bad = self.home_lines_far_round(out);
        let st = &mut self.state;
        let exhausted_bad: Vec<&super::replan_checks::HomeBad> = home_bad
            .iter()
            .filter(|b| {
                !b.join
                    && st.seat_home_rounds.get(&b.seat).copied().unwrap_or(0) >= MAX_HOME_REPLANS
                    && !st.no_home_seats.contains(&b.seat)
            })
            .collect();
        if !exhausted_bad.is_empty() {
            // Out of rounds for these seats: they get no home/late line, and the network is planned again.
            for b in exhausted_bad {
                let mut ids = vec![b.seat];
                ids.extend_from_slice(&b.stations);
                st.barred_log.push(barred_line(
                    "seat gets no line (out of rounds)",
                    ids,
                    "home line far round on the drawn network",
                    b.faults.clone(),
                ));
                st.no_home_seats.insert(b.seat);
            }
            return RoundEnd::Replan;
        }
        let retry_bad: Vec<&super::replan_checks::HomeBad> = home_bad
            .iter()
            .filter(|b| st.seat_home_rounds.get(&b.seat).copied().unwrap_or(0) < MAX_HOME_REPLANS)
            .collect();
        if !retry_bad.is_empty() {
            for b in retry_bad {
                *st.seat_home_rounds.entry(b.seat).or_insert(0) += 1;
                let mut ids = vec![b.seat];
                ids.extend_from_slice(&b.stations);
                st.barred_log.push(barred_line(
                    if b.call {
                        "seat call"
                    } else if b.late {
                        "late line"
                    } else {
                        "home line"
                    },
                    ids,
                    "home line far round on the drawn network",
                    b.faults.clone(),
                ));
                // A seat's second-pass line is barred to the stations it reached, so the next plan tries the
                // next way; a home line's seat gets none.
                if b.call {
                    let (lo, hi) = pair_of(b.stations[0], b.stations[1]);
                    st.late_banned.insert(format!("{}>{}+{}", b.seat, lo, hi));
                } else if b.late {
                    for x in &b.stations {
                        st.late_banned.insert(format!("{}>{}", b.seat, x));
                    }
                    if b.stations.len() == 2 {
                        let (lo, hi) = pair_of(b.stations[0], b.stations[1]);
                        st.late_banned.insert(format!("{}>{}+{}+beside", b.seat, lo, hi));
                    }
                } else {
                    st.no_home_seats.insert(b.seat);
                }
            }
            return RoundEnd::Replan;
        }
        // A provincial seat without rail while a place of its polity under 5,000 on its landmass ends a
        // line: planned again with the seat joined first (largest first).
        let out_refs: Vec<&Route> = out.iter().collect();
        let passed: Vec<u32> =
            self.seats_passed_over_in(&out_refs).into_iter().filter(|id| !self.state.seats_first.contains(id)).collect();
        if !passed.is_empty() && self.state.seat_rounds < MAX_HOME_REPLANS {
            self.state.seat_rounds += 1;
            for id in passed {
                self.state.seats_first.insert(id);
            }
            return RoundEnd::Replan;
        }
        // A branch moved off a station that then stops short, or ends a line where none may end: that
        // move is barred and the network planned again.
        let moved_bad: Vec<String> =
            self.moved_branches_bad(out).into_iter().filter(|k| !self.state.late_banned.contains(k)).collect();
        if !moved_bad.is_empty() && self.state.moved_rounds < MAX_HOME_REPLANS {
            let st = &mut self.state;
            st.moved_rounds += 1;
            for k in &moved_bad {
                st.late_banned.insert(k.clone());
            }
            st.barred_log.push(barred_line(
                "moved branch",
                Vec::new(),
                "moved branch stops short or ends where no line may",
                moved_bad,
            ));
            return RoundEnd::Replan;
        }
        // A station crowded on the drawn track: a line whose track crowds it, and without which every one
        // of its stations keeps rail, is not laid, and the network is planned again.
        let crowder = self.crowding_line(out);
        if let Some(c) = crowder {
            if self.state.crowd_rounds < MAX_HOME_REPLANS {
                let st = &mut self.state;
                st.crowd_rounds += 1;
                st.crowding_lines.insert(c);
                st.barred_log.push(barred_line(
                    "main or bulk line",
                    vec![c.0, c.1],
                    "crowds a station on the drawn track",
                    vec![pair_str(c)],
                ));
                return RoundEnd::Replan;
            }
        }
        // A line end that stops short of a station on the drawn track: planned again with that end run on
        // to it in a second try (held as a seat's late line, and checked on the drawn network after).
        let short_now: Vec<String> = {
            let all: Vec<&Route> = pinned.iter().chain(out.iter()).collect();
            let st = &mut self.state;
            let unreachable: Vec<String> =
                self.reports.report.as_ref().and_then(|r| r.unreachable_ahead.clone()).unwrap_or_default();
            drawn_stop_short_ends(
                state,
                &all,
                RAIL_PLAN_RULES.far_km,
                RAIL_PLAN_RULES.far_detour,
                RAIL_PLAN_RULES.drawn_stop_short_cone_deg,
                Some(&mut st.drawn),
            )
            .into_iter()
            .filter(|k| {
                !super::replan_main_lines::split_pair(k, '>').is_some_and(|p| st.run_on_first.contains(&p))
                    && !st.late_banned.contains(k)
                    && !unreachable.contains(k)
            })
            .collect()
        };
        if !short_now.is_empty() && self.state.run_on_rounds < MAX_HOME_REPLANS {
            let st = &mut self.state;
            st.run_on_rounds += 1;
            for k in &short_now {
                st.run_on_first.insert(super::replan_main_lines::split_pair(k, '>').expect("stop-short keys are `end>station`"));
            }
            return RoundEnd::Replan;
        }
        // A seat's second-pass line with a stretch that, on the drawn network, is on no faster journey
        // of two places that trade (owner ruling 2026-11-19: rail is judged by travel time) is barred
        // from the station beyond that stretch, and the network planned again (rescale: a run-on from
        // Styub to Vyshl left Vyshl's line on to Puts carrying nothing).
        if self.state.idle_rounds < MAX_HOME_REPLANS {
            if self.state.memo.economy.is_none() {
                self.state.memo.economy = Some(build_rail_economy(state, base_routes));
            }
            let mut idle: JsSet<String> = {
                let pairs = &self.state.memo.economy.as_ref().unwrap().pairs;
                let land: Vec<&Route> = base_routes.iter().filter(|r| r.medium != RouteMedium::Rail).collect();
                let modified: Vec<Option<Route>> = land
                    .iter()
                    .map(|r| {
                        if r.medium == RouteMedium::Land && r.surface != Some(LandRouteSurface::PavedRoad) {
                            let mut c = (*r).clone();
                            c.surface = Some(LandRouteSurface::UnpavedRoad);
                            Some(c)
                        } else {
                            None
                        }
                    })
                    .collect();
                let mut rs: Vec<&Route> =
                    land.iter().zip(modified.iter()).map(|(r, m)| m.as_ref().unwrap_or(*r)).collect();
                rs.extend(pinned.iter());
                rs.extend(out.iter());
                drawn_idle_rail_stretches(
                    state,
                    &rs,
                    pairs.iter().map(|p| (p.a as i64, p.b as i64)),
                    Some(&mut self.state.drawn),
                )
            };
            if idle.is_empty() && self.args.simulate_post_rail_base {
                let rail: Vec<&Route> = pinned.iter().chain(out.iter()).collect();
                let post_base = simulate_post_rail_base(state, &mut self.reports, base_routes, &rail);
                let post_economy = build_rail_economy_kept(state, &post_base, &mut self.reports.economies);
                let post_pairs = &post_economy.pairs;
                let mut rs: Vec<&Route> = post_base.iter().collect();
                rs.extend(pinned.iter());
                rs.extend(out.iter());
                for k in drawn_idle_rail_stretches(
                    state,
                    &rs,
                    post_pairs.iter().map(|p| (p.a as i64, p.b as i64)),
                    Some(&mut self.state.drawn),
                ) {
                    idle.insert(k);
                }
            }
            let st = &mut self.state;
            let rep = self.reports.report.as_ref();
            let mut keys: Vec<String> = Vec::new();
            let mut idle_late_no_home: Vec<u32> = Vec::new();
            for l in rep.map(|r| r.lines.as_slice()).unwrap_or(&[]) {
                if l.kind != RailLineKind::Late {
                    continue;
                }
                let Some(seat_id) = l.seat_id else { continue };
                let ids = &l.station_ids;
                let from: i64 = ids.iter().position(|&x| x == seat_id).map_or(-1, |p| p as i64);
                let mut hit = false;
                for k in 1..ids.len() {
                    if !idle.contains(&pair_str(pair_of(ids[k - 1], ids[k]))) {
                        continue;
                    }
                    hit = true;
                    // The stretch's station farther along the line from the seat.
                    let far = if from >= 0 && from >= k as i64 { ids[k - 1] } else { ids[k] };
                    let key = format!("{seat_id}>{far}");
                    if !st.late_banned.contains(&key) && !keys.contains(&key) {
                        keys.push(key);
                    }
                }
                if hit && keys.is_empty() {
                    // The idle stretch's near station was already banned (the late line passed through it
                    // on the way to a farther destination): ban every remaining station on this late line.
                    let mut added = false;
                    for &x in ids {
                        if x == seat_id {
                            continue;
                        }
                        let key = format!("{seat_id}>{x}");
                        if !st.late_banned.contains(&key) && !keys.contains(&key) {
                            keys.push(key);
                            added = true;
                        }
                    }
                    if !added && !st.no_home_seats.contains(&seat_id) && !idle_late_no_home.contains(&seat_id) {
                        idle_late_no_home.push(seat_id);
                    }
                }
            }
            if !keys.is_empty() || !idle_late_no_home.is_empty() {
                st.idle_rounds += 1;
                for key in keys {
                    st.late_banned.insert(key.clone());
                    let ids: Vec<u32> = key.split('>').map(|x| x.parse::<u32>().unwrap()).collect();
                    st.barred_log.push(barred_line(
                        "late line",
                        ids,
                        "a stretch on no faster journey of two places that trade",
                        vec![key],
                    ));
                }
                for seat_id in idle_late_no_home {
                    st.no_home_seats.insert(seat_id);
                    st.barred_log.push(barred_line(
                        "late line (seat gets no line)",
                        vec![seat_id],
                        "a stretch on no faster journey of two places that trade",
                        idle.iter().cloned().collect(),
                    ));
                }
                return RoundEnd::Replan;
            }
            let mut idle_home_seats: Vec<u32> = Vec::new();
            for l in rep.map(|r| r.lines.as_slice()).unwrap_or(&[]) {
                if l.kind != RailLineKind::Home {
                    continue;
                }
                let Some(seat_id) = l.seat_id else { continue };
                if st.no_home_seats.contains(&seat_id) || idle_home_seats.contains(&seat_id) {
                    continue;
                }
                let ids = &l.station_ids;
                for k in 1..ids.len() {
                    if idle.contains(&pair_str(pair_of(ids[k - 1], ids[k]))) {
                        idle_home_seats.push(seat_id);
                        break;
                    }
                }
            }
            if !idle_home_seats.is_empty() {
                st.idle_rounds += 1;
                for seat_id in idle_home_seats {
                    st.no_home_seats.insert(seat_id);
                    st.barred_log.push(barred_line(
                        "home line",
                        vec![seat_id],
                        "a stretch on no faster journey of two places that trade",
                        idle.iter().cloned().collect(),
                    ));
                }
                return RoundEnd::Replan;
            }
            if let Some(idle_main) = self.bad_main_line(out, MainLineCheck::Idle, Some(&idle)) {
                let st = &mut self.state;
                st.idle_rounds += 1;
                for &e in &idle_main.ends {
                    st.crowding_lines.insert(e);
                }
                st.barred_log.push(barred_line(
                    "main or bulk line",
                    idle_main.ends.iter().flat_map(|e| [e.0, e.1]).collect(),
                    "a stretch on no faster journey of two places that trade",
                    idle_main.faults,
                ));
                return RoundEnd::Replan;
            }
        }
        // A main or bulk line whose drawn geometry creates a far-round detour, an unfixable
        // stop-short end, crowding, or a winding (> 1.4x) stretch is barred and the network planned again.
        if self.state.main_detour_rounds < 2 * MAX_HOME_REPLANS {
            let mut detour_main = None;
            for kind in [
                MainLineCheck::FarRound,
                MainLineCheck::StopShort,
                MainLineCheck::Crowded,
                MainLineCheck::Winding,
                MainLineCheck::PassedSeat,
            ] {
                detour_main = self.bad_main_line(out, kind, None);
                if detour_main.is_some() {
                    break;
                }
            }
            if let Some(detour_main) = detour_main {
                let st = &mut self.state;
                st.main_detour_rounds += 1;
                for &e in &detour_main.ends {
                    st.crowding_lines.insert(e);
                }
                st.barred_log.push(barred_line(
                    "main or bulk line",
                    detour_main.ends.iter().flat_map(|e| [e.0, e.1]).collect(),
                    "far-round detour, stop-short end, or winding stretch on the drawn track",
                    detour_main.faults,
                ));
                return RoundEnd::Replan;
            }
        }
        let now = self.served(out);
        let lost: Vec<u32> = self
            .state
            .steps_of
            .keys()
            .copied()
            .filter(|&id| {
                seat.contains(&id)
                    && !now.contains(&(id as i32))
                    && !self.state.exempt.contains(&id)
                    && self.passed_beside(id, out)
            })
            .collect();
        if lost.is_empty() {
            return RoundEnd::Done;
        }
        for id in lost {
            self.state.exempt.insert(id);
            let steps = self.state.steps_of[&id].clone();
            for he in steps {
                self.bar(he, false);
            }
        }
        RoundEnd::Freed
    }
}

/// How the `else` branch of a round ends.
enum RoundEnd {
    /// `out.now = plan(); continue;`
    Replan,
    /// `break`
    Done,
    /// Steps freed: the round's closing `out.now = plan()`.
    Freed,
}
