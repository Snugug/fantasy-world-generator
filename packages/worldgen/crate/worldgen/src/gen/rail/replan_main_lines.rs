//! Finds the main or bulk line whose drawn track breaks a rule and can be left out with no rule
//! broken anew.

use super::plan_world::pair_key_of;
use super::drawn_readings::{DrawnFault, DrawnFaults};
use super::replan_checks::{bulk_line, lines_on, passed_seat_pairs, route_pair, seat_track, seats_passed_over, station_pairs, unreachable_end, without};
use super::replan_state::{LateBan, Replan, ReplanState};
use super::report::{RailLineKind, RailPlanReport};
use super::rules::RAIL_PLAN_RULES;
use crate::core::geo::{flat_line_meters, haversine_meters};
use crate::core::{AdministrativeTier, Route, Settlement, WorldState};
use crate::gen::rail_drawn_journeys::drawn_far_round_pairs_within;
use rustc_hash::{FxHashMap, FxHashSet};

/// The rule a main line's drawn track is read with.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MainLineCheck {
    FarRound,
    StopShort,
    Idle,
    Winding,
    Crowded,
    PassedSeat,
}

/// A line to leave out: its ends (`(a, b)`, a < b; a line laid as other ends is barred by those
/// too) and the faults leaving it out fixes.
#[derive(Clone, Debug)]
pub struct BadMainLine {
    pub ends: Vec<(u32, u32)>,
    pub faults: Vec<DrawnFault>,
}

/// The faults of the whole drawn network under the rule read.
enum Base<'i> {
    FarRound(DrawnFaults),
    StopShort(DrawnFaults),
    Crowded(DrawnFaults),
    /// Stretches over 1.4 times the straight way.
    Winding(FxHashSet<(u32, u32)>),
    PassedSeat(DrawnFaults),
    /// Stretches on no faster journey of two places that trade.
    Idle(&'i DrawnFaults),
}

/// What leaving a line out does: nothing for this rule, fixes every fault, or fixes some (scored).
enum Verdict {
    Skip,
    Take(Vec<DrawnFault>),
    Score(Vec<DrawnFault>, f64),
}

/// The search for a main line to leave out, and the readings of the whole network it keeps to.
struct MainLines<'s, 'a> {
    state: &'a WorldState,
    pinned: &'a [Route],
    ordered: &'a [&'a Settlement],
    st: &'s mut ReplanState<'a>,
    rep: &'s RailPlanReport,
    all: Vec<&'s Route>,
    seat_track: FxHashSet<(u32, u32)>,
    bulk_line: FxHashSet<u32>,
    lines_on: FxHashMap<(u32, u32), u32>,
    served_caps: Vec<i32>,
    cap_apart: DrawnFaults,
    bad_ends: DrawnFaults,
    passed_seats: FxHashSet<u32>,
}

/// The stretches `own` that are in `set`.
fn own_in(own: &[(u32, u32)], set: impl Fn(&(u32, u32)) -> bool) -> Vec<DrawnFault> {
    own.iter().filter(|k| set(k)).map(|&(a, b)| DrawnFault::Stretch(a, b)).collect()
}

/// The faults of `base` that `after` no longer has.
fn fixed_of(base: &DrawnFaults, after: &DrawnFaults) -> Vec<DrawnFault> {
    base.difference(after).copied().collect()
}

/// Fixes every fault (take it), some (scored by how many, then by later-laid line), or none.
fn verdict(fixed: Vec<DrawnFault>, base_len: usize, li: usize) -> Verdict {
    if fixed.is_empty() {
        Verdict::Skip
    } else if fixed.len() == base_len {
        Verdict::Take(fixed)
    } else {
        let score = fixed.len() as f64 * 1000.0 + li as f64;
        Verdict::Score(fixed, score)
    }
}

