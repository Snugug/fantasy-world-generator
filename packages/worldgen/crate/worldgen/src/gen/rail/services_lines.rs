//! Lines read off the pairings, and the steps that change the pairings so lines come out of a fair
//! length (steps 3, 4, 4b, 5 and 5c).

use super::services::Services;
use super::services_rules::{BRANCH_JOIN_MAX_TURN_DEG, JUNCTION_RUN_ON_MAX_TURN_DEG, MIN_STATIONS, THROUGH_RUNNING_MAX_TURN_DEG};
use crate::core::AdministrativeTier;
use rustc_hash::FxHashSet;

/// A chain of pairings: its stations, and the stretches (indexes into `Services.stretches`) between them.
#[derive(Clone, Debug, PartialEq)]
pub struct Line {
    pub stations: Vec<u32>,
    pub stretches: Vec<usize>,
}

impl Line {
    /// The station and stretch at the line's first (`last` false) or last end.
    pub fn end(&self, last: bool) -> (u32, usize) {
        if last {
            (self.stations[self.stations.len() - 1], self.stretches[self.stretches.len() - 1])
        } else {
            (self.stations[0], self.stretches[0])
        }
    }

    pub fn reversed(&self) -> Line {
        Line { stations: self.stations.iter().rev().copied().collect(), stretches: self.stretches.iter().rev().copied().collect() }
    }

    /// Whether the line calls at the minimum number of stations or more.
    pub fn is_long(&self) -> bool {
        unique_count(&self.stations) >= MIN_STATIONS
    }
}

/// The number of distinct ids.
pub fn unique_count(ids: &[u32]) -> usize {
    if ids.len() <= 16 {
        return ids.iter().enumerate().filter(|&(i, x)| !ids[..i].contains(x)).count();
    }
    ids.iter().collect::<FxHashSet<_>>().len()
}

/// The stations the long lines of `lines` call at.
pub fn long_line_stations<'l>(lines: impl IntoIterator<Item = &'l Line>) -> FxHashSet<u32> {
    lines.into_iter().filter(|l| l.is_long()).flat_map(|l| l.stations.iter().copied()).collect()
}

fn shortfall(lines: &[Line]) -> usize {
    lines.iter().map(|l| MIN_STATIONS.saturating_sub(unique_count(&l.stations))).sum()
}

fn tier_rank(t: AdministrativeTier) -> u32 {
    match t {
        AdministrativeTier::Capital => 3,
        AdministrativeTier::Provincial => 2,
        AdministrativeTier::Municipal => 1,
        AdministrativeTier::None => 0,
    }
}

/// The places a line may be cut so both parts keep the minimum: station indexes of a line of `n`.
fn cut_points(n: usize) -> std::ops::Range<usize> {
    MIN_STATIONS - 1..(n + 1).saturating_sub(MIN_STATIONS)
}

