//! Port of packages/generator/src/rail/plan-branches.ts.
//!
//! The branches: places joined to the network they are nearest, capitals and seats first.

use crate::core::{AdministrativeTier, Settlement};
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_route_line::RouteLineOpts;
use crate::gen::rail::plan_trunks::Candidate;
use crate::gen::rail::plan_world::pair_key_of;
use crate::gen::rail::report::{RailLineKind, SkippedLine};
use crate::gen::rail::rules::RAIL_PLAN_RULES;
use fmg_js::JsSet;
use rustc_hash::FxHashSet;

const RULES: &crate::gen::rail::rules::RailPlanRules = &RAIL_PLAN_RULES;

/// planBranches' result: the major places (provincial seats and ports at least `majorPopulation`).
#[derive(Default)]
pub struct PlanBranches<'a> {
    pub major_places: Vec<&'a Settlement>,
}

/// `(p, q) => dist(m, p) - dist(m, q) || p.id - q.id` value.
fn nearer(dp: f64, dq: f64, p: &Settlement, q: &Settlement) -> f64 {
    let d = dp - dq;
    if fmg_js::truthy(d) {
        d
    } else {
        p.id as f64 - q.id as f64
    }
}

/// `(a, b) => b.population - a.population || a.id - b.id` value.
fn larger_first(a: &Settlement, b: &Settlement) -> f64 {
    let d = b.population - a.population;
    if fmg_js::truthy(d) {
        d
    } else {
        a.id as f64 - b.id as f64
    }
}

