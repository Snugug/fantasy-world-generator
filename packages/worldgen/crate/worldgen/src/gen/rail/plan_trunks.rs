//! Port of packages/generator/src/rail/plan-trunks.ts.
//!
//! The trunks: lines between line ends, best worth first, until each land has its share.

use crate::core::{AdministrativeTier, Settlement};
use crate::gen::min_heap::MinHeap;
use crate::gen::rail::dry_land::edge_key;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_hours::{BRANCH_SHARE, RAIL_TARGET_SHARE, SPEED_RAIL, STOP_HOURS};
use crate::gen::rail::plan_route_line::RouteLineOpts;
use crate::gen::rail::plan_seats::find_ro;
use crate::gen::rail::plan_world::{pair_key_of, pair_key_str};
use crate::gen::rail::report::{RailLineKind, SkippedLine};
use crate::gen::rail::rules::RAIL_PLAN_RULES;
use fmg_js::{JsMap, JsSet};
use rustc_hash::FxHashSet;

const RULES: &crate::gen::rail::rules::RailPlanRules = &RAIL_PLAN_RULES;

/// A line between two line ends, waiting to be laid.
#[derive(Clone, Debug)]
pub struct Candidate<'a> {
    pub a: &'a Settlement,
    pub b: &'a Settlement,
    pub land: i32,
    pub path: Option<Vec<u32>>,
    /// Network generation the score was computed at (-1: never).
    pub gen: i64,
    pub score: f64,
    pub dead: bool,
}

/// planTrunks' state.
#[derive(Default)]
pub struct PlanTrunks<'a> {
    pub target_km: JsMap<i32, f64>,
    /// The line ends (sorted by id).
    pub ends: Vec<&'a Settlement>,
    pub candidates: Vec<Candidate<'a>>,
    /// Bordering polities, `(min, max)` (the TS `${min}:${max}` set).
    pub bordering: FxHashSet<(u32, u32)>,
    /// `gen.now`.
    pub gen: i64,
    pub pq: MinHeap,
}

/// `p.sort((p, q) => q.s - p.s || p.i - q.i)` comparator value.
fn by_score_then_index(ps: f64, pi: usize, qs: f64, qi: usize) -> f64 {
    let d = qs - ps;
    if fmg_js::truthy(d) {
        d
    } else {
        pi as f64 - qi as f64
    }
}

impl<'a> Plan<'a> {
    /// `borders(p, q)`: whether polities p and q border.
    pub fn borders(&self, p: u32, q: u32) -> bool {
        self.trunks.bordering.contains(&(p.min(q), p.max(q)))
    }

    /// `estimate(c)`: hours saved per kilometre of line.
    pub fn estimate(&self, c: &Candidate<'a>) -> f64 {
        if let Some(path) = &c.path {
            let lh = self.leg_hours_of(path);
            return self.hours_saved(&lh.stops, &lh.hours) / (self.path_meters(path) / 1000.0);
        }
        let km = (1.15 * self.world.dist(c.a, c.b)) / 1000.0;
        self.hours_saved(&[c.a.id, c.b.id], &[km / SPEED_RAIL + STOP_HOURS]) / km
    }

    /// `route(c)` for candidate `ci` (TS `route(candidates[ci])`).
    pub fn route_candidate(&mut self, ci: usize) -> Option<Vec<u32>> {
        let c = &self.trunks.candidates[ci];
        let (a, b, score) = (c.a, c.b, c.score);
        self.route_ab(a, b, score)
    }

    /// `route(c)`: the candidate's line, routed and within the rules, or None (reported skipped).
    pub fn route(&mut self, c: &Candidate<'a>) -> Option<Vec<u32>> {
        self.route_ab(c.a, c.b, c.score)
    }

    /// `route(c)` on the candidate's ends and score.
    pub fn route_ab(&mut self, a: &'a Settlement, b: &'a Settlement, score: f64) -> Option<Vec<u32>> {
        let opts = RouteLineOpts::default();
        let band = self.gap_corridor(a, b);
        let mut res = self.route_line(&[a, b], Some(band), &opts);
        if res.path.is_none() {
            res = self.route_line(&[a, b], None, &opts);
        }
        let Some(mut path) = res.path else {
            self.report.report.skipped.push(SkippedLine { target_id: b.id, why: format!("line {}–{}: {}", a.name, b.name, res.why), score });
            return None;
        };
        let mut why = self.rules_hold(&path, true, true);
        if !why.is_empty() && self.runs_on_track(&path) {
            // A junction is a way a line may take, never the reason it is lost: routed again on
            // track of its own.
            self.legs.junctions_allowed = false;
            let band = self.gap_corridor(a, b);
            let mut plain = self.route_line(&[a, b], Some(band), &opts);
            if plain.path.is_none() {
                plain = self.route_line(&[a, b], None, &opts);
            }
            self.legs.junctions_allowed = true;
            if let Some(pp) = plain.path {
                let why_plain = self.rules_hold(&pp, true, true);
                if why_plain.is_empty() {
                    path = pp;
                    why = String::new();
                }
            }
        }
        if !why.is_empty() {
            self.report.report.skipped.push(SkippedLine { target_id: b.id, why: format!("line {}–{}: {}", a.name, b.name, why), score });
            return None;
        }
        Some(path)
    }