impl Services<'_> {
    /// Lines read through the stations, stretches joined end to end where a train runs through.
    pub fn read_lines(&self) -> Vec<Line> {
        let n = self.stretches.len();
        let mut seen = vec![false; n];
        let mut lines: Vec<Line> = Vec::new();
        let mut walk = |seen: &mut Vec<bool>, s0: usize, v0: u32| {
            let mut line = Line { stations: vec![v0], stretches: Vec::new() };
            let (mut s, mut at) = (Some(s0), v0);
            while let Some(su) = s.filter(|&s| !seen[s]) {
                seen[su] = true;
                line.stretches.push(su);
                at = self.other_end(su, at);
                line.stations.push(at);
                s = self.partner_of(su, at);
            }
            lines.push(line);
        };
        for s in 0..n {
            let st = &self.stretches[s];
            for v in [st.a, st.b] {
                if !seen[s] && self.partner_of(s, v).is_none() {
                    walk(&mut seen, s, v);
                }
            }
        }
        for s in 0..n {
            if !seen[s] {
                // A ring: opened at its first hub (or where it is entered).
                let st = &self.stretches[s];
                walk(&mut seen, s, if self.hubs.contains(&st.a) { st.a } else { st.b });
            }
        }
        lines
    }

    /// Steps 3 to 5c on the pairings.
    pub fn services_lines(&mut self) {
        self.lengthen_short_lines();
        // 4. Lines over the caps: cut at the hub where they bend most, keeping both parts long enough.
        self.cut_lines(Self::cut_for_caps);
        // 4b. A line bending too tightly at a station with two tracks ends there, where both parts
        // keep the minimum, the tightest bend first.
        self.cut_lines(Self::cut_at_tight_bend);
        // 5. Where a short line's way on is the free end of another line, the two are one line.
        while let Some((v, e, f)) = self.short_line_join() {
            self.pair(v, e, f);
        }
        self.end_at_important_termini();
    }

    /// 3. Lines too short: the pairing at their ends changed, where that shortens no line overall.
    fn lengthen_short_lines(&mut self) {
        for _ in 0..4 * self.stretches.len() {
            let lines = self.read_lines();
            let before = shortfall(&lines);
            if before == 0 || !self.lengthen_one(&lines, before) {
                break;
            }
        }
    }

    /// Re-pairs one end of the shortest short line it can, keeping the change if it lowers the shortfall.
    fn lengthen_one(&mut self, lines: &[Line], before: usize) -> bool {
        // Fewest stations first (the earlier line among equals).
        let mut short: Vec<(usize, &Line)> = lines.iter().filter(|l| !l.is_long()).enumerate().collect();
        short.sort_unstable_by_key(|&(i, l)| (l.stations.len(), i));
        for (_, line) in short {
            for last in [false, true] {
                let (v, e) = line.end(last);
                if self.partner_of(e, v).is_none() && self.lengthen_at(line, v, e, before) {
                    return true;
                }
            }
        }
        false
    }

    fn lengthen_at(&mut self, line: &Line, v: u32, e: usize, before: usize) -> bool {
        let options =
            self.ways_on(v, e, |f| !line.stretches.contains(&f) && self.runs_on_within(v, e, f, THROUGH_RUNNING_MAX_TURN_DEG));
        for f in options {
            if let Some(held) = self.partner_of(f, v) {
                // Never at the cost of a straighter line, nor a chord that is the way on, by the
                // direct track that dead-ends beside it.
                if self.turn_deg(v, f, held) < self.turn_deg(v, e, f)
                    || (self.dead_ends_beside_chord(v, e) && self.chord_is_way_on(v, held))
                {
                    continue;
                }
            }
            let g = self.unpair(v, f);
            self.pair(v, e, f);
            if shortfall(&self.read_lines()) < before {
                return true;
            }
            self.unpair(v, e);
            if let Some(g) = g {
                self.pair(v, f, g);
            }
        }
        false
    }

    /// Cuts the first line `cut` gives a cut for (unpairing its stretch at its station), until none does.
    fn cut_lines(&mut self, cut: impl Fn(&Self, &Line) -> Option<(u32, usize)>) {
        for _ in 0..self.stretches.len() {
            let Some((v, s)) = self.read_lines().iter().find_map(|l| cut(self, l)) else { break };
            self.unpair(v, s);
        }
    }

    /// Where a line over the caps is cut: among its hubs where it bends most, then nearest the middle.
    fn cut_for_caps(&self, line: &Line) -> Option<(u32, usize)> {
        let caps = self.caps_at(line.stations[0]);
        let km = line.stretches.iter().fold(0.0, |t, &s| t + self.stretches[s].km);
        let n = line.stations.len();
        if n <= caps.stations && km <= caps.km {
            return None;
        }
        let bend = |i: usize| -> f64 { (self.turn_deg(line.stations[i], line.stretches[i - 1], line.stretches[i]) / 10.0).round() };
        let hub = |i: usize| -> f64 { if self.hubs.contains(&line.stations[i]) { 1.0 } else { 0.0 } };
        let mid = (n as f64 - 1.0) / 2.0;
        let at = cut_points(n).min_by(|&i, &j| {
            hub(j).total_cmp(&hub(i))
                .then(bend(j).total_cmp(&bend(i)))
                .then((i as f64 - mid).abs().total_cmp(&(j as f64 - mid).abs()))
        })?;
        Some((line.stations[at], line.stretches[at - 1]))
    }

    /// Where a line bends more than the through-running limit at a station with two tracks, the tightest bend.
    fn cut_at_tight_bend(&self, line: &Line) -> Option<(u32, usize)> {
        let mut at = None;
        let mut worst = THROUGH_RUNNING_MAX_TURN_DEG;
        for i in cut_points(line.stations.len()) {
            let v = line.stations[i];
            if self.legs(v).len() == 2 {
                let bend = self.turn_deg(v, line.stretches[i - 1], line.stretches[i]);
                if bend > worst {
                    worst = bend;
                    at = Some((v, line.stretches[i - 1]));
                }
            }
        }
        at
    }

    /// A short line's free end and the free end of another line it runs on into.
    fn short_line_join(&self) -> Option<(u32, usize, usize)> {
        let lines = self.read_lines();
        let served_by_long = long_line_stations(&lines);
        for line in lines.iter().filter(|l| !l.is_long()) {
            for last in [false, true] {
                let (v, e) = line.end(last);
                if self.partner_of(e, v).is_some() {
                    continue;
                }
                let max_turn = if line.stretches.len() == 1 && self.legs(v).len() == 2 && !served_by_long.contains(&v) {
                    JUNCTION_RUN_ON_MAX_TURN_DEG
                } else {
                    THROUGH_RUNNING_MAX_TURN_DEG
                };
                let free = self.ways_on(v, e, |f| {
                    !line.stretches.contains(&f) && self.partner_of(f, v).is_none() && self.runs_on_within(v, e, f, max_turn)
                });
                if let Some(&f) = free.first() {
                    return Some((v, e, f));
                }
            }
        }
        None
    }

    /// 5c. A line ends at the more important terminus.
    fn end_at_important_termini(&mut self) {
        for _ in 0..self.stretches.len() {
            let Some((j, into, b)) = self.terminus_move() else { break };
            self.unpair(j, into);
            self.pair(j, into, b);
        }
    }

    /// A long line whose next-to-last station `j` has a one-stretch branch to a more important seat
    /// than its terminus: (j, the line's stretch into j, the branch).
    fn terminus_move(&self) -> Option<(u32, usize, usize)> {
        let lines = self.read_lines();
        for (li, line) in lines.iter().enumerate().filter(|(_, l)| l.is_long()) {
            let (st, sr, n) = (&line.stations, &line.stretches, line.stations.len());
            for (term, j, into) in [(st[0], st[1], sr[1]), (st[n - 1], st[n - 2], sr[n - 3])] {
                let branch = lines
                    .iter()
                    .enumerate()
                    .filter(|&(si, stub)| si != li && stub.stretches.len() == 1)
                    .find_map(|(_, stub)| self.branch_to_seat(stub, term, j, into));
                if let Some(b) = branch {
                    return Some((j, into, b));
                }
            }
        }
        None
    }

    /// One-stretch line `stub` from `j` to a seat more important than `term`, that a train on `into` can run on to.
    fn branch_to_seat(&self, stub: &Line, term: u32, j: u32, into: usize) -> Option<usize> {
        let far = if stub.stations[0] == j { stub.stations[1] } else { stub.stations[0] };
        if tier_rank(self.by_id[&far].administrative_tier) < 2 {
            return None;
        }
        let b = stub.stretches[0];
        if !stub.stations.contains(&j) || self.partner_of(b, j).is_some() {
            return None;
        }
        let seat = self.other_end(b, j);
        if self.legs(seat).len() != 1 || !self.more_important(seat, term) {
            return None;
        }
        (self.track_deg(j, into, b) <= THROUGH_RUNNING_MAX_TURN_DEG && self.turn_deg(j, into, b) <= BRANCH_JOIN_MAX_TURN_DEG)
            .then_some(b)
    }

    fn more_important(&self, x: u32, y: u32) -> bool {
        let weight = |id: u32| (tier_rank(self.by_id[&id].administrative_tier), self.pop_of(id));
        let ((tx, px), (ty, py)) = (weight(x), weight(y));
        tx > ty || (tx == ty && px > py)
    }
}
