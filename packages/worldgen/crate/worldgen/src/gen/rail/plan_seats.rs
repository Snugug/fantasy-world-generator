//! Capitals joined to their neighbours (plan_last_resort.rs has the last try), and capitals at
//! the end of a line run on through.

use rustc_hash::FxHashMap;

use crate::core::{AdministrativeTier, Settlement};
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_calls::{larger_first, nearer_first};
use crate::gen::rail::plan_route_line::RouteLineOpts;
use crate::gen::rail::plan_trunks::Candidate;
use crate::gen::rail::plan_world::pair_key_of;
use crate::gen::rail::replan_state::LateBan;
use crate::gen::rail::report::{RailLineKind, RelaxedJoin, SkippedLine};
use crate::gen::rail::rules::RAIL_PLAN_RULES;
use crate::math::dot;

/// The union-find root of `x` without path compression (the same root `find` gives).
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

impl<'a> Plan<'a> {
    /// Joins bordering capitals, then runs capitals at the end of a line on through.
    pub fn plan_seats(&mut self) {
        let capitals: Vec<&'a Settlement> = self.world.capitals.clone();
        for _round in 0..40 {
            let mut joined = false;
            for &p in &capitals {
                for &q in &capitals {
                    if self.capitals_apart(p, q) {
                        joined = self.join_capitals(p, q, joined);
                    }
                }
            }
            if !joined {
                break;
            }
        }
        for &c in &capitals {
            self.run_on_capital(c);
        }
    }

    /// Whether bordering capitals p < q on one landmass both have rail and are not joined.
    fn capitals_apart(&mut self, p: &Settlement, q: &Settlement) -> bool {
        let lc = &self.world.land_comp;
        if p.id >= q.id || lc[p.cell_id as usize] != lc[q.cell_id as usize] || !self.borders(p.polity_id, q.polity_id) {
            return false;
        }
        self.world.stations.contains(&p.id) && self.world.stations.contains(&q.id) && self.world.find(p.id) != self.world.find(q.id)
    }

    /// The best candidate between the two capitals' pieces, else a line across from the nearest
    /// stations, else a second try or a last resort while nothing joined this round
    /// (`joined`). Returns whether anything is joined this round.
    fn join_capitals(&mut self, p: &'a Settlement, q: &'a Settlement, mut joined: bool) -> bool {
        let pp = self.world.find(p.id);
        let qq = self.world.find(q.id);
        let want = move |plan: &Plan<'a>, c: &Candidate<'a>| -> bool {
            let (ra, rb) = (find_ro(&plan.world.parent, c.a.id), find_ro(&plan.world.parent, c.b.id));
            (ra == pp && rb == qq) || (ra == qq && rb == pp)
        };
        if self.lay_best_where(&want, RailLineKind::Link, None) {
            return true;
        }
        let (starts, piece_q) = self.capital_pieces(p, pp, qq);
        let mut tried_paths: Vec<Option<Vec<u32>>> = Vec::with_capacity(starts.len());
        for &a in &starts {
            let path = self.line_to_path(a, &piece_q);
            if let Some(ref p_cells) = path {
                if self.rules_hold(p_cells, true, true).is_empty() {
                    self.lay_line(path.unwrap(), RailLineKind::Link, None);
                    joined = true;
                    break;
                }
            }
            tried_paths.push(path);
        }
        if !joined && self.world.find(p.id) != self.world.find(q.id) {
            joined = self.join_relaxed(p, &starts, &tried_paths);
        }
        if !joined && self.world.find(p.id) != self.world.find(q.id) {
            joined = self.join_last_resort(p, q, (pp, qq), &starts, &piece_q);
        }
        if !joined {
            let why = format!("join {}–{}: no line within the rules", p.name, q.name);
            self.report.skipped.push(SkippedLine { target_id: p.id, why, score: 0.0 });
        }
        joined
    }

    /// The stations of p's piece (root `pp`) nearest q's piece (root `qq`), and q's piece, on p's landmass.
    fn capital_pieces(&mut self, p: &Settlement, pp: u32, qq: u32) -> (Vec<&'a Settlement>, Vec<&'a Settlement>) {
        let on_land = self.on_land_stations(self.world.land_comp[p.cell_id as usize]);
        let mut piece_q: Vec<&'a Settlement> = Vec::new();
        for &s in &on_land {
            if self.world.find(s.id) == qq {
                piece_q.push(s);
            }
        }
        let mut piece_p: Vec<&'a Settlement> = Vec::new();
        for &s in &on_land {
            if self.world.find(s.id) == pp {
                piece_p.push(s);
            }
        }
        let world = &self.world;
        let mut near_p: Vec<(f64, &'a Settlement)> =
            piece_p.into_iter().map(|x| (piece_q.iter().fold(f64::INFINITY, |m, b| f64::min(m, world.dist(x, b))), x)).collect();
        let tries = RAIL_PLAN_RULES.join_tries as usize;
        if near_p.len() > tries {
            near_p.select_nth_unstable_by(tries, nearer_first);
            near_p.truncate(tries);
        }
        near_p.sort_unstable_by(nearer_first);
        (near_p.into_iter().map(|(_, x)| x).collect(), piece_q)
    }

    /// A line from `a` to the nearest station of `piece_q`.
    pub(crate) fn line_to_path(&mut self, a: &'a Settlement, piece_q: &[&'a Settlement]) -> Option<Vec<u32>> {
        self.line_to(a, piece_q, 2000.0, true).path
    }

