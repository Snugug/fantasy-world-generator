//! The last try at joining two capitals: the same lines, each allowed to pass a village it cannot
//! call at without calling there.

use crate::core::Settlement;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_calls::is_calling_place;
use crate::gen::rail::plan_seats::find_ro;
use crate::gen::rail::report::{RailLineKind, RelaxedJoin, SkippedLine, VillagesPassed};
use crate::gen::rail::rules::RAIL_PLAN_RULES;

/// One of the last resort's tries.
enum Attempt<'a> {
    /// The trunk candidate at this index.
    Route(usize),
    /// A line from this station to the other capital's piece.
    LineTo(&'a Settlement),
}

impl<'a> Plan<'a> {
    /// Tries the candidates between the pieces (roots `roots`), best first, then lines from
    /// `starts`, each passing the villages it winds into. Returns whether one joined them.
    pub(crate) fn join_last_resort(
        &mut self,
        p: &'a Settlement,
        q: &'a Settlement,
        roots: (u32, u32),
        starts: &[&'a Settlement],
        piece_q: &[&'a Settlement],
    ) -> bool {
        self.legs.villages_passed_as_last_resort = true;
        self.crowding.rings_are_no_journey = true;
        let (pp, qq) = roots;
        let cands: Vec<usize> = (0..self.trunks.candidates.len())
            .filter(|&ci| {
                let c = &self.trunks.candidates[ci];
                let (ra, rb) = (find_ro(&self.world.parent, c.a.id), find_ro(&self.world.parent, c.b.id));
                (ra == pp && rb == qq) || (ra == qq && rb == pp)
            })
            .collect();
        // Dearest estimate first (the lower index among equals); each estimated once.
        let mut cands: Vec<(usize, f64)> = cands.into_iter().map(|ci| (ci, self.estimate(&self.trunks.candidates[ci]))).collect();
        cands.sort_unstable_by(|x, y| y.1.total_cmp(&x.1).then(x.0.cmp(&y.0)));
        let tries: Vec<Attempt<'a>> = cands.into_iter().map(|(ci, _)| Attempt::Route(ci)).chain(starts.iter().map(|&a| Attempt::LineTo(a))).collect();
        let joined = tries.iter().any(|at| self.last_resort_join(p, q, at, piece_q));
        self.legs.villages_to_pass.clear();
        self.legs.villages_passed_as_last_resort = false;
        self.crowding.rings_are_no_journey = false;
        joined
    }

    fn attempt(&mut self, at: &Attempt<'a>, piece_q: &[&'a Settlement]) -> Option<Vec<u32>> {
        match *at {
            Attempt::Route(ci) => self.route_candidate(ci),
            Attempt::LineTo(a) => self.line_to_path(a, piece_q),
        }
    }

    /// Villages a stretch of `path` winds into (over 1.33 times the straight way) that are no
    /// line end, station or calling place.
    fn winding_villages(&self, path: &[u32]) -> Vec<&'a Settlement> {
        let mut out: Vec<&'a Settlement> = Vec::new();
        let line_ends = [path[0], path[path.len() - 1]];
        for (lo, hi) in self.world.split_ranges_at_stations(path) {
            let seg = &path[lo..=hi];
            let a = self.world.settlement_by_cell[&seg[0]];
            let b = self.world.settlement_by_cell[&seg[seg.len() - 1]];
            if self.world.path_meters(seg) <= 1.33 * self.world.dist(a, b) {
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

    /// The attempt's line, tried again passing each village it winds into.
    fn passing_winding_villages(&mut self, at: &Attempt<'a>, piece_q: &[&'a Settlement]) -> Option<Vec<u32>> {
        let mut path = self.attempt(at, piece_q);
        let mut more = 0.0;
        while more < RAIL_PLAN_RULES.last_resort_pass_tries {
            let Some(p) = path.as_ref() else { break };
            let wind: Vec<&'a Settlement> =
                self.winding_villages(p).into_iter().filter(|x| !self.legs.villages_to_pass.contains(&x.id)).collect();
            if wind.is_empty() {
                break;
            }
            self.legs.villages_to_pass.extend(wind.iter().map(|x| x.id));
            path = self.attempt(at, piece_q);
            more += 1.0;
        }
        path
    }

    /// One last-resort try; laid (and reported) if it keeps the rules. Returns whether it was.
    fn last_resort_join(&mut self, p: &'a Settlement, q: &'a Settlement, at: &Attempt<'a>, piece_q: &[&'a Settlement]) -> bool {
        self.legs.villages_to_pass.clear();
        let path = self.passing_winding_villages(at, piece_q);
        let passing = if self.legs.villages_to_pass.is_empty() {
            String::new()
        } else {
            let names: Vec<&str> = self.legs.villages_to_pass.iter().map(|id| self.world.settlement_by_id[id].name.as_str()).collect();
            format!(" passing {}", names.join(", "))
        };
        let tag = format!("join {}–{} as a last resort{passing}", p.name, q.name);
        let why = match path {
            None => "no line".to_string(),
            Some(path) => {
                let broken = self.rules_hold(&path, true, true);
                if broken.is_empty() {
                    return self.lay_last_resort(p, q, path, &tag);
                }
                broken
            }
        };
        self.report.skipped.push(SkippedLine { target_id: p.id, why: format!("{tag}: {why}"), score: 0.0 });
        false
    }

    /// Lays `path` if it passes villages and nothing else (no seat or town, no village with a
    /// station, no more than the tries allow) and no stretch of it winds. Returns whether it did.
    fn lay_last_resort(&mut self, p: &'a Settlement, q: &'a Settlement, path: Vec<u32>, tag: &str) -> bool {
        let passed: Vec<&'a Settlement> = self.places_passed(&path).into_iter().map(|n| n.s).collect();
        let names: Vec<&str> = passed.iter().map(|x| x.name.as_str()).collect();
        if passed.is_empty()
            || passed.len() as f64 > RAIL_PLAN_RULES.last_resort_pass_tries
            || passed.iter().any(|x| is_calling_place(x) || self.world.stations.contains(&x.id))
        {
            let list = if names.is_empty() { "nothing".to_string() } else { names.join(", ") };
            self.report.skipped.push(SkippedLine { target_id: p.id, why: format!("{tag}: passes {list}"), score: 0.0 });
            return false;
        }
        // No stretch of it winds (the limit routeLine straightens to).
        let by_cell = &self.world.settlement_by_cell;
        let winds = self.world.split_ranges_at_stations(&path).into_iter().any(|(lo, hi)| {
            let seg = &path[lo..=hi];
            self.world.path_meters(seg) > 1.33 * self.world.dist(by_cell[&seg[0]], by_cell[&seg[seg.len() - 1]])
        });
        if winds {
            let why = format!("join {}–{} passing {}: a stretch winds", p.name, q.name, names.join(", "));
            self.report.skipped.push(SkippedLine { target_id: p.id, why, score: 0.0 });
            return false;
        }
        let village_ids: Vec<u32> = passed.iter().map(|x| x.id).collect();
        let station_ids: Vec<u32> = self.stops_on(&path).iter().map(|x| x.id).collect();
        self.lay_line(path, RailLineKind::Link, Some(p.id));
        let report = &mut self.report;
        report.relaxed_joins.get_or_insert_with(Vec::new).push(RelaxedJoin { seat_id: p.id, station_ids: station_ids.clone() });
        report.villages_passed.get_or_insert_with(Vec::new).push(VillagesPassed { capital_ids: [p.id, q.id], village_ids, station_ids });
        true
    }
}