    /// `runsOnTrack(p)` of `route`.
    fn runs_on_track(&self, p: &[u32]) -> bool {
        let edges = &self.world.rail_graph.edges;
        (0..p.len().saturating_sub(1)).any(|i| edges.contains(&edge_key(p[i], p[i + 1])))
    }

    /// `layLine(path, kind, seat?)`.
    pub fn lay_line(&mut self, path: Vec<u32>, kind: RailLineKind, seat: Option<u32>) {
        let lh = self.leg_hours_of(&path);
        self.lay_planned(path.clone(), kind);
        let origin_ends = if lh.stops.len() >= 2 { Some(pair_key_str(lh.stops[0], lh.stops[lh.stops.len() - 1])) } else { None };
        let land = self.world.land_comp[path[0] as usize];
        self.push_line_path(path, kind, kind == RailLineKind::Main, land, seat, origin_ends);
        self.take_line(&lh.stops, &lh.hours);
        self.trunks.gen += 1;
    }

    /// `stillFree(path)`: the path may still be laid on the network as it stands.
    pub fn still_free(&mut self, path: &[u32]) -> bool {
        for k in 1..path.len() {
            let u = path[k - 1];
            let v = path[k];
            let g = &self.world.rail_graph;
            // Track already laid that the path runs on is no obstacle.
            if g.edges.contains(&edge_key(u, v)) {
                // Where the path leaves (or joins) that track, the junction cell must still be a plain one.
                let leaves = k + 1 < path.len() && !g.edges.contains(&edge_key(v, path[k + 1])) && !self.world.settlement_cells.contains(&v);
                let joins = k >= 2 && !g.edges.contains(&edge_key(path[k - 2], u)) && !self.world.settlement_cells.contains(&u);
                if (leaves && g.node_neighbors[&v].len() != 2) || (joins && g.node_neighbors[&u].len() != 2) {
                    return false;
                }
                continue;
            }
            let he = self.world.half_edge_of(u, v);
            if he < 0 || self.world.rail_graph.would_cross_existing(he as u32, u, v) {
                return false;
            }
            let g = &self.world.rail_graph;
            let on_track_next = k < path.len() - 1 && g.edges.contains(&edge_key(v, path[k + 1]));
            if k < path.len() - 1 && g.nodes.contains(&v) && !self.world.settlement_cells.contains(&v) && !on_track_next {
                return false;
            }
        }
        true
    }

    /// `layBestWhere(want, kind = 'main', seat?)`: the best candidate still unlaid that `want`
    /// accepts, routed and within the rules, laid. (`want` reads the plan; union-find roots via
    /// `plan_seats::find_ro`, the same roots `find` gives.)
    pub fn lay_best_where(&mut self, want: &dyn Fn(&Plan<'a>, &Candidate<'a>) -> bool, kind: RailLineKind, seat: Option<u32>) -> bool {
        let mut list: Vec<(usize, f64)> = Vec::new();
        for i in 0..self.trunks.candidates.len() {
            let c = &self.trunks.candidates[i];
            if c.dead {
                continue;
            }
            if !(kind == RailLineKind::Link || !self.args.crowding_lines.contains(&pair_key_of(c.a.id, c.b.id))) {
                continue;
            }
            if !want(self, c) {
                continue;
            }
            list.push((i, 0.0));
        }
        for e in list.iter_mut() {
            e.1 = self.estimate(&self.trunks.candidates[e.0]);
        }
        fmg_js::sort::sort_by(&mut list, |p, q| by_score_then_index(p.1, p.0, q.1, q.0));
        for &(ci, _) in &list {
            let still = match self.trunks.candidates[ci].path.clone() {
                Some(p) => self.still_free(&p),
                None => true,
            };
            if !still {
                self.trunks.candidates[ci].path = None;
            }
            let path = match self.trunks.candidates[ci].path.clone() {
                Some(p) => Some(p),
                None => self.route_candidate(ci),
            };
            let Some(path) = path else {
                self.trunks.candidates[ci].dead = true;
                continue;
            };
            if !self.rules_hold(&path, true, true).is_empty() {
                self.trunks.candidates[ci].path = None;
                continue;
            }
            self.lay_line(path, kind, seat);
            self.trunks.candidates[ci].dead = true;
            return true;
        }
        false
    }

