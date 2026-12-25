//! The trunks: candidate lines between line ends, the capitals' pieces joined first, and the
//! candidates queued best worth first (plan_lay.rs routes and lays them).

use crate::core::{AdministrativeTier, Settlement};
use crate::gen::min_heap::MinHeap;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_calls::nearer_first;
use crate::gen::rail::plan_hours::{BRANCH_SHARE, RAIL_TARGET_SHARE};
use crate::gen::rail::plan_seats::find_ro;
use crate::gen::rail::plan_world::pair_key_of;
use crate::gen::rail::report::{RailLineKind, SkippedLine};
use crate::gen::rail::rules::RAIL_PLAN_RULES;
use rustc_hash::{FxHashMap, FxHashSet};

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

impl<'a> Candidate<'a> {
    fn new(a: &'a Settlement, b: &'a Settlement, land: i32) -> Self {
        Candidate { a, b, land, path: None, gen: -1, score: 0.0, dead: false }
    }
}

/// The trunk stage's state.
#[derive(Default)]
pub struct PlanTrunks<'a> {
    /// The km of rail each landmass is to have.
    pub target_km: FxHashMap<i32, f64>,
    /// The line ends (sorted by id).
    pub ends: Vec<&'a Settlement>,
    pub candidates: Vec<Candidate<'a>>,
    /// Bordering polities, `(min, max)`.
    pub bordering: FxHashSet<(u32, u32)>,
    /// The network's generation: one more for each line laid.
    pub gen: i64,
    pub pq: MinHeap,
}