impl<'s, 'a> MainLines<'s, 'a> {
    /// The network's faults under rule `kind`; None where it has none.
    fn base<'i>(&mut self, kind: MainLineCheck, idle: Option<&'i DrawnFaults>) -> Option<Base<'i>> {
        let (state, all) = (self.state, &self.all);
        let base = match kind {
            MainLineCheck::FarRound => Base::FarRound(self.st.far_round(state, all)),
            MainLineCheck::StopShort => {
                let mut found = self.st.stop_short(state, all, RAIL_PLAN_RULES.drawn_stop_short_cone_deg);
                let unreachable: FxHashSet<(u32, u32)> = self.rep.unreachable_ahead.iter().copied().collect();
                let st = &*self.st;
                // Only ends a second try was already made for, or that no line can reach.
                found.retain(|f| held_end(st, f) || unreachable_end(f, &unreachable));
                Base::StopShort(found)
            }
            MainLineCheck::Crowded => {
                let seat_track = &self.seat_track;
                Base::Crowded(self.st.crowded(state, all, |r| seat_track.contains(&route_pair(r))))
            }
            MainLineCheck::Winding => Base::Winding(self.winding()),
            MainLineCheck::PassedSeat => Base::PassedSeat(passed_seat_pairs(all, self.st, self.ordered)),
            MainLineCheck::Idle => Base::Idle(idle?),
        };
        let empty = match &base {
            Base::FarRound(s) | Base::StopShort(s) | Base::Crowded(s) | Base::PassedSeat(s) => s.is_empty(),
            Base::Winding(s) => s.is_empty(),
            Base::Idle(s) => s.is_empty(),
        };
        (!empty).then_some(base)
    }

    /// Stretches whose drawn track is over 1.4 times the straight way between their ends.
    fn winding(&self) -> FxHashSet<(u32, u32)> {
        let r_m = self.state.meta.planet_radius_meters;
        let mut s = FxHashSet::default();
        for r in &self.all {
            let sa = self.st.by_id.get(&(r.from_settlement_id as u32));
            let sb = self.st.by_id.get(&(r.to_settlement_id as u32));
            let (Some(sa), Some(sb)) = (sa, sb) else { continue };
            let d = haversine_meters(sa.lon, sa.lat, sb.lon, sb.lat, r_m);
            if d > 1e-6 && r.length_meters.unwrap_or_else(|| flat_line_meters(&r.coordinates, r_m)) > 1.4 * d {
                s.insert(route_pair(r));
            }
        }
        s
    }

    /// The readings a removal must keep to: capitals with rail, capitals apart, bad ends, seats passed over.
    fn read_keeps(&mut self) {
        self.bulk_line = bulk_line(self.rep);
        self.lines_on = lines_on(self.rep.lines.iter().map(|l| l.station_ids.as_slice()));
        let cap_ids: FxHashSet<u32> =
            self.ordered.iter().filter(|s| s.administrative_tier == AdministrativeTier::Capital).map(|s| s.id).collect();
        for r in &self.all {
            for id in [r.from_settlement_id, r.to_settlement_id] {
                if cap_ids.contains(&(id as u32)) && !self.served_caps.contains(&id) {
                    self.served_caps.push(id);
                }
            }
        }
        self.cap_apart = self.st.capitals_apart(self.state, &self.all);
        self.bad_ends = self.st.bad_ends(self.state, &self.all, &self.bulk_line);
    }

    /// Whether the network `rest` strands no capital with rail, splits no bordering capitals,
    /// makes no new bad line end, and strands no provincial seat out of its fallback retries
    /// while a place under 5,000 ends a line.
    fn keeps(&self, rest: &[&Route]) -> bool {
        let served: FxHashSet<i32> = rest.iter().flat_map(|r| [r.from_settlement_id, r.to_settlement_id]).collect();
        let st = &*self.st;
        !self.served_caps.iter().any(|id| !served.contains(id))
            && !st.capitals_apart(self.state, rest).iter().any(|k| !self.cap_apart.contains(k))
            && !st.bad_ends(self.state, rest, &self.bulk_line).iter().any(|k| !self.bad_ends.contains(k))
            && !seats_passed_over(self.pinned, rest, st, self.ordered).iter().any(|id| !self.passed_seats.contains(id) && st.no_home_seats.contains(id))
    }

    /// The stretches of report line `li` no other line runs over, if it is a main or bulk line
    /// not barred already; with its ends.
    fn own_of(&self, li: usize) -> Option<(Vec<(u32, u32)>, Vec<(u32, u32)>)> {
        let l = &self.rep.lines[li];
        let ids = &l.station_ids;
        if (l.kind != RailLineKind::Main && l.kind != RailLineKind::Bulk) || ids.len() < 2 {
            return None;
        }
        let ends = pair_key_of(ids[0], ids[ids.len() - 1]);
        let line_ends: Vec<(u32, u32)> = match l.origin_ends {
            Some(o) if o != ends => vec![ends, o],
            _ => vec![ends],
        };
        if line_ends.iter().all(|k| self.st.crowding_lines.contains(k)) {
            return None;
        }
        let own: Vec<(u32, u32)> = station_pairs(ids).into_iter().filter(|k| self.lines_on.get(k).copied().unwrap_or(0) <= 1).collect();
        (!own.is_empty()).then_some((line_ends, own))
    }

    /// The far-round pairs of `rest`, if every one is in `base` (the reading stops at the first that is not).
    fn far_within(&mut self, rest: &[&Route], base: &DrawnFaults) -> Option<DrawnFaults> {
        let st = &mut *self.st;
        drawn_far_round_pairs_within(self.state, rest, &st.ports, &st.far_limits, Some(&mut st.drawn), base)
    }

    /// What leaving out line `li` (its own stretches `own`; the network without them `rest`) does under `base`.
    fn judge(&mut self, base: &Base<'_>, li: usize, own: &[(u32, u32)], rest: &[&Route]) -> Verdict {
        let state = self.state;
        match base {
            Base::FarRound(b) => match self.far_within(rest, b) {
                Some(after) => verdict(fixed_of(b, &after), b.len(), li),
                None => Verdict::Skip,
            },
            Base::StopShort(b) => {
                let after = self.st.stop_short(state, rest, RAIL_PLAN_RULES.drawn_stop_short_cone_deg);
                let fixed = fixed_of(b, &after);
                if fixed.is_empty() {
                    return Verdict::Skip;
                }
                // Strongly prefer barring the line that owns the stopping-short end station rather than the target station.
                let ids = &self.rep.lines[li].station_ids;
                let owns_end = fixed.iter().any(|f| matches!(f, DrawnFault::StopShort(e, _) if ids.contains(e)));
                let score = (if owns_end { 5000.0 } else { 0.0 }) + fixed.len() as f64 * 1000.0 + li as f64;
                Verdict::Score(fixed, score)
            }
            Base::Crowded(b) => {
                let seat_track = &self.seat_track;
                let after = self.st.crowded(state, rest, |r| seat_track.contains(&route_pair(r)));
                if after.iter().any(|k| !b.contains(k)) { Verdict::Skip } else { verdict(fixed_of(b, &after), b.len(), li) }
            }
            Base::PassedSeat(b) => {
                let after = passed_seat_pairs(rest, self.st, self.ordered);
                if after.iter().any(|k| !b.contains(k)) { Verdict::Skip } else { verdict(fixed_of(b, &after), b.len(), li) }
            }
            Base::Winding(b) => Verdict::Take(own_in(own, |k| b.contains(k))),
            Base::Idle(idle) => Verdict::Take(own_in(own, |&(a, b)| idle.contains(&DrawnFault::Stretch(a, b)))),
        }
    }

    /// The best line to leave out: the latest-laid that fixes every fault, else the one that fixes most.
    fn find(&mut self, base: &Base<'_>) -> Option<BadMainLine> {
        let mut best: Option<(Vec<(u32, u32)>, Vec<DrawnFault>, f64)> = None;
        // Prefer removing later-laid (lower-value) main/bulk lines first.
        for li in (0..self.rep.lines.len()).rev() {
            let Some((line_ends, own)) = self.own_of(li) else { continue };
            let relevant = match base {
                Base::Idle(idle) => own.iter().any(|&(a, b)| idle.contains(&DrawnFault::Stretch(a, b))),
                Base::Winding(b) => own.iter().any(|k| b.contains(k)),
                _ => true,
            };
            let rest = without(&self.all, |p| own.contains(p));
            if !relevant || !self.keeps(&rest) {
                continue;
            }
            match self.judge(base, li, &own, &rest) {
                Verdict::Skip => {}
                Verdict::Take(faults) => return Some(BadMainLine { ends: line_ends, faults }),
                Verdict::Score(faults, score) => {
                    if best.as_ref().is_none_or(|b| score > b.2) {
                        best = Some((line_ends, faults, score));
                    }
                }
            }
        }
        best.map(|(ends, faults, _)| BadMainLine { ends, faults })
    }

    /// Ring detour fallback: when two parallel main/bulk lines through the same non-seat station
    /// both carry a far-round pair (so removing just one leaves the other), every main/bulk line
    /// touching that station is left out, where that fixes faults and breaks no rule anew.
    fn ring_fallback(&mut self, base_far: &DrawnFaults) -> Option<BadMainLine> {
        let seat = |s: &&Settlement| s.administrative_tier == AdministrativeTier::Capital || s.administrative_tier == AdministrativeTier::Provincial;
        let mut non_seats: Vec<u32> = Vec::new();
        for &f in base_far {
            let DrawnFault::FarRound(a, b) = f else { continue };
            for id in [a, b] {
                if self.st.by_id.get(&id).is_some_and(|s| !seat(s)) && !non_seats.contains(&id) {
                    non_seats.push(id);
                }
            }
        }
        for sid in non_seats {
            let main = |l: &&super::report::ReportLine| l.kind == RailLineKind::Main || l.kind == RailLineKind::Bulk;
            let touch: Vec<&super::report::ReportLine> =
                self.rep.lines.iter().filter(main).filter(|l| l.station_ids.len() >= 2 && l.station_ids.contains(&sid)).collect();
            if touch.len() < 2 {
                continue;
            }
            let mut ends_list: Vec<(u32, u32)> = Vec::new();
            let mut own: FxHashSet<(u32, u32)> = FxHashSet::default();
            for l in &touch {
                let ids = &l.station_ids;
                let e = pair_key_of(ids[0], ids[ids.len() - 1]);
                if !self.st.crowding_lines.contains(&e) && !ends_list.contains(&e) {
                    ends_list.push(e);
                }
                own.extend(super::replan_checks::stretches(ids).filter(|key| self.lines_on.get(key).copied().unwrap_or(0) <= 1));
            }
            if ends_list.is_empty() || own.is_empty() {
                continue;
            }
            let rest = without(&self.all, |p| own.contains(p));
            if !self.keeps(&rest) {
                continue;
            }
            let Some(after) = self.far_within(&rest, base_far) else { continue };
            let fixed = fixed_of(base_far, &after);
            if !fixed.is_empty() {
                return Some(BadMainLine { ends: ends_list, faults: fixed });
            }
        }
        None
    }
}

