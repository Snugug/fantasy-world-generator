//! Plans, reads the drawn track, bars what broke a rule and plans again, until nothing is barred or
//! the rounds run out.

use super::drawn_steps::{steps_too_steep_as_drawn_kept, steps_tunnelled_over_cap};
use super::plan_world::pair_key_of;
use super::drawn_readings::DrawnFault;
use super::replan_checks::{route_pair, seats_passed_over, unreachable_end, HomeBad};
use super::replan_main_lines::{held_end, BadMainLine, MainLineCheck};
use super::replan_state::{LateBan, Replan, ReplanState};
use super::report::BarredLine;
use super::rules::{MAX_GRADE_REPLANS, MAX_HOME_REPLANS, RAIL_PLAN_RULES};
use crate::core::Route;
use crate::gen::rail::plan_calls::is_seat;
use rustc_hash::FxHashSet;

const HOME_FAR_ROUND: &str = "home line far round on the drawn network";

impl ReplanState<'_> {
    /// Bars seat line `b` from being laid again as it was; whether that barred anything new.
    fn bar_home(&mut self, b: &HomeBad) -> bool {
        if b.call {
            let (lo, hi) = pair_key_of(b.stations[0], b.stations[1]);
            return self.late_banned.insert(LateBan::Call(b.seat, lo, hi));
        }
        if !b.late {
            return self.no_home_seats.insert(b.seat);
        }
        let mut fresh = false;
        for &x in &b.stations {
            fresh |= self.late_banned.insert(LateBan::To(b.seat, x));
        }
        if b.stations.len() == 2 {
            let (lo, hi) = pair_key_of(b.stations[0], b.stations[1]);
            fresh |= self.late_banned.insert(LateBan::Beside(b.seat, lo, hi));
        }
        fresh
    }

    /// Puts a line barred between plans on the log.
    pub fn log(&mut self, what: &str, ids: Vec<u32>, check: &str, faults: Vec<DrawnFault>) {
        self.barred_log.push(BarredLine { what: what.to_string(), ids, check: check.to_string(), faults });
    }

    /// A main or bulk line not laid again (by all its ends), logged.
    pub fn bar_main_line(&mut self, line: BadMainLine, check: &str) {
        self.crowding_lines.extend(line.ends.iter().copied());
        self.log("main or bulk line", line.ends.iter().flat_map(|e| [e.0, e.1]).collect(), check, line.faults);
    }
}

impl<'a> Replan<'a> {
    /// Plans, then while rounds are left: bars the steps the drawn track climbs too fast, tunnels
    /// too long or spurs off badly, else reads the drawn network's checks, and plans again.
    pub fn replan_loop(&mut self) {
        self.out = self.plan();
        let seats: FxHashSet<u32> = self.args.ordered_settlements.iter().filter(|x| is_seat(x)).map(|x| x.id).collect();
        for _round in 0..(MAX_GRADE_REPLANS + 5 * MAX_HOME_REPLANS) {
            for s in &self.state.spur_steps {
                self.state.steps_of.entry(s.end).or_default().push(s.he);
            }
            let fresh = self.fresh_steps();
            if !fresh.is_empty() {
                for he in fresh {
                    self.bar(he, true);
                }
            } else {
                let out = std::mem::take(&mut self.out);
                let again = self.replan_round(&out, &seats);
                self.out = out;
                if !again {
                    break;
                }
            }
            self.out = self.plan();
        }
    }

    /// Steps of the last plan not barred yet that the drawn track climbs too fast or tunnels too
    /// long over, and the first steps of the spurs it dropped.
    fn fresh_steps(&mut self) -> Vec<u32> {
        let (ground, state, tech) = (self.args.ground, self.args.state, self.args.tech);
        let out: Vec<&Route> = self.out.iter().collect();
        let st = &mut self.state;
        let mut v = steps_too_steep_as_drawn_kept(ground, state, &out, &mut st.steep_kept);
        let barred = &st.barred;
        v.extend(steps_tunnelled_over_cap(ground, state, &out, tech, |he| barred.contains(&he), &mut st.pair_profiles));
        v.extend(st.spur_steps.iter().map(|x| x.he));
        v.retain(|he| !st.barred.contains(he));
        v
    }