impl<'a> Plan<'a> {
    /// The candidates, the capitals joined first, and the candidates' queue.
    pub fn plan_trunks(&mut self) {
        self.trunks = PlanTrunks::default();
        let lands = self.legs.lands.clone();
        for &land in &lands {
            let v = RAIL_TARGET_SHARE * self.calls.paved_on_land.get(&land).copied().unwrap_or(0.0);
            self.trunks.target_km.insert(land, v);
        }
        for &land in &lands {
            let v = self.trunks.target_km[&land];
            self.report.cap_km.insert(land, v);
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
        ends.sort_unstable_by_key(|s| s.id);
        let mut candidates = self.near_candidates(&ends);
        let bordering = match self.args.memo.bordering_polities.as_ref() {
            Some(b) => b.clone(),
            None => {
                let b = self.bordering_polities();
                self.args.memo.bordering_polities = Some(b.clone());
                b
            }
        };
        self.trunks.bordering = bordering;
        for &p in &ends {
            for &q in &ends {
                if self.capitals_bordering(p, q) && !candidates.iter().any(|c| std::ptr::eq(c.a, p) && std::ptr::eq(c.b, q)) {
                    candidates.push(Candidate::new(p, q, self.world.land_comp[p.cell_id as usize]));
                }
            }
        }
        self.trunks.candidates = candidates;
        self.trunks.ends = ends.clone();
        self.trunks.gen = 0;
        self.join_capital_pieces(&ends);
        self.queue_candidates(&lands);
    }

    /// Lines between places a line may end at, each to its near neighbours on its landmass.
    fn near_candidates(&mut self, ends: &[&'a Settlement]) -> Vec<Candidate<'a>> {
        let lc = |s: &Settlement| self.world.land_comp[s.cell_id as usize];
        if self.args.memo.near_candidate_pairs.is_none() {
            let mut pairs: Vec<(usize, usize)> = Vec::new();
            for (i, &a) in ends.iter().enumerate() {
                for (j, &b) in ends.iter().enumerate().skip(i + 1) {
                    if lc(a) != lc(b) {
                        continue;
                    }
                    let d = self.world.dist(a, b);
                    if d > RULES.max_line_km * 1000.0 {
                        continue;
                    }
                    // Near neighbours only.
                    let nearer = |c: &&Settlement| {
                        !std::ptr::eq(*c, a) && !std::ptr::eq(*c, b) && lc(c) == lc(a) && f64::max(self.world.dist(a, c), self.world.dist(b, c)) < d
                    };
                    if ends.iter().any(nearer) {
                        continue;
                    }
                    pairs.push((i, j));
                }
            }
            self.args.memo.near_candidate_pairs = Some(pairs);
        }
        let pairs = self.args.memo.near_candidate_pairs.as_ref().unwrap();
        let mut candidates: Vec<Candidate<'a>> = Vec::with_capacity(pairs.len());
        for &(i, j) in pairs {
            let (a, b) = (ends[i], ends[j]);
            if self.args.crowding_lines.contains(&pair_key_of(a.id, b.id)) {
                continue;
            }
            candidates.push(Candidate::new(a, b, lc(a)));
        }
        candidates
    }

    /// Polities whose cells meet, as `(min, max)`.
    fn bordering_polities(&self) -> FxHashSet<(u32, u32)> {
        let state = self.args.state;
        let mesh = &state.mesh;
        let mut bordering: FxHashSet<(u32, u32)> = FxHashSet::default();
        for u in 0..mesh.cell_count as usize {
            let pu = state.cells.polity_id[u] as u32;
            if pu == 0 {
                continue;
            }
            for he in mesh.cell_neighbor_offsets[u] as usize..mesh.cell_neighbor_offsets[u + 1] as usize {
                let pv = state.cells.polity_id[mesh.cell_neighbor_ids[he] as usize] as u32;
                if pv > 0 && pv != pu {
                    bordering.insert((pu.min(pv), pu.max(pv)));
                }
            }
        }
        bordering
    }

    /// Whether p < q are capitals of bordering polities on one landmass.
    fn capitals_bordering(&self, p: &Settlement, q: &Settlement) -> bool {
        p.id < q.id
            && p.administrative_tier == AdministrativeTier::Capital
            && q.administrative_tier == AdministrativeTier::Capital
            && self.world.land_comp[p.cell_id as usize] == self.world.land_comp[q.cell_id as usize]
            && self.borders(p.polity_id, q.polity_id)
    }

    /// Lines between the pieces holding the capitals of bordering polities: the best candidate
    /// (a link, laid whatever the trade), else a line across from the nearest stations.
    fn join_capital_pieces(&mut self, ends: &[&'a Settlement]) {
        for _round in 0..200 {
            let mut apart: Vec<(u32, u32)> = Vec::new();
            for &p in ends {
                for &q in ends {
                    if self.capitals_bordering(p, q) {
                        let (fp, fq) = (self.world.find(p.id), self.world.find(q.id));
                        if fp != fq {
                            apart.push((fp, fq));
                        }
                    }
                }
            }
            if apart.is_empty() {
                break;
            }
            let apart_ref = &apart;
            let joins = |p: &Plan<'a>, c: &Candidate<'a>| -> bool {
                let (x, y) = (find_ro(&p.world.parent, c.a.id), find_ro(&p.world.parent, c.b.id));
                apart_ref.iter().any(|&(pp, qq)| (x == pp && y == qq) || (x == qq && y == pp))
            };
            if self.lay_best_where(&joins, RailLineKind::Link, None) {
                continue;
            }
            if !apart.iter().any(|&(pp, qq)| self.cross_between(pp, qq, ends)) {
                break;
            }
        }
    }

    /// The line ends of the piece with root `root` (or the root alone).
    fn piece_of(&mut self, root: u32, ends: &[&'a Settlement]) -> Vec<&'a Settlement> {
        let mut on: Vec<&'a Settlement> = Vec::new();
        for &s in ends {
            if self.world.find(s.id) == root {
                on.push(s);
            }
        }
        if on.is_empty() {
            on.push(self.world.settlement_by_id[&root]);
        }
        on
    }

    /// A line from the piece of root `pp_root` to that of `qq_root`, from its stations nearest the
    /// other piece; reported where none keeps the rules. Returns whether one was laid.
    fn cross_between(&mut self, pp_root: u32, qq_root: u32, ends: &[&'a Settlement]) -> bool {
        let pp = self.piece_of(pp_root, ends);
        let qq = self.piece_of(qq_root, ends);
        let world = &self.world;
        let mut starts: Vec<(f64, &'a Settlement)> =
            pp.into_iter().map(|x| (qq.iter().fold(f64::INFINITY, |m, &b| f64::min(m, world.dist(x, b))), x)).collect();
        let tries = RULES.join_tries as usize;
        if starts.len() > tries {
            starts.select_nth_unstable_by(tries, nearer_first);
            starts.truncate(tries);
        }
        starts.sort_unstable_by(nearer_first);
        for (_, a) in starts {
            let Some(path) = self.line_to(a, &qq, 2000.0, true).path else { continue };
            let why = self.rules_hold(&path, true, true);
            if !why.is_empty() {
                self.report.skipped.push(SkippedLine { target_id: a.id, why: format!("join from {}: {}", a.name, why), score: 0.0 });
                continue;
            }
            self.lay_line(path, RailLineKind::Link, None);
            return true;
        }
        let by_id = &self.world.settlement_by_id;
        let why = format!("join {}~{}: no line within the rules", by_id[&pp_root].name, by_id[&qq_root].name);
        self.report.skipped.push(SkippedLine { target_id: pp_root, why, score: 0.0 });
        false
    }

    /// Each land's rail target raised to its laid share, and every candidate scored and queued.
    fn queue_candidates(&mut self, lands: &[i32]) {
        for &land in lands {
            let cur = self.trunks.target_km[&land];
            let v = f64::max(cur, (1.0 + BRANCH_SHARE) * self.corridor.km_on_land.get(&land).copied().unwrap_or(0.0));
            self.trunks.target_km.insert(land, v);
        }
        let mut pq = MinHeap::new();
        let all: Vec<usize> = (0..self.trunks.candidates.len()).collect();
        for (i, s) in self.estimates(&all).into_iter().enumerate() {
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
