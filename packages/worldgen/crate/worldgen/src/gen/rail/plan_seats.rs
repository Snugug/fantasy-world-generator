//! Port of packages/generator/src/rail/plan-seats.ts.
//!
//! Seats still without rail joined in a second pass, and capitals joined to their neighbours.

use std::marker::PhantomData;

use rustc_hash::FxHashMap;

use crate::core::Settlement;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_calls::is_calling_place;
use crate::gen::rail::plan_legs::dot;
use crate::gen::rail::plan_route_line::RouteLineOpts;
use crate::gen::rail::plan_trunks::Candidate;
use crate::gen::rail::plan_world::pair_key_of;
use crate::gen::rail::report::{RailLineKind, RelaxedJoin, SkippedLine, VillagesPassed};
use crate::gen::rail::rules::RAIL_PLAN_RULES;
use fmg_js::JsMap;

/// `planSeats`'s part (it returns nothing).
#[derive(Default)]
pub struct PlanSeats<'a> {
    _p: PhantomData<&'a ()>,
}

/// `find(x)` without path compression (the same root; for predicates that cannot borrow mutably).
pub fn find_ro(parent: &FxHashMap<u32, u32>, x: u32) -> u32 {
    let mut root = x;
    while let Some(&p) = parent.get(&root) {
        if p == root {
            break;
        }
        root = p;
    }
    root
}

/// `Math.min(...xs)` (Infinity for none).
fn min_of(xs: impl Iterator<Item = f64>) -> f64 {
    let mut m = f64::INFINITY;
    for x in xs {
        m = fmg_js::min(m, x);
    }
    m
}

/// One of the last resort's `tries`.
enum Attempt<'a> {
    /// `() => route(c)` (index into the trunks' candidates).
    Route(usize),
    /// `() => lineTo(a, pieceQ, 2000, new Set(), true).path`.
    LineTo(&'a Settlement),
}

impl<'a> Plan<'a> {
    /// `stations near-sorted by dist, then id`.
    fn sort_by_dist_from(&self, list: &mut [&'a Settlement], c: &Settlement) {
        fmg_js::sort::sort_by(list, |x, y| {
            let d = self.world.dist(x, c) - self.world.dist(y, c);
            if fmg_js::truthy(d) {
                d
            } else {
                x.id as f64 - y.id as f64
            }
        });
    }

    /// `windingVillages(path)` of the last resort.
    fn winding_villages(&self, path: &[u32]) -> Vec<&'a Settlement> {
        let mut out: Vec<&'a Settlement> = Vec::new();
        let line_ends = [path[0], path[path.len() - 1]];
        for (lo, hi) in self.world.split_ranges_at_stations(path) {
            let seg = &path[lo..=hi];
            let a = self.world.settlement_by_cell[&seg[0]];
            let b = self.world.settlement_by_cell[&seg[seg.len() - 1]];
            if self.path_meters(seg) <= 1.33 * self.world.dist(a, b) {
                continue;
            }
            for x in [a, b] {
                if !line_ends.contains(&x.cell_id)
                    && !self.world.stations.contains(&x.id)
                    && !is_calling_place(x)
                    && !out.iter().any(|y| std::ptr::eq(*y, x))
                {
                    out.push(x);
                }
            }
        }
        out
    }