    /// Each check of a round in turn; whether one barred something (or freed steps), so the
    /// network is planned again. Where none changed what the planner reads, the next plan would be
    /// this one again: the loop has settled.
    fn replan_round(&mut self, out: &[Route], seats: &FxHashSet<u32>) -> bool {
        // A home line that makes a journey far round on the drawn track (a loop a train runs round
        // without reversing, where the plan's reading of station sides saw none) is not laid. Every
        // seat flagged is dealt with in the same round.
        let home_bad = self.home_lines_far_round(out);
        let exhausted = self.bar_exhausted_homes(&home_bad);
        let retried = self.bar_retried_homes(&home_bad);
        exhausted
            || retried
            || self.join_passed_seats_first(out)
            || self.bar_moved_branches(out)
            || self.bar_crowding_line(out)
            || self.run_on_short_ends(out)
            || (self.state.idle_rounds < MAX_HOME_REPLANS && self.bar_idle(out))
            || self.bar_bad_main_line(out)
            || self.free_lost_seats(out, seats)
    }

    /// Seats out of rounds get no home or late line; whether any did.
    fn bar_exhausted_homes(&mut self, home_bad: &[HomeBad]) -> bool {
        let st = &mut self.state;
        let rounds = |seat: &u32| st.seat_home_rounds.get(seat).copied().unwrap_or(0);
        let exhausted: Vec<&HomeBad> =
            home_bad.iter().filter(|b| !b.join && rounds(&b.seat) >= MAX_HOME_REPLANS && !st.no_home_seats.contains(&b.seat)).collect();
        for b in &exhausted {
            let ids = std::iter::once(b.seat).chain(b.stations.iter().copied()).collect();
            st.log("seat gets no line (out of rounds)", ids, HOME_FAR_ROUND, b.faults.clone());
            st.no_home_seats.insert(b.seat);
        }
        !exhausted.is_empty()
    }

    /// A seat's second-pass line is barred to the stations it reached, so the next plan tries the
    /// next way; a home line's seat gets none. A seat whose line that bars nothing new would get
    /// the same line again: it is out of ways, and gets no home or late line. Whether any seat's
    /// lines changed.
    fn bar_retried_homes(&mut self, home_bad: &[HomeBad]) -> bool {
        let st = &mut self.state;
        let retry: Vec<&HomeBad> = home_bad.iter().filter(|b| st.seat_home_rounds.get(&b.seat).copied().unwrap_or(0) < MAX_HOME_REPLANS).collect();
        let mut changed = false;
        for b in retry {
            *st.seat_home_rounds.entry(b.seat).or_insert(0) += 1;
            let ids: Vec<u32> = std::iter::once(b.seat).chain(b.stations.iter().copied()).collect();
            let what = if b.call { "seat call" } else if b.late { "late line" } else { "home line" };
            if st.bar_home(b) {
                st.log(what, ids, HOME_FAR_ROUND, b.faults.clone());
                changed = true;
            } else if st.no_home_seats.insert(b.seat) {
                st.log("seat gets no line (out of ways)", ids, HOME_FAR_ROUND, b.faults.clone());
                changed = true;
            }
        }
        changed
    }

    /// A provincial seat without rail while a place of its polity under 5,000 on its landmass ends
    /// a line: planned again with the seat joined first (largest first).
    fn join_passed_seats_first(&mut self, out: &[Route]) -> bool {
        let out_refs: Vec<&Route> = out.iter().collect();
        let st = &self.state;
        let passed = seats_passed_over(self.args.existing_pinned_rail_routes, &out_refs, st, self.args.ordered_settlements);
        let passed: Vec<u32> = passed.into_iter().filter(|id| !st.seats_first.contains(id)).collect();
        if passed.is_empty() || self.state.seat_rounds >= MAX_HOME_REPLANS {
            return false;
        }
        self.state.seat_rounds += 1;
        self.state.seats_first.extend(passed);
        true
    }