    /// `joinsNetwork(c)`: whether a candidate joins the network (a piece with a capital), or is a
    /// bulk exporter's own short line to the water.
    pub fn joins_network(&self, c: &Candidate<'a>) -> bool {
        let parent = &self.world.parent;
        let cap_roots: FxHashSet<u32> =
            self.world.capitals.iter().filter(|x| self.world.stations.contains(&x.id)).map(|x| find_ro(parent, x.id)).collect();
        let (a, b) = (c.a, c.b);
        if cap_roots.contains(&find_ro(parent, a.id)) || cap_roots.contains(&find_ro(parent, b.id)) {
            return true;
        }
        // A lone bulk-to-port line stands as a single two-end line without a capital.
        if self.world.stations.contains(&a.id) || self.world.stations.contains(&b.id) {
            return false;
        }
        let bulk_to_port = |x: &Settlement, y: &Settlement| self.calls.bulk_ids.contains(&x.id) && self.args.water_port_ids.contains(&y.id);
        (bulk_to_port(a, b) || bulk_to_port(b, a)) && self.world.dist(a, b) <= RULES.max_lone_bulk_km * 1000.0
    }

    /// `planTrunks(...)`: the candidates, the capitals joined first, and the candidates' queue.
    pub fn plan_trunks(&mut self) {
        let state = self.args.state;
        let mesh = &state.mesh;
        let cells = &state.cells;
        self.trunks = PlanTrunks::default();
        // ---- The candidates: lines between places a line may end at, each to its near neighbours.
        let lands = self.legs.lands.clone();
        for &land in &lands {
            let v = RAIL_TARGET_SHARE * self.calls.paved_on_land.get(&land).copied().unwrap_or(0.0);
            self.trunks.target_km.insert(land, v);
        }
        for &land in &lands {
            let v = self.trunks.target_km[&land];
            self.report.report.cap_km.insert_num(land as f64, v);
        }
        let mut ends: Vec<&'a Settlement> = self
            .world
            .stationable
            .iter()
            .copied()
            .filter(|&s| {
                let land = self.world.land_comp[s.cell_id as usize];
                self.is_line_end(s) && lands.contains(&land) && self.has_paved(s.polity_id, land)
            })
            .collect();
        fmg_js::sort::sort_by(&mut ends, |a, b| a.id as f64 - b.id as f64);
        let lc = |s: &Settlement| self.world.land_comp[s.cell_id as usize];
        let mut candidates: Vec<Candidate<'a>> = Vec::new();
        for i in 0..ends.len() {
            let a = ends[i];
            for j in i + 1..ends.len() {
                let b = ends[j];
                if lc(a) != lc(b) {
                    continue;
                }
                let d = self.world.dist(a, b);
                if d > RULES.max_line_km * 1000.0 {
                    continue;
                }
                // Near neighbours only.
                if ends.iter().any(|&c| {
                    !std::ptr::eq(c, a)
                        && !std::ptr::eq(c, b)
                        && lc(c) == lc(a)
                        && fmg_js::max(self.world.dist(a, c), self.world.dist(b, c)) < d
                }) {
                    continue;
                }
                if self.args.crowding_lines.contains(&pair_key_of(a.id, b.id)) {
                    continue;
                }
                candidates.push(Candidate { a, b, land: lc(a), path: None, gen: -1, score: 0.0, dead: false });
            }
        }
        // Bordering polities.
        let mut bordering: FxHashSet<(u32, u32)> = FxHashSet::default();
        for u in 0..mesh.cell_count as usize {
            let pu = cells.polity_id[u] as u32;
            if pu == 0 {
                continue;
            }
            let e = mesh.cell_neighbor_offsets[u + 1] as usize;
            for he in mesh.cell_neighbor_offsets[u] as usize..e {
                let pv = cells.polity_id[mesh.cell_neighbor_ids[he] as usize] as u32;
                if pv > 0 && pv != pu {
                    bordering.insert((pu.min(pv), pu.max(pv)));
                }
            }
        }
        self.trunks.bordering = bordering;
        for &p in &ends {
            for &q in &ends {
                if p.id >= q.id || p.administrative_tier != AdministrativeTier::Capital || q.administrative_tier != AdministrativeTier::Capital {
                    continue;
                }
                if lc(p) != lc(q) || !self.borders(p.polity_id, q.polity_id) {
                    continue;
                }
                if candidates.iter().any(|c| std::ptr::eq(c.a, p) && std::ptr::eq(c.b, q)) {
                    continue;
                }
                candidates.push(Candidate { a: p, b: q, land: lc(p), path: None, gen: -1, score: 0.0, dead: false });
            }
        }
        self.trunks.candidates = candidates;
        self.trunks.ends = ends.clone();
        self.trunks.gen = 0;
        // ---- First the capitals: lines between the pieces holding the capitals of bordering polities.
        for _round in 0..200 {
            let mut apart: Vec<(u32, u32)> = Vec::new();
            for &p in &ends {
                for &q in &ends {
                    if p.id >= q.id || p.administrative_tier != AdministrativeTier::Capital || q.administrative_tier != AdministrativeTier::Capital {
                        continue;
                    }
                    if self.world.land_comp[p.cell_id as usize] != self.world.land_comp[q.cell_id as usize] || !self.borders(p.polity_id, q.polity_id) {
                        continue;
                    }
                    let fp = self.world.find(p.id);
                    let fq = self.world.find(q.id);
                    if fp == fq {
                        continue;
                    }
                    apart.push((fp, fq));
                }
            }
            if apart.is_empty() {
                break;
            }
            // A line joining two such pieces is a link: laid whatever the trade.
            let apart_ref = &apart;
            let joins = |p: &Plan<'a>, c: &Candidate<'a>| -> bool {
                let x = find_ro(&p.world.parent, c.a.id);
                let y = find_ro(&p.world.parent, c.b.id);
                apart_ref.iter().any(|&(pp, qq)| (x == pp && y == qq) || (x == qq && y == pp))
            };
            if self.lay_best_where(&joins, RailLineKind::Link, None) {
                continue;
            }
            let mut crossed = false;
            for &(pp_root, qq_root) in &apart {
                let piece_of = |p: &mut Plan<'a>, root: u32| -> Vec<&'a Settlement> {
                    let mut on: Vec<&'a Settlement> = Vec::new();
                    for &s in &ends {
                        if p.world.find(s.id) == root {
                            on.push(s);
                        }
                    }
                    if on.is_empty() {
                        vec![p.world.settlement_by_id[&root]]
                    } else {
                        on
                    }
                };
                let pp = piece_of(self, pp_root);
                let qq = piece_of(self, qq_root);
                let near = |p: &Plan<'a>, x: &Settlement| -> f64 { qq.iter().fold(f64::INFINITY, |m, &b| fmg_js::min(m, p.world.dist(x, b))) };
                let mut starts: Vec<&'a Settlement> = pp.clone();
                fmg_js::sort::sort_by(&mut starts, |x, y| {
                    let d = near(self, x) - near(self, y);
                    if fmg_js::truthy(d) {
                        d
                    } else {
                        x.id as f64 - y.id as f64
                    }
                });
                starts.truncate(RULES.join_tries as usize);
                let empty: JsSet<u32> = JsSet::default();
                for a in starts {
                    let r = self.line_to(a, &qq, 2000.0, Some(&empty), true);
                    let Some(path) = r.path else { continue };
                    let why = self.rules_hold(&path, true, true);
                    if !why.is_empty() {
                        self.report.report.skipped.push(SkippedLine { target_id: a.id, why: format!("join from {}: {}", a.name, why), score: 0.0 });
                        continue;
                    }
                    self.lay_line(path, RailLineKind::Link, None);
                    crossed = true;
                    break;
                }
                if crossed {
                    break;
                }
                let why = format!(
                    "join {}~{}: no line within the rules",
                    self.world.settlement_by_id[&pp_root].name, self.world.settlement_by_id[&qq_root].name
                );
                self.report.report.skipped.push(SkippedLine { target_id: pp_root, why, score: 0.0 });
            }
            if !crossed {
                break;
            }
        }
        // ---- Lines by hours saved per kilometre, lazily re-scored, until each landmass has its rail.
        for &land in &lands {
            let cur = self.trunks.target_km[&land];
            let v = fmg_js::max(cur, (1.0 + BRANCH_SHARE) * self.corridor.km_on_land.get(&land).copied().unwrap_or(0.0));
            self.trunks.target_km.insert(land, v);
        }
        let mut pq = MinHeap::new();
        for i in 0..self.trunks.candidates.len() {
            let s = self.estimate(&self.trunks.candidates[i]);
            let c = &mut self.trunks.candidates[i];
            c.score = s;
            c.gen = self.trunks.gen;
            if s > 0.0 {
                pq.push(i as u32, -s);
            }
        }
        self.trunks.pq = pq;
    }
}
