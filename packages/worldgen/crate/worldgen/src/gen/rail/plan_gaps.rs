//! Port of packages/generator/src/rail/plan-gaps.ts.
//!
//! Links laid across gaps: stations near each other and far apart by rail.

use std::f64::consts::PI;
use std::marker::PhantomData;

use rustc_hash::{FxHashMap, FxHashSet};

use crate::core::{AdministrativeTier, Settlement};
use crate::gen::det_math::det_cos;
use crate::gen::min_heap::MinHeap;
use crate::gen::rail::dry_land::edge_key;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_calls::{is_calling_place, is_seat};
use crate::gen::rail::plan_legs::dot;
use crate::gen::rail::plan_route_line::RouteLineOpts;
use crate::gen::rail::plan_world::pair_key_of;
use crate::gen::rail::report::{RailLineKind, RunOn, SkippedLine};
use crate::gen::rail::rules::{HOME_DETOUR, RAIL_PLAN_RULES};
use crate::gen::rail::services_rules::THROUGH_RUNNING_MAX_TURN_DEG;
use fmg_js::{JsMap, JsSet};

/// A key of `roundabout`'s set: `${min}~${max}` (a pair far round by rail) or `${c}>${o}` (an end
/// stopping short, pointed at a station it is far round from). Cells.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum RoundaboutKey {
    FarRound(u32, u32),
    StopsShort(u32, u32),
}

/// `planGaps`'s part: `{ homeLines, roundabout }` (roundabout is `Plan::roundabout`).
#[derive(Default)]
pub struct PlanGaps<'a> {
    /// Home lines laid here (by `LinePath::uid`): not taken up as the end of a sharp meeting.
    pub home_lines: FxHashSet<u32>,
    _p: PhantomData<&'a ()>,
}

impl<'a> Plan<'a> {
    /// `turns(u)` of roundabout, and plan-relay's / plan-emit's interchange test on a station cell:
    /// a capital or a major place (passengers change there).
    pub fn is_interchange_cell(&self, u: u32) -> bool {
        let st = self.world.settlement_by_cell[&u];
        st.administrative_tier == AdministrativeTier::Capital
            || (st.population >= RAIL_PLAN_RULES.major_population
                && (st.administrative_tier == AdministrativeTier::Provincial || self.args.water_port_ids.contains(&st.id)))
    }

