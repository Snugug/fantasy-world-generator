//! Port of packages/generator/src/rail/replan-main-lines.ts.
//!
//! Finds the main or bulk line whose drawn track breaks a rule and can be left out with no rule
//! broken anew. (No state of its own: `badMainLine` is a method of [`Replan`].)

use super::replan_checks::{lines_on, pair_of, pair_str, route_pair, station_pairs};
use super::replan_state::Replan;
use super::report::RailLineKind;
use super::rules::{DENSITY_KM, DENSITY_LIMIT, RAIL_PLAN_RULES};
use crate::core::{AdministrativeTier, Route, Settlement};
use crate::gen::det_geo::haversine_meters;
use crate::gen::rail_drawn_journeys::{
    drawn_bad_ends, drawn_capitals_apart, drawn_crowded, drawn_far_round_pairs, drawn_far_round_pairs_within, drawn_stop_short_ends,
};
use fmg_js::collections::{js_map, js_set};
use fmg_js::{JsMap, JsSet};
use rustc_hash::FxHashSet;

/// `replanMainLines(args, statePart, checksPart)`: no state of its own.
#[derive(Default)]
pub struct ReplanMainLines;

/// The rule `badMainLine` reads the drawn track with.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MainLineCheck {
    FarRound,
    StopShort,
    Idle,
    Winding,
    Crowded,
    PassedSeat,
}

/// `{ ends, faults }`: `ends` as `a:b` pairs (a < b; a line's `originEnds` is taken as written).
#[derive(Clone, Debug)]
pub struct BadMainLine {
    pub ends: Vec<(u32, u32)>,
    pub faults: Vec<String>,
}

/// `Number(k.split(sep)[0])`, `Number(k.split(sep)[1])` of a two-id key, if both are ids.
pub fn split_pair(k: &str, sep: char) -> Option<(u32, u32)> {
    let mut it = k.split(sep);
    let a = it.next()?.parse::<u32>().ok()?;
    let b = it.next()?.parse::<u32>().ok()?;
    if it.next().is_some() {
        return None;
    }
    Some((a, b))
}