    fn line_to_path(&mut self, a: &'a Settlement, piece_q: &[&'a Settlement]) -> Option<Vec<u32>> {
        self.line_to(a, piece_q, 2000.0, None, true).path
    }

    fn attempt(&mut self, at: &Attempt<'a>, piece_q: &[&'a Settlement]) -> Option<Vec<u32>> {
        match *at {
            Attempt::Route(ci) => {
                let c: Candidate<'a> = self.trunks.candidates[ci].clone();
                self.route(&c)
            }
            Attempt::LineTo(a) => self.line_to_path(a, piece_q),
        }
    }

    /// `planSeats(...)`.
    pub fn plan_seats(&mut self) {
        let rules = &RAIL_PLAN_RULES;
        let capitals: Vec<&'a Settlement> = self.world.capitals.clone();
        for _round in 0..40 {
            let mut joined = false;
            for &p in &capitals {
                for &q in &capitals {
                    let lc = &self.world.land_comp;
                    if p.id >= q.id || lc[p.cell_id as usize] != lc[q.cell_id as usize] || !self.borders(p.polity_id, q.polity_id) {
                        continue;
                    }
                    if !self.world.stations.contains(&p.id) || !self.world.stations.contains(&q.id) || self.world.find(p.id) == self.world.find(q.id) {
                        continue;
                    }
                    let pp = self.world.find(p.id);
                    let qq = self.world.find(q.id);
                    let want = move |plan: &Plan<'a>, c: &Candidate<'a>| -> bool {
                        let parent = &plan.world.parent;
                        let (ra, rb) = (find_ro(parent, c.a.id), find_ro(parent, c.b.id));
                        (ra == pp && rb == qq) || (ra == qq && rb == pp)
                    };
                    if self.lay_best_where(&want, RailLineKind::Link, None) {
                        joined = true;
                        continue;
                    }
                    // A line across from the nearest stations of one piece to the other.
                    let land = self.world.land_comp[p.cell_id as usize];
                    let on_land = self.on_land_stations(land);
                    let mut piece_q: Vec<&'a Settlement> = Vec::new();
                    let mut piece_p: Vec<&'a Settlement> = Vec::new();
                    for &s in &on_land {
                        if self.world.find(s.id) == qq {
                            piece_q.push(s);
                        }
                    }
                    for &s in &on_land {
                        if self.world.find(s.id) == pp {
                            piece_p.push(s);
                        }
                    }
                    {
                        let world = &self.world;
                        let near_q = |x: &Settlement| min_of(piece_q.iter().map(|b| world.dist(x, b)));
                        fmg_js::sort::sort_by(&mut piece_p, |x, y| {
                            let d = near_q(x) - near_q(y);
                            if fmg_js::truthy(d) {
                                d
                            } else {
                                x.id as f64 - y.id as f64
                            }
                        });
                    }
                    piece_p.truncate(rules.join_tries as usize);
                    let starts = piece_p;
                    for &a in &starts {
                        let Some(path) = self.line_to_path(a, &piece_q) else { continue };
                        if !self.rules_hold(&path, true, true).is_empty() {
                            continue;
                        }
                        self.lay_line(path, RailLineKind::Link, None);
                        joined = true;
                        break;
                    }
                    // A second try held as a seat's late line is, checked on the drawn network after.
                    if !joined && self.world.find(p.id) != self.world.find(q.id) {
                        self.crowding.rings_are_no_journey = true;
                        for &a in &starts {
                            if self.args.late_banned.contains(&format!("{}>{}", p.id, a.id)) {
                                continue;
                            }
                            let Some(path) = self.line_to_path(a, &piece_q) else { continue };
                            if !self.rules_hold(&path, true, true).is_empty() {
                                continue;
                            }
                            let station_ids: Vec<u32> = self.stops_on(&path).iter().map(|x| x.id).collect();
                            self.lay_line(path, RailLineKind::Link, Some(p.id));
                            self.report.report.relaxed_joins.get_or_insert_with(Vec::new).push(RelaxedJoin { seat_id: p.id, station_ids });
                            joined = true;
                            break;
                        }
                        self.crowding.rings_are_no_journey = false;
                    }
                    // Last, where neither try joined them: the same lines, each allowed to pass a
                    // village it cannot call at without calling there.
                    if !joined && self.world.find(p.id) != self.world.find(q.id) {
                        self.legs.villages_passed_as_last_resort = true;
                        self.crowding.rings_are_no_journey = true;
                        let mut tries: Vec<Attempt<'a>> = Vec::new();
                        {
                            let mut cands: Vec<usize> = Vec::new();
                            for ci in 0..self.trunks.candidates.len() {
                                let (a_id, b_id) = (self.trunks.candidates[ci].a.id, self.trunks.candidates[ci].b.id);
                                let (ra, rb) = (self.world.find(a_id), self.world.find(b_id));
                                if (ra == pp && rb == qq) || (ra == qq && rb == pp) {
                                    cands.push(ci);
                                }
                            }
                            fmg_js::sort::sort_by(&mut cands, |&x, &y| {
                                self.estimate(&self.trunks.candidates[y]) - self.estimate(&self.trunks.candidates[x])
                            });
                            tries.extend(cands.into_iter().map(Attempt::Route));
                            tries.extend(starts.iter().map(|&a| Attempt::LineTo(a)));
                        }
                        for attempt in &tries {
                            self.legs.villages_to_pass.clear();
                            let mut path = self.attempt(attempt, &piece_q);
                            // A stretch that winds into a village: tried again passing that village.
                            let mut more = 0.0;
                            while path.is_some() && more < rules.last_resort_pass_tries {
                                let wind: Vec<&'a Settlement> = self
                                    .winding_villages(path.as_ref().unwrap())
                                    .into_iter()
                                    .filter(|x| !self.legs.villages_to_pass.contains(&x.id))
                                    .collect();
                                if wind.is_empty() {
                                    break;
                                }
                                for x in wind {
                                    self.legs.villages_to_pass.insert(x.id);
                                }
                                path = self.attempt(attempt, &piece_q);
                                more += 1.0;
                            }
                            let tag = format!(
                                "join {}–{} as a last resort{}",
                                p.name,
                                q.name,
                                if !self.legs.villages_to_pass.is_empty() {
                                    let names: Vec<&str> =
                                        self.legs.villages_to_pass.iter().map(|id| self.world.settlement_by_id[id].name.as_str()).collect();
                                    format!(" passing {}", names.join(", "))
                                } else {
                                    String::new()
                                }
                            );
                            let Some(path) = path else {
                                self.report.report.skipped.push(SkippedLine { target_id: p.id, why: format!("{tag}: no line"), score: 0.0 });
                                continue;
                            };
                            let broken = self.rules_hold(&path, true, true);
                            if !broken.is_empty() {
                                self.report.report.skipped.push(SkippedLine { target_id: p.id, why: format!("{tag}: {broken}"), score: 0.0 });
                                continue;
                            }
                            let passed: Vec<&'a Settlement> = self.places_passed(&path, None).into_iter().map(|n| n.s).collect();
                            let names: Vec<&str> = passed.iter().map(|x| x.name.as_str()).collect();
                            // Villages passed, and nothing else: no seat or town, and no village with a station.
                            if passed.is_empty()
                                || passed.len() as f64 > rules.last_resort_pass_tries
                                || passed.iter().any(|x| is_calling_place(x) || self.world.stations.contains(&x.id))
                            {
                                let list = if names.is_empty() { "nothing".to_string() } else { names.join(", ") };
                                self.report.report.skipped.push(SkippedLine { target_id: p.id, why: format!("{tag}: passes {list}"), score: 0.0 });
                                continue;
                            }
                            // No stretch of it winds (the limit routeLine straightens to).
                            let winds = self.world.split_ranges_at_stations(&path).into_iter().any(|(lo, hi)| {
                                let seg = &path[lo..=hi];
                                self.path_meters(seg)
                                    > 1.33 * self.world.dist(self.world.settlement_by_cell[&seg[0]], self.world.settlement_by_cell[&seg[seg.len() - 1]])
                            });
                            if winds {
                                self.report.report.skipped.push(SkippedLine {
                                    target_id: p.id,
                                    why: format!("join {}–{} passing {}: a stretch winds", p.name, q.name, names.join(", ")),
                                    score: 0.0,
                                });
                                continue;
                            }
                            let village_ids: Vec<u32> = passed.iter().map(|x| x.id).collect();
                            let station_ids: Vec<u32> = self.stops_on(&path).iter().map(|x| x.id).collect();
                            self.lay_line(path, RailLineKind::Link, Some(p.id));
                            self.report.report.relaxed_joins.get_or_insert_with(Vec::new).push(RelaxedJoin { seat_id: p.id, station_ids: station_ids.clone() });
                            self.report.report.villages_passed.get_or_insert_with(Vec::new).push(VillagesPassed {
                                capital_ids: [p.id, q.id],
                                village_ids,
                                station_ids,
                            });
                            joined = true;
                            break;
                        }
                        self.legs.villages_to_pass.clear();
                        self.legs.villages_passed_as_last_resort = false;
                        self.crowding.rings_are_no_journey = false;
                    }
                    if !joined {
                        self.report.report.skipped.push(SkippedLine {
                            target_id: p.id,
                            why: format!("join {}–{}: no line within the rules", p.name, q.name),
                            score: 0.0,
                        });
                    }
                }
            }
            if !joined {
                break;
            }
        }
        // Capitals at the end of a line run on through: a line carrying straight on from the capital
        // to a place beyond it, or, where none runs straight on, a head-on terminus.
        for &c in &capitals {
            let land = self.world.land_comp[c.cell_id as usize];
            let first_nb = match self.world.rail_graph.node_neighbors.get(&c.cell_id) {
                Some(nbs) if nbs.len() == 1 => *nbs.first().unwrap(),
                _ => continue,
            };
            let back = self.dir_of(c.cell_id, first_nb);
            let on_land: Vec<&'a Settlement> = self.calls.settlements_on_land.get(&land).cloned().unwrap_or_default();
            let goals = self.end_goals(c, &on_land, back, -0.2);
            let mut laid = false;
            if !goals.is_empty() {
                let mut by_near: Vec<&'a Settlement> = goals.keys().map(|x| self.world.settlement_by_cell[x]).collect();
                self.sort_by_dist_from(&mut by_near, c);
                let band = self.gap_corridor(c, by_near[by_near.len() - 1]);
                let r = self.route_line(&[c, by_near[0]], Some(band), &RouteLineOpts { end_goals: Some(&goals), ..Default::default() });
                if let Some(path) = r.path {
                    let end_stops = self.stops_on(&path);
                    let end_pair = if end_stops.len() >= 2 { Some(pair_key_of(end_stops[0].id, end_stops[end_stops.len() - 1].id)) } else { None };
                    if self.rules_hold(&path, true, true).is_empty() && !end_pair.is_some_and(|k| self.args.crowding_lines.contains(&k)) {
                        self.lay_line(path, RailLineKind::Main, None);
                        laid = true;
                    }
                }
            }
            if laid || self.legs.head_on_left <= 0.0 {
                continue;
            }
            self.world.rail_graph.head_on.insert(c.cell_id);
            let wide = self.end_goals(c, &on_land, back, 0.5);
            let mut near2: Vec<&'a Settlement> = wide.keys().map(|x| self.world.settlement_by_cell[x]).collect();
            self.sort_by_dist_from(&mut near2, c);
            let path = if !near2.is_empty() {
                let band = self.gap_corridor(c, near2[near2.len() - 1]);
                self.route_line(&[c, near2[0]], Some(band), &RouteLineOpts { end_goals: Some(&wide), ..Default::default() }).path
            } else {
                None
            };
            let wide_pair = match &path {
                Some(p) => {
                    let s = self.stops_on(p);
                    if s.len() >= 2 {
                        Some(pair_key_of(s[0].id, s[s.len() - 1].id))
                    } else {
                        None
                    }
                }
                None => None,
            };
            match path {
                Some(path) if self.rules_hold(&path, true, true).is_empty() && !wide_pair.is_some_and(|k| self.args.crowding_lines.contains(&k)) => {
                    self.lay_line(path, RailLineKind::Main, None);
                    self.legs.head_on_left -= 1.0;
                }
                _ => {
                    self.world.rail_graph.head_on.shift_remove(&c.cell_id);
                }
            }
        }
    }

    /// The `goals` / `wide` maps of the capitals' run-on: places 40–300 km off, away from `back`
    /// (`dot > limit` excluded), each with goal cost `d * 0.3`, by cell.
    fn end_goals(&self, c: &'a Settlement, on_land: &[&'a Settlement], back: [f64; 2], limit: f64) -> JsMap<u32, f64> {
        let mut goals: JsMap<u32, f64> = JsMap::default();
        for &t in on_land {
            if t.id == c.id || !(self.is_line_end(t) || self.world.stations.contains(&t.id)) {
                continue;
            }
            if self.args.crowding_lines.contains(&pair_key_of(c.id, t.id)) {
                continue;
            }
            let d = self.world.dist(c, t);
            if d < 40_000.0 || d > 300_000.0 || dot(self.dir_of(c.cell_id, t.cell_id), back) > limit {
                continue;
            }
            goals.insert(t.cell_id, d * 0.3);
        }
        goals
    }
}