    /// `roundabout(paths, at)`: ways the network of `paths` leaves stations `at` (cells) badly off by rail.
    pub fn roundabout(&self, paths: &[&[u32]], at: &[u32]) -> FxHashSet<RoundaboutKey> {
        let rules = &RAIL_PLAN_RULES;
        let mut adj: JsMap<u32, Vec<(u32, f64, u32)>> = JsMap::default();
        let mut first_out: FxHashMap<(u32, u32), u32> = FxHashMap::default();
        for p in paths {
            for (lo, hi) in self.world.split_ranges_at_stations(p) {
                let seg = &p[lo..=hi];
                let u = seg[0];
                let v = seg[seg.len() - 1];
                if u == v {
                    continue;
                }
                let m = self.path_meters(seg);
                adj.entry(u).or_default().push((v, m, seg[seg.len() - 2]));
                adj.entry(v).or_default().push((u, m, seg[1]));
                first_out.insert((u, v), seg[1]);
                first_out.insert((v, u), seg[seg.len() - 2]);
            }
        }
        let mut out: FxHashSet<RoundaboutKey> = FxHashSet::default();
        let cone_cos = det_cos((rules.stop_short_cone_deg * PI) / 180.0);
        for &c in at {
            // Journeys without reversing: a state is a station and the cell the train came in by.
            let mut by: FxHashMap<u32, f64> = FxHashMap::default();
            by.insert(c, 0.0);
            let mut seen: FxHashMap<(u32, u32), f64> = FxHashMap::default();
            let mut heap = MinHeap::new();
            let mut states: Vec<(u32, u32, f64)> = Vec::new();
            let mut push = |by: &mut FxHashMap<u32, f64>, heap: &mut MinHeap, u: u32, in_cell: u32, m: f64| {
                if *seen.get(&(u, in_cell)).unwrap_or(&f64::INFINITY) <= m {
                    return;
                }
                seen.insert((u, in_cell), m);
                states.push((u, in_cell, m));
                heap.push((states.len() - 1) as u32, m);
                if m < *by.get(&u).unwrap_or(&f64::INFINITY) {
                    by.insert(u, m);
                }
            };
            if let Some(list) = adj.get(&c) {
                for &(v, m, in_v) in list {
                    push(&mut by, &mut heap, v, in_v, m);
                }
            }
            // `push` borrows `seen`/`states`; the loop reads them through it, so it is inlined below.
            drop(push);
            while let Some((id, _)) = heap.pop() {
                let (u, in_cell, mu) = states[id as usize];
                if seen[&(u, in_cell)] < mu || mu > rules.far_km * 1000.0 * rules.far_detour {
                    continue;
                }
                let back = self.dir_of(u, in_cell);
                let Some(list) = adj.get(&u) else { continue };
                for &(v, m, in_v) in list {
                    let first = first_out[&(u, v)];
                    if first == in_cell {
                        continue;
                    }
                    if !self.is_interchange_cell(u) && dot(back, self.dir_of(u, first)) > 0.0 {
                        continue;
                    }
                    let mm = mu + m;
                    if *seen.get(&(v, in_v)).unwrap_or(&f64::INFINITY) <= mm {
                        continue;
                    }
                    seen.insert((v, in_v), mm);
                    states.push((v, in_v, mm));
                    heap.push((states.len() - 1) as u32, mm);
                    if mm < *by.get(&v).unwrap_or(&f64::INFINITY) {
                        by.insert(v, mm);
                    }
                }
            }
            let me = self.world.settlement_by_cell[&c];
            let tracks: &[(u32, f64, u32)] = adj.get(&c).map_or(&[], |v| v.as_slice());
            let ahead = if tracks.len() == 1 { Some(self.dir_of(tracks[0].2, c)) } else { None };
            // Only journeys between places a line calls at (a seat, or a town of callPopulation or more).
            if !is_calling_place(me) {
                continue;
            }
            for &o in adj.keys() {
                if o == c || !is_calling_place(self.world.settlement_by_cell[&o]) {
                    continue;
                }
                let d = self.world.dist(me, self.world.settlement_by_cell[&o]);
                if d >= rules.far_km * 1000.0 {
                    continue;
                }
                // A pair no train links without reversing is not a journey one makes round.
                let Some(&m) = by.get(&o) else { continue };
                if (d < rules.neighbour_km * 1000.0 && m > rules.neighbour_detour * d) || m > rules.far_detour * d {
                    out.insert(RoundaboutKey::FarRound(c.min(o), c.max(o)));
                    if let Some(ahead) = ahead {
                        if dot(ahead, self.dir_of(c, o)) >= cone_cos {
                            out.insert(RoundaboutKey::StopsShort(c, o));
                        }
                    }
                }
            }
        }
        out
    }

    /// `railFrom(from)` of the home lines: metres by rail from `from` to every station joined to it.
    fn home_rail_from(&self, from: u32) -> JsMap<u32, f64> {
        let mut by: JsMap<u32, f64> = JsMap::default();
        by.insert(from, 0.0);
        let mut heap = MinHeap::new();
        heap.push(from, 0.0);
        while let Some((u, _)) = heap.pop() {
            let mu = by[&u];
            for v in self.joined_stations(u) {
                let m = mu + self.path_meters(self.world.chain_of(u, v).expect("joined stations have a chain"));
                if m < *by.get(&v).unwrap_or(&f64::INFINITY) {
                    by.insert(v, m);
                    heap.push(v, m);
                }
            }
        }
        by
    }