impl<'a> Replan<'a> {
    /// `badMainLine(routes, kind, idleStretches?)`: `a:b` ends of a main or bulk line whose drawn
    /// geometry creates a far-round detour, an unfixable stop-short end, an idle stretch, or a winding
    /// (> 1.4x) stretch, and whose removal does not strand a capital or split bordering capitals, if any.
    pub fn bad_main_line(
        &mut self,
        routes: &[Route],
        kind: MainLineCheck,
        idle_stretches: Option<&JsSet<String>>,
    ) -> Option<BadMainLine> {
        let state = self.args.state;
        let pinned = self.args.existing_pinned_rail_routes;
        let r_m = state.meta.planet_radius_meters;
        let rep = self.reports.report.as_ref()?;
        let all: Vec<&Route> = pinned.iter().chain(routes.iter()).collect();
        // (`seatsPassedOverIn` reads the state part immutably; it is called through `self` before the
        // mutable borrow of the drawn readings below and again inside the loop on `this`.)
        let base_passed_seats: FxHashSet<u32> = {
            let rs: Vec<&Route> = routes.iter().collect();
            self.seats_passed_over_in(&rs).into_iter().collect()
        };
        let st = &mut self.state;
        let mut seat_track: FxHashSet<(u32, u32)> = FxHashSet::default();
        if kind == MainLineCheck::Crowded {
            for l in &rep.lines {
                if l.kind == RailLineKind::Home || l.kind == RailLineKind::Late {
                    for k in 1..l.station_ids.len() {
                        seat_track.insert(pair_of(l.station_ids[k - 1], l.station_ids[k]));
                    }
                }
            }
        }
        let skip_crowd = |r: &Route| -> bool { seat_track.contains(&route_pair(r)) };
        let base_far = if kind == MainLineCheck::FarRound {
            Some(drawn_far_round_pairs(state, &all, &st.ports, &st.far_limits, Some(&mut st.drawn)))
        } else {
            None
        };
        let base_short = if kind == MainLineCheck::StopShort {
            let unreachable: Vec<&str> = rep.unreachable_ahead.iter().flatten().map(|s| s.as_str()).collect();
            let mut s: JsSet<String> = js_set();
            for k in drawn_stop_short_ends(
                state,
                &all,
                RAIL_PLAN_RULES.far_km,
                RAIL_PLAN_RULES.far_detour,
                RAIL_PLAN_RULES.drawn_stop_short_cone_deg,
                Some(&mut st.drawn),
            ) {
                if split_pair(&k, '>').is_some_and(|p| st.run_on_first.contains(&p))
                    || st.late_banned.contains(&k)
                    || unreachable.contains(&k.as_str())
                {
                    s.insert(k);
                }
            }
            Some(s)
        } else {
            None
        };
        let base_crowded = if kind == MainLineCheck::Crowded {
            Some(drawn_crowded(state, &all, DENSITY_KM, DENSITY_LIMIT, skip_crowd, Some(&mut st.drawn)))
        } else {
            None
        };
        let coords_meters = |r: &Route| -> f64 {
            if let Some(m) = r.length_meters {
                return m;
            }
            let c = &r.coordinates;
            let mut m = 0.0;
            let mut i = 2;
            while i < c.len() {
                m += haversine_meters(c[i - 2] as f64, c[i - 1] as f64, c[i] as f64, c[i + 1] as f64, r_m);
                i += 2;
            }
            m
        };
        let base_winding: Option<FxHashSet<(u32, u32)>> = if kind == MainLineCheck::Winding {
            let mut s = FxHashSet::default();
            for r in &all {
                let sa = st.by_id.get(&(r.from_settlement_id as u32));
                let sb = st.by_id.get(&(r.to_settlement_id as u32));
                let (Some(sa), Some(sb)) = (sa, sb) else { continue };
                let d = haversine_meters(sa.lon, sa.lat, sb.lon, sb.lat, r_m);
                if d > 1e-6 && coords_meters(r) > 1.4 * d {
                    s.insert(route_pair(r));
                }
            }
            Some(s)
        } else {
            None
        };
        let by_id = &st.by_id;
        let land_of = &st.land_of;
        let ordered = self.args.ordered_settlements;
        let passed_seat_pairs_of = |rs: &[&Route]| -> JsSet<String> {
            let mut tr: JsMap<i32, u32> = js_map();
            for r in rs {
                for id in [r.from_settlement_id, r.to_settlement_id] {
                    *tr.entry(id).or_insert(0) += 1;
                }
            }
            let small_ends: Vec<&Settlement> = tr
                .iter()
                .filter(|(id, n)| **n == 1 && by_id[&(**id as u32)].population < 5_000.0)
                .map(|(id, _)| by_id[&(*id as u32)])
                .collect();
            let mut out_set: JsSet<String> = js_set();
            for x in ordered.iter() {
                if (x.administrative_tier != AdministrativeTier::Capital
                    && x.administrative_tier != AdministrativeTier::Provincial)
                    || tr.contains_key(&(x.id as i32))
                {
                    continue;
                }
                for t in &small_ends {
                    if t.polity_id == x.polity_id && land_of[t.cell_id as usize] == land_of[x.cell_id as usize] {
                        out_set.insert(format!("{}:{}", t.id, x.id));
                    }
                }
            }
            out_set
        };
        let base_passed_pairs = if kind == MainLineCheck::PassedSeat { Some(passed_seat_pairs_of(&all)) } else { None };
        if base_far.as_ref().is_some_and(|s| s.is_empty()) {
            return None;
        }
        if base_short.as_ref().is_some_and(|s| s.is_empty()) {
            return None;
        }
        if base_crowded.as_ref().is_some_and(|s| s.is_empty()) {
            return None;
        }
        if base_winding.as_ref().is_some_and(|s| s.is_empty()) {
            return None;
        }
        if base_passed_pairs.as_ref().is_some_and(|s| s.is_empty()) {
            return None;
        }
        if kind == MainLineCheck::Idle && idle_stretches.is_none_or(|s| s.is_empty()) {
            return None;
        }

        let mut bulk_line: JsSet<u32> = js_set();
        for &id in &rep.bulk_station_ids {
            bulk_line.insert(id);
        }
        let lines_on = lines_on(rep.lines.iter().map(|l| l.station_ids.as_slice()));
        let cap_ids: FxHashSet<u32> = ordered
            .iter()
            .filter(|s| s.administrative_tier == AdministrativeTier::Capital)
            .map(|s| s.id)
            .collect();
        let mut served_caps: Vec<i32> = Vec::new();
        for r in &all {
            for id in [r.from_settlement_id, r.to_settlement_id] {
                if cap_ids.contains(&(id as u32)) && !served_caps.contains(&id) {
                    served_caps.push(id);
                }
            }
        }
        let base_cap_apart = drawn_capitals_apart(state, &all, &st.borders, land_of);
        let base_bad_ends = drawn_bad_ends(state, &all, &st.ports, &st.exporters, &bulk_line);
        // `seatsPassedOverIn(rs)` for `rs` already holding the pinned routes: the TS puts them in again.
        let seats_passed_over_in = |rs: &[&Route]| -> Vec<u32> {
            let mut tracks: JsMap<i32, u32> = js_map();
            for r in pinned.iter().chain(rs.iter().copied()) {
                for id in [r.from_settlement_id, r.to_settlement_id] {
                    *tracks.entry(id).or_insert(0) += 1;
                }
            }
            let ends: Vec<&Settlement> = tracks
                .iter()
                .filter(|(id, n)| **n == 1 && by_id[&(**id as u32)].population < 5_000.0)
                .map(|(id, _)| by_id[&(*id as u32)])
                .collect();
            ordered
                .iter()
                .filter(|x| x.administrative_tier == AdministrativeTier::Provincial && !tracks.contains_key(&(x.id as i32)))
                .filter(|x| {
                    ends.iter().any(|t| t.polity_id == x.polity_id && land_of[t.cell_id as usize] == land_of[x.cell_id as usize])
                })
                .map(|x| x.id)
                .collect()
        };
        let no_home_seats = &st.no_home_seats;
        let crowding_lines = &st.crowding_lines;
        let ports = &st.ports;
        let exporters = &st.exporters;
        let borders = &st.borders;
        let far_limits = &st.far_limits;
        let drawn = &mut st.drawn;
        let served_of = |rest: &[&Route]| -> FxHashSet<i32> {
            let mut s = FxHashSet::default();
            for r in rest {
                s.insert(r.from_settlement_id);
                s.insert(r.to_settlement_id);
            }
            s
        };

        let mut best: Option<(Vec<(u32, u32)>, Vec<String>, f64)> = None;
        // Prefer removing later-laid (lower-value) main/bulk lines first.
        for li in (0..rep.lines.len()).rev() {
            let l = &rep.lines[li];
            if l.kind != RailLineKind::Main && l.kind != RailLineKind::Bulk {
                continue;
            }
            if l.station_ids.len() < 2 {
                continue;
            }
            let ids = &l.station_ids;
            let ends = pair_of(ids[0], ids[ids.len() - 1]);
            let ends_str = pair_str(ends);
            let line_ends: Vec<(u32, u32)> = match l.origin_ends.as_deref() {
                Some(o) if !o.is_empty() && o != ends_str => {
                    vec![ends, split_pair(o, ':').expect("originEnds is `a:b`")]
                }
                _ => vec![ends],
            };
            if line_ends.iter().all(|k| crowding_lines.contains(k)) {
                continue;
            }
            let mut own: Vec<(u32, u32)> = Vec::new();
            for key in station_pairs(ids) {
                if lines_on.get(&key).copied().unwrap_or(0) <= 1 {
                    own.push(key);
                }
            }
            if own.is_empty() {
                continue;
            }
            if kind == MainLineCheck::Idle && !own.iter().any(|&k| idle_stretches.unwrap().contains(&pair_str(k))) {
                continue;
            }
            if kind == MainLineCheck::Winding && !own.iter().any(|k| base_winding.as_ref().unwrap().contains(k)) {
                continue;
            }
            let rest: Vec<&Route> = all.iter().copied().filter(|r| !own.contains(&route_pair(r))).collect();
            let rest_served = served_of(&rest);
            // Never strand a capital that has rail.
            if served_caps.iter().any(|id| !rest_served.contains(id)) {
                continue;
            }
            // Never split bordering capitals that are currently joined.
            let after_cap_apart = drawn_capitals_apart(state, &rest, borders, land_of);
            if after_cap_apart.iter().any(|k| !base_cap_apart.contains(k)) {
                continue;
            }
            // Never introduce a new bad line end.
            let after_bad_ends = drawn_bad_ends(state, &rest, ports, exporters, &bulk_line);
            if after_bad_ends.iter().any(|k| !base_bad_ends.contains(k)) {
                continue;
            }
            // Never strand a provincial seat that already exhausted its fallback retries while a <5,000 town ends a line.
            if seats_passed_over_in(&rest).iter().any(|id| !base_passed_seats.contains(id) && no_home_seats.contains(id)) {
                continue;
            }

            match kind {
                MainLineCheck::FarRound => {
                    let base_far = base_far.as_ref().unwrap();
                    // (A pair outside `base_far` skips the line: the reading stops at the first.)
                    let Some(after_far) = drawn_far_round_pairs_within(state, &rest, ports, far_limits, Some(&mut *drawn), base_far)
                    else {
                        continue;
                    };
                    let fixed: Vec<String> = base_far.iter().filter(|k| !after_far.contains(*k)).cloned().collect();
                    if fixed.is_empty() {
                        continue;
                    }
                    if fixed.len() == base_far.len() {
                        return Some(BadMainLine { ends: line_ends, faults: fixed });
                    }
                    // Prefer removing the line that fixes the most detours, breaking ties by later-laid line.
                    let score = fixed.len() as f64 * 1000.0 + li as f64;
                    if best.as_ref().is_none_or(|b| score > b.2) {
                        best = Some((line_ends, fixed, score));
                    }
                }
                MainLineCheck::StopShort => {
                    let base_short = base_short.as_ref().unwrap();
                    let after_short = drawn_stop_short_ends(
                        state,
                        &rest,
                        RAIL_PLAN_RULES.far_km,
                        RAIL_PLAN_RULES.far_detour,
                        RAIL_PLAN_RULES.drawn_stop_short_cone_deg,
                        Some(&mut *drawn),
                    );
                    let fixed: Vec<String> = base_short.iter().filter(|k| !after_short.contains(*k)).cloned().collect();
                    if fixed.is_empty() {
                        continue;
                    }
                    // Strongly prefer barring the line that owns the stopping-short end station rather than the target station.
                    let owns_end = fixed.iter().any(|k| {
                        let first = k.split('>').next().unwrap_or("");
                        first.parse::<u32>().is_ok_and(|n| ids.contains(&n))
                    });
                    let score = (if owns_end { 5000.0 } else { 0.0 }) + fixed.len() as f64 * 1000.0 + li as f64;
                    if best.as_ref().is_none_or(|b| score > b.2) {
                        best = Some((line_ends, fixed, score));
                    }
                }
                MainLineCheck::Crowded => {
                    let base_crowded = base_crowded.as_ref().unwrap();
                    let after_crowded =
                        drawn_crowded(state, &rest, DENSITY_KM, DENSITY_LIMIT, skip_crowd, Some(&mut *drawn));
                    if after_crowded.iter().any(|k| !base_crowded.contains(k)) {
                        continue;
                    }
                    let fixed: Vec<String> =
                        base_crowded.iter().filter(|k| !after_crowded.contains(*k)).cloned().collect();
                    if fixed.is_empty() {
                        continue;
                    }
                    if fixed.len() == base_crowded.len() {
                        return Some(BadMainLine { ends: line_ends, faults: fixed });
                    }
                    let score = fixed.len() as f64 * 1000.0 + li as f64;
                    if best.as_ref().is_none_or(|b| score > b.2) {
                        best = Some((line_ends, fixed, score));
                    }
                }
                MainLineCheck::Winding => {
                    let bw = base_winding.as_ref().unwrap();
                    let fixed: Vec<String> = own.iter().filter(|k| bw.contains(*k)).map(|&k| pair_str(k)).collect();
                    return Some(BadMainLine { ends: line_ends, faults: fixed });
                }
                MainLineCheck::PassedSeat => {
                    let base_passed = base_passed_pairs.as_ref().unwrap();
                    let after_passed = passed_seat_pairs_of(&rest);
                    if after_passed.iter().any(|k| !base_passed.contains(k)) {
                        continue;
                    }
                    let fixed: Vec<String> = base_passed.iter().filter(|k| !after_passed.contains(*k)).cloned().collect();
                    if fixed.is_empty() {
                        continue;
                    }
                    if fixed.len() == base_passed.len() {
                        return Some(BadMainLine { ends: line_ends, faults: fixed });
                    }
                    let score = fixed.len() as f64 * 1000.0 + li as f64;
                    if best.as_ref().is_none_or(|b| score > b.2) {
                        best = Some((line_ends, fixed, score));
                    }
                }
                MainLineCheck::Idle => {
                    let idle = idle_stretches.unwrap();
                    let fixed: Vec<String> =
                        own.iter().map(|&k| pair_str(k)).filter(|k| idle.contains(k)).collect();
                    return Some(BadMainLine { ends: line_ends, faults: fixed });
                }
            }
        }
        if let Some((ends, faults, _)) = best {
            return Some(BadMainLine { ends, faults });
        }
        // Ring detour fallback: when two parallel main/bulk lines through the same non-seat station
        // both carry a far-round pair (so removing just one leaves the other), verify that removing
        // all main/bulk lines touching that non-seat station strictly fixes faults with zero regressions.
        if kind == MainLineCheck::FarRound {
            if let Some(base_far) = base_far.as_ref() {
                let mut non_seats: JsSet<u32> = js_set();
                for k in base_far.iter() {
                    for part in k.split('~') {
                        let Ok(id) = part.parse::<u32>() else { continue };
                        if let Some(s) = by_id.get(&id) {
                            if s.administrative_tier != AdministrativeTier::Capital
                                && s.administrative_tier != AdministrativeTier::Provincial
                            {
                                non_seats.insert(id);
                            }
                        }
                    }
                }
                for &sid in non_seats.iter() {
                    let touch: Vec<&super::report::ReportLine> = rep
                        .lines
                        .iter()
                        .filter(|l| {
                            (l.kind == RailLineKind::Main || l.kind == RailLineKind::Bulk)
                                && l.station_ids.len() >= 2
                                && l.station_ids.contains(&sid)
                        })
                        .collect();
                    if touch.len() < 2 {
                        continue;
                    }
                    let mut ends_list: Vec<(u32, u32)> = Vec::new();
                    let mut own: FxHashSet<(u32, u32)> = FxHashSet::default();
                    for l in &touch {
                        let ids = &l.station_ids;
                        let e = pair_of(ids[0], ids[ids.len() - 1]);
                        if !crowding_lines.contains(&e) && !ends_list.contains(&e) {
                            ends_list.push(e);
                        }
                        for k in 1..ids.len() {
                            let key = pair_of(ids[k - 1], ids[k]);
                            if lines_on.get(&key).copied().unwrap_or(0) <= 1 {
                                own.insert(key);
                            }
                        }
                    }
                    if ends_list.is_empty() || own.is_empty() {
                        continue;
                    }
                    let rest: Vec<&Route> = all.iter().copied().filter(|r| !own.contains(&route_pair(r))).collect();
                    let rest_served = served_of(&rest);
                    if served_caps.iter().any(|id| !rest_served.contains(id)) {
                        continue;
                    }
                    if drawn_capitals_apart(state, &rest, borders, land_of).iter().any(|k| !base_cap_apart.contains(k)) {
                        continue;
                    }
                    if drawn_bad_ends(state, &rest, ports, exporters, &bulk_line).iter().any(|k| !base_bad_ends.contains(k)) {
                        continue;
                    }
                    if seats_passed_over_in(&rest).iter().any(|id| !base_passed_seats.contains(id) && no_home_seats.contains(id)) {
                        continue;
                    }
                    // (A pair outside `base_far` skips the line: the reading stops at the first.)
                    let Some(after_far) = drawn_far_round_pairs_within(state, &rest, ports, far_limits, Some(&mut *drawn), base_far)
                    else {
                        continue;
                    };
                    let fixed: Vec<String> = base_far.iter().filter(|k| !after_far.contains(*k)).cloned().collect();
                    if !fixed.is_empty() {
                        return Some(BadMainLine { ends: ends_list, faults: fixed });
                    }
                }
            }
        }
        None
    }
}