impl<'a> Replan<'a> {
    /// The ends of a main or bulk line whose drawn geometry breaks rule `kind` (a far-round
    /// detour, an unfixable stop-short end, an idle stretch of `idle_stretches`, a winding
    /// stretch, crowding, a seat passed over) and whose removal breaks no rule anew, if any.
    pub fn bad_main_line(&mut self, routes: &[&Route], kind: MainLineCheck, idle_stretches: Option<&DrawnFaults>) -> Option<BadMainLine> {
        let (state, pinned, ordered) = (self.args.state, self.args.existing_pinned_rail_routes, self.args.ordered_settlements);
        let rep = self.reports.report.as_ref()?;
        let passed_seats: FxHashSet<u32> = seats_passed_over(pinned, routes, &self.state, ordered).into_iter().collect();
        let mut ml = MainLines {
            state,
            pinned,
            ordered,
            st: &mut self.state,
            rep,
            all: pinned.iter().chain(routes.iter().copied()).collect(),
            seat_track: if kind == MainLineCheck::Crowded { seat_track(rep) } else { FxHashSet::default() },
            bulk_line: FxHashSet::default(),
            lines_on: FxHashMap::default(),
            served_caps: Vec::new(),
            cap_apart: DrawnFaults::new(),
            bad_ends: DrawnFaults::new(),
            passed_seats,
        };
        let base = ml.base(kind, idle_stretches)?;
        ml.read_keeps();
        if let Some(found) = ml.find(&base) {
            return Some(found);
        }
        match &base {
            Base::FarRound(b) => ml.ring_fallback(b),
            _ => None,
        }
    }
}