impl<'a> Plan<'a> {
    /// `seatsPassedOver()`: provincial seats without rail while a place of theirs under 5,000 on their
    /// landmass ends a line, for the second pass.
    fn seats_passed_over(&self) -> Vec<&'a Settlement> {
        let lands = &self.legs.lands;
        let mut out: Vec<&'a Settlement> = self
            .world
            .stationable
            .iter()
            .copied()
            .filter(|&x| {
                x.administrative_tier == AdministrativeTier::Provincial
                    && !self.world.stations.contains(&x.id)
                    && !self.branches.major_places.iter().any(|&m| std::ptr::eq(m, x))
                    && lands.contains(&self.world.land_comp[x.cell_id as usize])
            })
            .filter(|&x| {
                self.args.seats_first.contains(&x.id)
                    || self.world.stations.iter().any(|&id| {
                        let t = self.world.settlement_by_id[&id];
                        t.polity_id == x.polity_id
                            && self.world.land_comp[t.cell_id as usize] == self.world.land_comp[x.cell_id as usize]
                            && t.population < 5_000.0
                            && self.joined_stations(id).len() == 1
                    })
            })
            .collect();
        fmg_js::sort::sort_by(&mut out, |a, b| larger_first(a, b));
        out
    }

    /// `planBranches(...)`.
    pub fn plan_branches(&mut self) {
        self.branches = PlanBranches::default();
        let mut waiting: Vec<u32> = Vec::new();
        let mut guard = 0;
        while guard < 100_000 && self.trunks.pq.size() > 0 {
            guard += 1;
            let (ci, _) = self.trunks.pq.pop().unwrap();
            let ci = ci as usize;
            if self.trunks.candidates[ci].dead {
                continue;
            }
            let land = self.trunks.candidates[ci].land;
            if self.corridor.km_on_land.get(&land).copied().unwrap_or(0.0) >= self.trunks.target_km[&land] {
                continue;
            }
            if !self.joins_network(&self.trunks.candidates[ci]) {
                waiting.push(ci as u32);
                continue;
            }
            if let Some(p) = self.trunks.candidates[ci].path.clone() {
                if !self.still_free(&p) {
                    self.trunks.candidates[ci].path = None;
                }
            }
            if self.trunks.candidates[ci].gen != self.trunks.gen || self.trunks.candidates[ci].path.is_none() {
                if self.trunks.candidates[ci].path.is_none() {
                    let p = self.route_candidate(ci);
                    self.trunks.candidates[ci].path = p;
                    if self.trunks.candidates[ci].path.is_none() {
                        self.trunks.candidates[ci].dead = true;
                        continue;
                    }
                }
                let s = self.estimate(&self.trunks.candidates[ci]);
                let gen = self.trunks.gen;
                let c = &mut self.trunks.candidates[ci];
                c.score = s;
                c.gen = gen;
                if s > 0.0 {
                    self.trunks.pq.push(ci as u32, -s);
                }
                continue;
            }
            // Fresh and routed against the network as it stands: the rules are checked again and it is laid.
            let path = self.trunks.candidates[ci].path.clone().unwrap();
            let why = self.rules_hold(&path, true, true);
            if !why.is_empty() {
                let c = &mut self.trunks.candidates[ci];
                c.path = None;
                c.gen = -1;
                let s = c.score;
                self.trunks.pq.push(ci as u32, -s);
                continue;
            }
            // A lone bulk line (touching no capital piece) must stay a single line within maxLoneBulkKm.
            let cap_ids: Vec<u32> = self.world.capitals.iter().filter(|x| self.world.stations.contains(&x.id)).map(|x| x.id).collect();
            let mut cap_roots_now: FxHashSet<u32> = FxHashSet::default();
            for id in cap_ids {
                let r = self.world.find(id);
                cap_roots_now.insert(r);
            }
            let stops = self.stops_on(&path);
            let mut touches_cap = false;
            for s in &stops {
                let r = self.world.find(s.id);
                if cap_roots_now.contains(&r) {
                    touches_cap = true;
                    break;
                }
            }
            if !touches_cap
                && (self.stops_on(&path).iter().any(|s| self.world.stations.contains(&s.id))
                    || self.path_meters(&path) > RULES.max_lone_bulk_km * 1000.0)
            {
                self.trunks.candidates[ci].dead = true;
                continue;
            }
            let (a, b) = (self.trunks.candidates[ci].a, self.trunks.candidates[ci].b);
            let kind = if self.calls.bulk_ids.contains(&a.id) || self.calls.bulk_ids.contains(&b.id) { RailLineKind::Bulk } else { RailLineKind::Main };
            self.lay_line(path, kind, None);
            self.trunks.candidates[ci].dead = true;
            // Lines held back for not touching the network may touch it now.
            for &w2 in &waiting {
                let s = self.trunks.candidates[w2 as usize].score;
                self.trunks.pq.push(w2, -s);
            }
            waiting.clear();
        }
        // ---- Capitals that still lack rail, and bordering capitals still apart.
        let mut caps: Vec<&'a Settlement> = self.world.capitals.clone();
        fmg_js::sort::sort_by(&mut caps, |a, b| larger_first(a, b));
        let empty: JsSet<u32> = JsSet::default();
        for cap in caps {
            let land = self.world.land_comp[cap.cell_id as usize];
            if !self.has_paved(cap.polity_id, land) || self.world.stations.contains(&cap.id) {
                continue;
            }
            let want = |_p: &Plan<'a>, c: &Candidate<'a>| std::ptr::eq(c.a, cap) || std::ptr::eq(c.b, cap);
            if self.lay_best_where(&want, RailLineKind::Main, None) {
                continue;
            }
            // No candidate of its own: a line from the capital to the nearest stations on its landmass.
            let pool = self.on_land_stations(land);
            let r = self.line_to(cap, &pool, 2000.0, Some(&empty), true);
            match r.path {
                Some(path) => {
                    if self.rules_hold(&path, true, true).is_empty() {
                        self.lay_line(path, RailLineKind::Main, None);
                    } else {
                        let why = format!("capital {}: {}", cap.name, self.corridor.neighbours_why);
                        self.report.report.skipped.push(SkippedLine { target_id: cap.id, why, score: 0.0 });
                    }
                }
                None => {
                    let why = format!("capital {}: {}", cap.name, r.why);
                    self.report.report.skipped.push(SkippedLine { target_id: cap.id, why, score: 0.0 });
                }
            }
        }
        // ---- The other major places that still lack rail, largest first, the same way.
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
        fmg_js::sort::sort_by(&mut major_places, |a, b| larger_first(a, b));
        self.branches.major_places = major_places;
        for rings_ok in [false, true] {
            self.crowding.rings_are_no_journey = rings_ok;
            let mut list: Vec<&'a Settlement> = self.branches.major_places.clone();
            if rings_ok {
                list.extend(self.seats_passed_over());
            }
            for m in list {
                let land = self.world.land_comp[m.cell_id as usize];
                if !self.has_paved(m.polity_id, land) || self.world.stations.contains(&m.id) || (rings_ok && self.args.no_home_seats.contains(&m.id)) {
                    continue;
                }
                // `banned(x)`: `seat>station` pairs barred late, or crowding lines.
                let banned = move |p: &Plan<'a>, x: &Settlement| -> bool {
                    (rings_ok && p.args.late_banned.contains(&format!("{}>{}", m.id, x.id)))
                        || (!rings_ok && p.args.crowding_lines.contains(&pair_key_of(m.id, x.id)))
                };
                let want = |p: &Plan<'a>, c: &Candidate<'a>| -> bool {
                    (std::ptr::eq(c.a, m) || std::ptr::eq(c.b, m))
                        && p.joins_network(c)
                        && !banned(p, if std::ptr::eq(c.a, m) { c.b } else { c.a })
                };
                let kind = if rings_ok { RailLineKind::Late } else { RailLineKind::Main };
                let seat = if rings_ok { Some(m.id) } else { None };
                if self.lay_best_where(&want, kind, seat) {
                    continue;
                }
                // Else a line to the nearest station that takes one within the rules, nearest first.
                // (TS `let why = 'no station on its landmass'`: never read before it is set again.)
                let mut why: String;
                let on_land = self.on_land_stations(land);
                let small_ends: Vec<&'a Settlement> = if rings_ok {
                    let mut v: Vec<&'a Settlement> = on_land
                        .iter()
                        .copied()
                        .filter(|&x| {
                            x.polity_id == m.polity_id
                                && x.population < 5_000.0
                                && self.joined_stations(x.id).len() == 1
                                && self.world.dist(m, x) <= RULES.max_line_km * 1000.0
                        })
                        .collect();
                    fmg_js::sort::sort_by(&mut v, |x, y| nearer(self.world.dist(m, x), self.world.dist(m, y), x, y));
                    v
                } else {
                    Vec::new()
                };
                let mut nearest: Vec<&'a Settlement> = on_land.clone();
                fmg_js::sort::sort_by(&mut nearest, |x, y| nearer(self.world.dist(m, x), self.world.dist(m, y), x, y));
                let mut nearest: Vec<&'a Settlement> = nearest.into_iter().filter(|&x| !small_ends.iter().any(|&s| std::ptr::eq(s, x))).collect();
                nearest.truncate(RULES.join_tries as usize);
                let tries: Vec<&'a Settlement> = small_ends.iter().chain(nearest.iter()).copied().filter(|&x| !banned(self, x)).collect();
                let opts = RouteLineOpts::default();
                for st in tries {
                    let band = self.gap_corridor(m, st);
                    let mut r = self.route_line(&[m, st], Some(band), &opts);
                    if r.path.is_none() {
                        r = self.route_line(&[m, st], None, &opts);
                    }
                    let Some(mut path) = r.path else {
                        why = r.why;
                        self.report.report.skipped.push(SkippedLine {
                            target_id: m.id,
                            why: format!("major place {} to {}: {}", m.name, st.name, why),
                            score: 0.0,
                        });
                        continue;
                    };
                    why = self.rules_hold(&path, true, true);
                    // A line that would stop short runs on to that station instead; one that passes a
                    // station too far round by rail calls at it, where it fits best.
                    let mut stops: Vec<&'a Settlement> = vec![m, st];
                    let mut more = 0;
                    while !why.is_empty() && (self.corridor.stops_short.is_some() || self.corridor.far_apart.is_some()) && more < 3 {
                        more += 1;
                        if let Some(ss) = &self.corridor.stops_short {
                            let (at, to) = (ss.at, ss.to);
                            if stops.iter().any(|x| x.id == to.id) {
                                break;
                            }
                            if stops[0].id == at {
                                stops.insert(0, to);
                            } else if stops[stops.len() - 1].id == at {
                                stops.push(to);
                            } else {
                                break;
                            }
                        } else {
                            let (p, q) = self.corridor.far_apart.unwrap();
                            if p == q {
                                break;
                            }
                            let on_line: FxHashSet<u32> = path.iter().filter_map(|c| self.world.settlement_by_cell.get(c).map(|s| s.id)).collect();
                            let add: i64 = if on_line.contains(&p) && !on_line.contains(&q) {
                                q as i64
                            } else if on_line.contains(&q) && !on_line.contains(&p) {
                                p as i64
                            } else {
                                -1
                            };
                            if add < 0 || stops.iter().any(|x| x.id as i64 == add) {
                                break;
                            }
                            let t: &'a Settlement = self.world.settlement_by_id[&(add as u32)];
                            let mut best_at: usize = 0;
                            let mut best_len = f64::INFINITY;
                            for k in 0..=stops.len() {
                                let mut try_stops: Vec<&'a Settlement> = stops[..k].to_vec();
                                try_stops.push(t);
                                try_stops.extend_from_slice(&stops[k..]);
                                let mut len = 0.0;
                                for i in 0..try_stops.len() - 1 {
                                    len += self.world.dist(try_stops[i], try_stops[i + 1]);
                                }
                                if len < best_len {
                                    best_len = len;
                                    best_at = k;
                                }
                            }
                            stops.insert(best_at, t);
                        }
                        // An end already joined by track to the stop beside it is reached over that track.
                        let linked = self.rail_links(&[]);
                        let joined = |a: &Settlement, b: &Settlement| -> bool { linked.get(&a.id).is_some_and(|l| l.iter().any(|&(o, _)| o == b.id)) };
                        while stops.len() > 2 && joined(stops[stops.len() - 1], stops[stops.len() - 2]) {
                            stops.pop();
                        }
                        while stops.len() > 2 && joined(stops[0], stops[1]) {
                            stops.remove(0);
                        }
                        let r2 = self.route_line(&stops, None, &opts);
                        let Some(p2) = r2.path else { break };
                        path = p2;
                        self.corridor.running_on = true;
                        why = self.rules_hold(&path, true, true);
                        self.corridor.running_on = false;
                    }
                    let end_stops = self.stops_on(&path);
                    let end_pair = if end_stops.len() >= 2 { Some(pair_key_of(end_stops[0].id, end_stops[end_stops.len() - 1].id)) } else { None };
                    if why.is_empty() && (rings_ok || !end_pair.is_some_and(|k| self.args.crowding_lines.contains(&k))) {
                        self.lay_line(path, kind, seat);
                        break;
                    }
                    self.report.report.skipped.push(SkippedLine {
                        target_id: m.id,
                        why: format!("major place {} to {}: {}", m.name, st.name, why),
                        score: 0.0,
                    });
                }
            }
        }
        self.crowding.rings_are_no_journey = false;
    }
}