    /// `planGaps(...)`.
    pub fn plan_gaps(&mut self) {
        let rules = &RAIL_PLAN_RULES;
        let existing = self.args.existing_pinned_rail_routes;
        let mut home_lines: FxHashSet<u32> = FxHashSet::default();
        // ---- Home lines: a seat's rail journey to its capital is at most HOME_DETOUR times the
        // straight line; where it is more, a line is laid from the seat to a station joined to the
        // capital that shortens that journey most.
        {
            let carry_cos = -det_cos((THROUGH_RUNNING_MAX_TURN_DEG * PI) / 180.0);
            let mut caps: Vec<&'a Settlement> = self.world.capitals.clone();
            fmg_js::sort::sort_by(&mut caps, |a, b| a.id as f64 - b.id as f64);
            for cap in caps {
                if !self.world.stations.contains(&cap.id) {
                    continue;
                }
                let land = self.world.land_comp[cap.cell_id as usize];
                let mut seats: Vec<&'a Settlement> = self
                    .world
                    .stationable
                    .iter()
                    .copied()
                    .filter(|x| {
                        !std::ptr::eq(*x, cap)
                            && x.polity_id == cap.polity_id
                            && is_seat(x)
                            && self.world.stations.contains(&x.id)
                            && self.world.land_comp[x.cell_id as usize] == land
                    })
                    .collect();
                fmg_js::sort::sort_by(&mut seats, |a, b| {
                    let d = b.population - a.population;
                    if fmg_js::truthy(d) {
                        d
                    } else {
                        a.id as f64 - b.id as f64
                    }
                });
                for seat in seats {
                    if self.args.no_home_seats.contains(&seat.id) {
                        continue;
                    }
                    let from_cap = self.home_rail_from(cap.id);
                    let straight = self.world.dist(seat, cap);
                    let now = *from_cap.get(&seat.id).unwrap_or(&f64::INFINITY);
                    if now <= HOME_DETOUR * straight {
                        continue;
                    }
                    let total = |w: &crate::gen::rail::plan_world::PlanWorld<'a>, x: &Settlement| w.dist(seat, x) + from_cap[&x.id];
                    let mut options: Vec<&'a Settlement> = from_cap
                        .keys()
                        .copied()
                        .filter(|&id| id != seat.id)
                        .map(|id| self.world.settlement_by_id[&id])
                        .filter(|x| {
                            self.world.dist(seat, x) <= rules.max_line_km * 1000.0
                                && total(&self.world, x) < now
                                && total(&self.world, x) <= rules.far_detour * straight
                        })
                        .collect();
                    fmg_js::sort::sort_by(&mut options, |x, y| {
                        let d = total(&self.world, x) - total(&self.world, y);
                        if fmg_js::truthy(d) {
                            d
                        } else {
                            x.id as f64 - y.id as f64
                        }
                    });
                    options.truncate(rules.join_tries as usize);
                    for st in options {
                        // Its own line: clear of the other stations.
                        let clear: Vec<u32> = self.world.stations.iter().copied().filter(|&id| id != seat.id && id != st.id).collect();
                        let band = self.gap_corridor(seat, st);
                        let mut r = self.route_line(&[seat, st], Some(band), &RouteLineOpts { clear: Some(&clear), ..Default::default() });
                        if r.path.is_none() {
                            r = self.route_line(&[seat, st], None, &RouteLineOpts { clear: Some(&clear), ..Default::default() });
                        }
                        let Some(rp) = r.path else { continue };
                        let path: Vec<u32> = if rp[0] == seat.cell_id { rp } else { rp.into_iter().rev().collect() };
                        // Out of the seat carrying straight on from a track there, as the track is laid.
                        let out = self.dir_of(seat.cell_id, path[1]);
                        let carries = self
                            .world
                            .rail_graph
                            .node_neighbors
                            .get(&seat.cell_id)
                            .is_some_and(|nbs| nbs.iter().any(|&o| dot(self.dir_of(seat.cell_id, o), out) <= carry_cos));
                        if !carries {
                            continue;
                        }
                        // It calls only at places of its own country on the way.
                        let stops = self.stops_on(&path);
                        if stops[..stops.len().saturating_sub(1)].iter().any(|x| x.polity_id != cap.polity_id) {
                            continue;
                        }
                        // A seat's way home is not track beside other track.
                        if !self.rules_hold(&path, false, false).is_empty() {
                            continue;
                        }
                        // Nor may it make any journey between places a line calls at far round by rail that was not.
                        let pinned: Vec<Vec<u32>> = existing.iter().map(|x| x.cell_path.to_vec()).collect();
                        let all: Vec<u32> = self.world.stations.iter().map(|id| self.world.settlement_by_id[id].cell_id).collect();
                        let mut paths: Vec<&[u32]> = pinned.iter().map(|p| p.as_slice()).collect();
                        paths.extend(self.route_line.line_paths.iter().map(|l| l.path.as_slice()));
                        let before = self.roundabout(&paths, &all);
                        paths.push(&path);
                        let after = self.roundabout(&paths, &all);
                        if after.iter().any(|k| !before.contains(k)) {
                            continue;
                        }
                        // And by the planner's own reading of journeys (station sides), over every station.
                        let mut far_before = Default::default();
                        self.through_running_ok(&[], Some(&mut far_before), None);
                        let mut far_after = Default::default();
                        self.through_running_ok(&path, Some(&mut far_after), None);
                        if collect_has_new(&far_after, &far_before) {
                            continue;
                        }
                        self.lay_line(path, RailLineKind::Home, Some(seat.id));
                        home_lines.insert(self.route_line.line_paths[self.route_line.line_paths.len() - 1].uid);
                        break;
                    }
                }
            }
        }
        self.gaps.home_lines = home_lines;
        // ---- Run on: a line ending pointed (within stopShortConeDeg) at a station under farKm ahead
        // that it does not reach runs on to it, straight, where the extension keeps every rule.
        {
            let cone_cos = det_cos((rules.stop_short_cone_deg * PI) / 180.0);
            let mut tried: FxHashSet<(u32, u32)> = FxHashSet::default();
            let n_lines = self.route_line.line_paths.len();
            for li in 0..n_lines {
                let st: Vec<u32> =
                    self.route_line.line_paths[li].path.iter().copied().filter(|c| self.world.settlement_cells.contains(c)).collect();
                if st.len() < 2 {
                    continue;
                }
                // The way the line heads at its end: from the station before it (its cells zigzag).
                for (end_cell, from) in [(st[0], st[1]), (st[st.len() - 1], st[st.len() - 2])] {
                    let me = self.world.settlement_by_cell[&end_cell];
                    if self.world.rail_graph.node_neighbors.get(&end_cell).map_or(0, |n| n.len()) != 1 {
                        continue;
                    }
                    let ahead = self.dir_of(from, end_cell);
                    let mut targets: Vec<&'a Settlement> = self
                        .on_land_stations(self.world.land_comp[end_cell as usize])
                        .into_iter()
                        .filter(|t| {
                            t.id != me.id && self.world.dist(me, t) < rules.far_km * 1000.0 && dot(ahead, self.dir_of(end_cell, t.cell_id)) >= cone_cos
                        })
                        .collect();
                    fmg_js::sort::sort_by(&mut targets, |x, y| {
                        let d = self.world.dist(me, x) - self.world.dist(me, y);
                        if fmg_js::truthy(d) {
                            d
                        } else {
                            x.id as f64 - y.id as f64
                        }
                    });
                    let Some(&t) = targets.first() else { continue };
                    let key = pair_key_of(me.id, t.id);
                    if tried.contains(&key)
                        || self.args.crowding_lines.contains(&key)
                        || self.world.rail_graph.edges.contains(&edge_key(end_cell, t.cell_id))
                    {
                        continue;
                    }
                    tried.insert(key);
                    let band = self.gap_corridor(me, t);
                    let mut r = self.route_line(&[me, t], Some(band), &RouteLineOpts::default());
                    if r.path.is_none() {
                        r = self.route_line(&[me, t], None, &RouteLineOpts::default());
                    }
                    let Some(path) = r.path else {
                        self.report.report.skipped.push(SkippedLine { target_id: t.id, why: format!("run on {}–{}: {}", me.name, t.name, r.why), score: 0.0 });
                        continue;
                    };
                    let why = self.rules_hold(&path, true, true);
                    if !why.is_empty() {
                        self.report.report.skipped.push(SkippedLine { target_id: t.id, why: format!("run on {}–{}: {}", me.name, t.name, why), score: 0.0 });
                        continue;
                    }
                    self.lay_line(path, RailLineKind::Main, None);
                }
                // A second try for ends that stopped short on the drawn track in an earlier plan.
                for end_cell in [st[0], st[st.len() - 1]] {
                    let me = self.world.settlement_by_cell[&end_cell];
                    if self.world.rail_graph.node_neighbors.get(&end_cell).map_or(0, |n| n.len()) != 1 {
                        continue;
                    }
                    // `[...runOnFirst].filter((k) => k.startsWith(`${me.id}>`)).sort()`: the keys as strings.
                    let mut keys: Vec<String> =
                        self.args.run_on_first.iter().filter(|k| k.0 == me.id).map(|k| format!("{}>{}", k.0, k.1)).collect();
                    fmg_js::sort::sort_default_str(&mut keys);
                    for key in keys {
                        if self.args.late_banned.contains(&key) {
                            continue;
                        }
                        let to_id: u32 = key.split('>').nth(1).unwrap().parse().unwrap();
                        let Some(&t) = self.world.settlement_by_id.get(&to_id) else { continue };
                        if self.world.rail_graph.edges.contains(&edge_key(end_cell, t.cell_id)) {
                            continue;
                        }
                        self.crowding.rings_are_no_journey = true;
                        let band = self.gap_corridor(me, t);
                        let mut r = self.route_line(&[me, t], Some(band), &RouteLineOpts::default());
                        if r.path.is_none() {
                            r = self.route_line(&[me, t], None, &RouteLineOpts::default());
                        }
                        // Where no way leaves the end (a coast town), the line is searched from the far station in.
                        if r.path.is_none() {
                            let band = self.gap_corridor(t, me);
                            r = self.route_line(&[t, me], Some(band), &RouteLineOpts::default());
                        }
                        let why = match &r.path {
                            Some(p) => self.rules_hold(p, true, true),
                            None => r.why.clone(),
                        };
                        self.crowding.rings_are_no_journey = false;
                        let path = match r.path {
                            Some(p) if why.is_empty() => p,
                            _ => {
                                self.report.report.skipped.push(SkippedLine {
                                    target_id: t.id,
                                    why: format!("run on (second try) {}–{}: {}", me.name, t.name, why),
                                    score: 0.0,
                                });
                                continue;
                            }
                        };
                        let station_ids: Vec<u32> = self.stops_on(&path).iter().map(|x| x.id).collect();
                        self.lay_line(path, RailLineKind::Late, Some(me.id));
                        self.report.report.run_ons.get_or_insert_with(Vec::new).push(RunOn { end_id: me.id, to_id: t.id, station_ids });
                        break;
                    }
                }
            }
        }
    }
}

/// `[...after].some((k) => !before.has(k))` for throughRunningOk's collected keys.
fn collect_has_new<T: std::hash::Hash + Eq>(after: &JsSet<T>, before: &JsSet<T>) -> bool {
    after.iter().any(|k| !before.contains(k))
}