    /// A second try held as a seat's late line, checked on the drawn network after.
    fn join_relaxed(&mut self, p: &'a Settlement, starts: &[&'a Settlement], tried_paths: &[Option<Vec<u32>>]) -> bool {
        self.crowding.rings_are_no_journey = true;
        let mut joined = false;
        for (&a, cached) in starts.iter().zip(tried_paths.iter()) {
            if self.args.late_banned.contains(&LateBan::To(p.id, a.id)) {
                continue;
            }
            let Some(path) = cached else { continue };
            if !self.rules_hold(path, true, true).is_empty() {
                continue;
            }
            let station_ids: Vec<u32> = self.stops_on(path).iter().map(|x| x.id).collect();
            self.lay_line(path.clone(), RailLineKind::Link, Some(p.id));
            self.report.relaxed_joins.get_or_insert_with(Vec::new).push(RelaxedJoin { seat_id: p.id, station_ids });
            joined = true;
            break;
        }
        self.crowding.rings_are_no_journey = false;
        joined
    }

    /// A capital at the end of a line runs on through: a line carrying straight on from it to a
    /// place beyond, or, where none runs straight on, a head-on terminus.
    fn run_on_capital(&mut self, c: &'a Settlement) {
        let first_nb = match self.world.rail_graph.node_neighbors.get(&c.cell_id) {
            Some(nbs) if nbs.len() == 1 => *nbs.first().unwrap(),
            _ => return,
        };
        let back = self.world.dir_of(c.cell_id, first_nb);
        let land = self.world.land_comp[c.cell_id as usize];
        let on_land: Vec<&'a Settlement> = self.calls.settlements_on_land.get(&land).cloned().unwrap_or_default();
        if let Some(path) = self.capital_run_on(c, &on_land, back, -0.2) {
            self.lay_line(path, RailLineKind::Main, None);
            return;
        }
        if self.legs.head_on_left == 0 {
            return;
        }
        self.world.rail_graph.head_on.insert(c.cell_id);
        match self.capital_run_on(c, &on_land, back, 0.5) {
            Some(path) => {
                self.lay_line(path, RailLineKind::Main, None);
                self.legs.head_on_left -= 1;
            }
            None => {
                self.world.rail_graph.head_on.remove(&c.cell_id);
            }
        }
    }

    /// The line from capital `c` on to the nearest of its end goals (away from `back` past `limit`), if it keeps the rules.
    fn capital_run_on(&mut self, c: &'a Settlement, on_land: &[&'a Settlement], back: [f64; 2], limit: f64) -> Option<Vec<u32>> {
        let goals = self.end_goals(c, on_land, back, limit);
        let near = || goals.iter().map(|(x, _)| self.world.settlement_by_cell[x]).map(|x| (self.world.dist(x, c), x));
        let (_, nearest) = near().min_by(nearer_first)?;
        let (_, farthest) = near().max_by(nearer_first)?;
        let band = self.gap_corridor(c, farthest);
        let path = self.route_line(&[c, nearest], Some(band), &RouteLineOpts { end_goals: Some(&goals), ..Default::default() }).path?;
        (self.rules_hold(&path, true, true).is_empty() && !self.ends_crowding(&path)).then_some(path)
    }

    /// Places 40–300 km off that may end a line or have a station, away from `back` (`dot > limit`
    /// excluded), each with goal cost `d * 0.3`, by cell.
    fn end_goals(&self, c: &'a Settlement, on_land: &[&'a Settlement], back: [f64; 2], limit: f64) -> Vec<(u32, f64)> {
        let mut goals: Vec<(u32, f64)> = Vec::new();
        for &t in on_land {
            if t.id == c.id || !(self.is_line_end(t) || self.world.stations.contains(&t.id)) {
                continue;
            }
            if self.args.crowding_lines.contains(&pair_key_of(c.id, t.id)) {
                continue;
            }
            let d = self.world.dist(c, t);
            if d < 40_000.0 || d > 300_000.0 || dot(self.world.dir_of(c.cell_id, t.cell_id), back) > limit {
                continue;
            }
            goals.push((t.cell_id, d * 0.3));
        }
        goals
    }
}

impl<'a> Plan<'a> {
    /// Provincial seats without rail while a place of theirs under 5,000 on their landmass ends a
    /// line, for the second pass, largest first.
    pub(crate) fn seats_passed_over(&self) -> Vec<&'a Settlement> {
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
                            && self.world.joined_stations(id).len() == 1
                    })
            })
            .collect();
        out.sort_unstable_by(larger_first);
        out
    }
}