impl Replan<'_> {
    /// Leaves out every main or bulk line that breaks rule `kind`, each found on the network
    /// `left` without the lines left out before it (so a later one is judged with the earlier
    /// ones gone, and none is left out for a fault an earlier one fixed); logged under `check`.
    /// Whether any was.
    pub fn bar_main_lines(&mut self, left: &mut Vec<&Route>, kind: MainLineCheck, idle: Option<&DrawnFaults>, check: &str) -> bool {
        let mut any = false;
        while let Some(line) = self.bad_main_line(left, kind, idle) {
            let own = self.reports.report.as_ref().map(|rep| own_stretches(rep, &line.ends)).unwrap_or_default();
            left.retain(|r| !own.contains(&route_pair(r)));
            self.state.bar_main_line(line, check);
            any = true;
        }
        any
    }
}

/// The stretches of the main or bulk lines with ends among `ends` that no other line runs over.
fn own_stretches(rep: &RailPlanReport, ends: &[(u32, u32)]) -> FxHashSet<(u32, u32)> {
    let on = lines_on(rep.lines.iter().map(|l| l.station_ids.as_slice()));
    let main = |l: &&super::report::ReportLine| (l.kind == RailLineKind::Main || l.kind == RailLineKind::Bulk) && l.station_ids.len() >= 2;
    let barred = |l: &&super::report::ReportLine| {
        let ids = &l.station_ids;
        ends.contains(&pair_key_of(ids[0], ids[ids.len() - 1])) || l.origin_ends.is_some_and(|o| ends.contains(&o))
    };
    rep.lines.iter().filter(main).filter(barred).flat_map(|l| station_pairs(&l.station_ids)).filter(|k| on.get(k).copied().unwrap_or(0) <= 1).collect()
}

/// Whether `f` is a stop-short end a second try was already made for (run on, or barred to it).
pub fn held_end(st: &ReplanState<'_>, f: &DrawnFault) -> bool {
    matches!(*f, DrawnFault::StopShort(e, s) if st.run_on_first.contains(&(e, s)) || st.late_banned.contains(&LateBan::To(e, s)))
}