    /// A branch moved off a station that then stops short, or ends a line where none may end: that
    /// move is barred and the network planned again.
    fn bar_moved_branches(&mut self, out: &[Route]) -> bool {
        let moved = self.moved_branches_bad(out);
        let st = &mut self.state;
        let moved_bad: Vec<(u32, u32)> = moved.into_iter().filter(|&(e, t)| !st.late_banned.contains(&LateBan::To(e, t))).collect();
        if moved_bad.is_empty() || st.moved_rounds >= MAX_HOME_REPLANS {
            return false;
        }
        st.moved_rounds += 1;
        st.late_banned.extend(moved_bad.iter().map(|&(e, t)| LateBan::To(e, t)));
        let faults = moved_bad.iter().map(|&(e, t)| DrawnFault::StopShort(e, t)).collect();
        st.log("moved branch", Vec::new(), "moved branch stops short or ends where no line may", faults);
        true
    }

    /// Stations crowded on the drawn track: each line whose track crowds one, and without which
    /// every one of its stations keeps rail, is not laid. The lines are found one after another,
    /// each on the network without those found before it.
    fn bar_crowding_line(&mut self, out: &[Route]) -> bool {
        if self.state.crowd_rounds >= MAX_HOME_REPLANS {
            return false;
        }
        let mut left: Vec<&Route> = out.iter().collect();
        let mut any = false;
        while let Some((c, own)) = self.crowding_line(&left) {
            left.retain(|r| !own.contains(&route_pair(r)));
            let st = &mut self.state;
            st.crowding_lines.insert(c);
            st.log("main or bulk line", vec![c.0, c.1], "crowds a station on the drawn track", vec![DrawnFault::Stretch(c.0, c.1)]);
            any = true;
        }
        if any {
            self.state.crowd_rounds += 1;
        }
        any
    }

    /// A line end that stops short of a station on the drawn track: planned again with that end run
    /// on to it in a second try (held as a seat's late line, and checked on the drawn network after).
    fn run_on_short_ends(&mut self, out: &[Route]) -> bool {
        let all: Vec<&Route> = self.args.existing_pinned_rail_routes.iter().chain(out.iter()).collect();
        let unreachable: FxHashSet<(u32, u32)> = self.reports.report.iter().flat_map(|r| r.unreachable_ahead.iter().copied()).collect();
        let st = &mut self.state;
        let found = st.stop_short(self.args.state, &all, RAIL_PLAN_RULES.drawn_stop_short_cone_deg);
        let short_now: Vec<(u32, u32)> = found
            .into_iter()
            .filter(|f| !held_end(st, f) && !unreachable_end(f, &unreachable))
            .filter_map(|f| if let DrawnFault::StopShort(e, s) = f { Some((e, s)) } else { None })
            .collect();
        if short_now.is_empty() || st.run_on_rounds >= MAX_HOME_REPLANS {
            return false;
        }
        st.run_on_rounds += 1;
        st.run_on_first.extend(short_now);
        true
    }

    /// Main or bulk lines whose drawn geometry creates a far-round detour, an unfixable stop-short
    /// end, crowding, a winding (> 1.4x) stretch or a seat passed over are barred.
    fn bar_bad_main_line(&mut self, out: &[Route]) -> bool {
        if self.state.main_detour_rounds >= 2 * MAX_HOME_REPLANS {
            return false;
        }
        // Every line that breaks a rule, rule by rule in this order, each judged on the network
        // without the lines left out before it.
        let kinds = [MainLineCheck::FarRound, MainLineCheck::StopShort, MainLineCheck::Crowded, MainLineCheck::Winding, MainLineCheck::PassedSeat];
        let check = "far-round detour, stop-short end, or winding stretch on the drawn track";
        let mut left: Vec<&Route> = out.iter().collect();
        let mut any = false;
        for kind in kinds {
            any |= self.bar_main_lines(&mut left, kind, None, check);
        }
        if any {
            self.state.main_detour_rounds += 1;
        }
        any
    }

    /// Seats whose dropped spur a plan never joined another way, though a line passes within two
    /// cells: their spurs' first steps are freed. Returns whether any were.
    fn free_lost_seats(&mut self, out: &[Route], seats: &FxHashSet<u32>) -> bool {
        let now = self.served(out);
        let st = &self.state;
        let lost: Vec<u32> = st
            .steps_of
            .keys()
            .copied()
            .filter(|&id| seats.contains(&id) && !now.contains(&(id as i32)) && !st.exempt.contains(&id) && self.passed_beside(id, out))
            .collect();
        for &id in &lost {
            self.state.exempt.insert(id);
            for he in self.state.steps_of[&id].clone() {
                self.bar(he, false);
            }
        }
        !lost.is_empty()
    }
}
