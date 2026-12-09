//! Port of packages/generator/src/rail/services-lines.ts.

use super::services::Services;
use super::services_network::js_or;
use super::services_rules::{BRANCH_JOIN_MAX_TURN_DEG, JUNCTION_RUN_ON_MAX_TURN_DEG, MIN_STATIONS, THROUGH_RUNNING_MAX_TURN_DEG};
use crate::core::AdministrativeTier;
use fmg_js::sort::v8_sort_copy;
use rustc_hash::FxHashSet;

// ---- 2. Lines: chains of pairings, from each free end (and round each ring, from a hub).
#[derive(Clone, Debug, PartialEq)]
pub struct Line {
    pub stations: Vec<u32>,
    /// Stretch indexes (into `Services.start.stretches`).
    pub stretches: Vec<usize>,
}

/// `new Set(ids).size`.
pub fn unique_count(ids: &[u32]) -> usize {
    if ids.len() <= 16 {
        let mut n = 0;
        for (i, x) in ids.iter().enumerate() {
            if !ids[..i].contains(x) {
                n += 1;
            }
        }
        return n;
    }
    ids.iter().collect::<FxHashSet<_>>().len()
}

fn shortfall(lines: &[Line]) -> usize {
    lines.iter().map(|l| MIN_STATIONS.saturating_sub(unique_count(&l.stations))).sum()
}

/// `TIER_RANK[tier] ?? 0`.
fn tier_rank(t: AdministrativeTier) -> u32 {
    match t {
        AdministrativeTier::Capital => 3,
        AdministrativeTier::Provincial => 2,
        AdministrativeTier::Municipal => 1,
        AdministrativeTier::None => 0,
    }
}

impl<'a> Services<'a> {
    /// `readLines`: lines read through the stations, stretches joined end to end where a train runs through.
    pub fn read_lines(&self) -> Vec<Line> {
        let n = self.start.stretches.len();
        let mut seen = vec![false; n];
        let mut lines: Vec<Line> = Vec::new();
        let mut walk = |seen: &mut Vec<bool>, s0: usize, v0: u32| {
            let mut line = Line { stations: vec![v0], stretches: Vec::new() };
            let mut s = s0 as i32;
            let mut at = v0;
            while s >= 0 && !seen[s as usize] {
                let su = s as usize;
                seen[su] = true;
                line.stretches.push(su);
                at = self.other_end(su, at);
                line.stations.push(at);
                s = self.partner_of(su, at);
            }
            lines.push(line);
        };
        for s in 0..n {
            if seen[s] {
                continue;
            }
            let st = &self.start.stretches[s];
            for v in [st.a, st.b] {
                if !seen[s] && self.partner_of(s, v) == -1 {
                    walk(&mut seen, s, v);
                }
            }
        }
        for s in 0..n {
            if seen[s] {
                continue;
            }
            // A ring: opened at its first hub (or where it is entered).
            let st = &self.start.stretches[s];
            let v = if self.network.hubs.contains(&st.a) { st.a } else { st.b };
            walk(&mut seen, s, v);
        }
        lines
    }

    /// `servicesLines`: steps 3, 4, 4b, 5 and 5c on the pairings.
    pub fn services_lines(&mut self) {
        let n_stretches = self.start.stretches.len();
        // ---- 3. Lines too short: the pairing at their ends changed, where that shortens no line overall.
        for _round in 0..4 * n_stretches {
            let lines = self.read_lines();
            let before = shortfall(&lines);
            if before == 0 {
                break;
            }
            let mut improved = false;
            let mut short_ones: Vec<usize> = (0..lines.len()).filter(|&i| unique_count(&lines[i].stations) < MIN_STATIONS).collect();
            v8_sort_copy(&mut short_ones, |x, y| lines[x].stations.len() as f64 - lines[y].stations.len() as f64);
            for &li in &short_ones {
                let line = &lines[li];
                let ends = [
                    (line.stations[0], line.stretches[0]),
                    (line.stations[line.stations.len() - 1], line.stretches[line.stretches.len() - 1]),
                ];
                for (v, e) in ends {
                    if self.partner_of(e, v) != -1 {
                        continue;
                    }
                    let mut all: Vec<usize> =
                        self.legs(v).iter().map(|l| l.s).filter(|&f| f != e && !line.stretches.contains(&f)).collect();
                    self.sort_by_turn(v, e, &mut all);
                    // Within the turn limit only.
                    let options: Vec<usize> = all
                        .into_iter()
                        .filter(|&f| self.runs_on(v, e, f) && self.turn_deg(v, e, f) <= THROUGH_RUNNING_MAX_TURN_DEG)
                        .collect();
                    for f in options {
                        // Never at the cost of a straighter line.
                        let held = self.partner_of(f, v);
                        if held >= 0 && self.turn_deg(v, f, held as usize) < self.turn_deg(v, e, f) {
                            continue;
                        }
                        // Nor a chord that is the way on, by the direct track that dead-ends beside it.
                        if held >= 0 && self.dead_ends_beside_chord(v, e) && self.chord_is_way_on(v, held as usize) {
                            continue;
                        }
                        let g = self.unpair(v, f);
                        self.pair(v, e, f);
                        if shortfall(&self.read_lines()) < before {
                            improved = true;
                            break;
                        }
                        self.unpair(v, e);
                        if g >= 0 {
                            self.pair(v, f, g as usize);
                        }
                    }
                    if improved {
                        break;
                    }
                }
                if improved {
                    break;
                }
            }
            if !improved {
                break;
            }
        }
        // ---- 4. Lines over the caps: cut at the hub where they bend most, keeping both parts long enough.
        for _round in 0..n_stretches {
            let mut cut = false;
            for line in self.read_lines() {
                let caps = self.caps_at(line.stations[0]);
                let km = line.stretches.iter().fold(0.0, |t, &s| t + self.start.stretches[s].km);
                let n = line.stations.len();
                if n as f64 <= caps.stations && km <= caps.km {
                    continue;
                }
                let min = MIN_STATIONS as i64;
                // Where the line bends most among its hubs, then nearest the middle.
                let bend = |i: usize| -> f64 { self.turn_deg(line.stations[i], line.stretches[i - 1], line.stretches[i]) };
                let mut cand: Vec<usize> = (0..n).filter(|&i| i as i64 >= min - 1 && i as i64 <= n as i64 - min).collect();
                let hub = |i: usize| -> f64 { if self.network.hubs.contains(&line.stations[i]) { 1.0 } else { 0.0 } };
                let mid = (n as f64 - 1.0) / 2.0;
                v8_sort_copy(&mut cand, |i, j| {
                    js_or(
                        js_or(hub(j) - hub(i), fmg_js::round(bend(j) / 10.0) - fmg_js::round(bend(i) / 10.0)),
                        (i as f64 - mid).abs() - (j as f64 - mid).abs(),
                    )
                });
                let Some(&at) = cand.first() else { continue };
                self.unpair(line.stations[at], line.stretches[at - 1]);
                cut = true;
                break;
            }
            if !cut {
                break;
            }
        }
        // ---- 4b. A line bending too tightly at a station with two tracks ends there, where both
        // parts keep the minimum, the tightest bend first.
        for _round in 0..n_stretches {
            let mut cut = false;
            for line in self.read_lines() {
                let min = MIN_STATIONS as i64;
                let n = line.stations.len() as i64;
                let mut at: i64 = -1;
                let mut worst = THROUGH_RUNNING_MAX_TURN_DEG;
                let mut i = min - 1;
                while i <= n - min {
                    let iu = i as usize;
                    let v = line.stations[iu];
                    if self.legs(v).len() == 2 {
                        let bend = self.turn_deg(v, line.stretches[iu - 1], line.stretches[iu]);
                        if bend > worst {
                            worst = bend;
                            at = i;
                        }
                    }
                    i += 1;
                }
                if at < 0 {
                    continue;
                }
                self.unpair(line.stations[at as usize], line.stretches[at as usize - 1]);
                cut = true;
                break;
            }
            if !cut {
                break;
            }
        }
        // Where a short line's way on is the free end of another line, the two are one line.
        let mut joined = true;
        while joined {
            joined = false;
            let current_lines = self.read_lines();
            let mut served_by_long_now: FxHashSet<u32> = FxHashSet::default();
            for l in &current_lines {
                if unique_count(&l.stations) >= MIN_STATIONS {
                    served_by_long_now.extend(l.stations.iter().copied());
                }
            }
            for line in &current_lines {
                if unique_count(&line.stations) >= MIN_STATIONS {
                    continue;
                }
                for side in [0, 1] {
                    let v = if side == 1 { line.stations[line.stations.len() - 1] } else { line.stations[0] };
                    let e = if side == 1 { line.stretches[line.stretches.len() - 1] } else { line.stretches[0] };
                    if self.partner_of(e, v) != -1 {
                        continue;
                    }
                    let max_turn = if line.stretches.len() == 1 && self.legs(v).len() == 2 && !served_by_long_now.contains(&v) {
                        JUNCTION_RUN_ON_MAX_TURN_DEG
                    } else {
                        THROUGH_RUNNING_MAX_TURN_DEG
                    };
                    let mut free: Vec<usize> = self
                        .legs(v)
                        .iter()
                        .map(|l| l.s)
                        .filter(|&f| {
                            f != e
                                && !line.stretches.contains(&f)
                                && self.partner_of(f, v) == -1
                                && self.runs_on(v, e, f)
                                && self.turn_deg(v, e, f) <= max_turn
                        })
                        .collect();
                    self.sort_by_turn(v, e, &mut free);
                    let Some(&free) = free.first() else { continue };
                    self.pair(v, e, free);
                    joined = true;
                    break;
                }
                if joined {
                    break;
                }
            }
        }
        // ---- 5c. A line ends at the more important terminus.
        let weight = |s: &Self, id: u32| -> (u32, f64) { (tier_rank(s.start.by_id[&id].administrative_tier), s.pop_of(id)) };
        let more_important = |s: &Self, x: u32, y: u32| -> bool {
            let (tx, px) = weight(s, x);
            let (ty, py) = weight(s, y);
            tx > ty || (tx == ty && px > py)
        };
        for _round in 0..n_stretches {
            let mut moved = false;
            let lines = self.read_lines();
            for (li, line) in lines.iter().enumerate() {
                if moved || unique_count(&line.stations) < MIN_STATIONS {
                    continue;
                }
                for side in [0, 1] {
                    if moved {
                        break;
                    }
                    let n = line.stations.len();
                    let term = if side == 0 { line.stations[0] } else { line.stations[n - 1] };
                    let j = if side == 0 { line.stations[1] } else { line.stations[n - 2] };
                    let into = if side == 0 { line.stretches[1] } else { line.stretches[n - 3] };
                    for (si, stub) in lines.iter().enumerate() {
                        if si == li || stub.stretches.len() != 1 {
                            continue;
                        }
                        let far = if stub.stations[0] == j { stub.stations[1] } else { stub.stations[0] };
                        if tier_rank(self.start.by_id[&far].administrative_tier) < 2 {
                            continue;
                        }
                        let b = stub.stretches[0];
                        if !stub.stations.contains(&j) || self.partner_of(b, j) != -1 {
                            continue;
                        }
                        let seat = self.other_end(b, j);
                        if self.legs(seat).len() != 1 || !more_important(self, seat, term) {
                            continue;
                        }
                        if self.track_deg(j, into, b) > THROUGH_RUNNING_MAX_TURN_DEG || self.turn_deg(j, into, b) > BRANCH_JOIN_MAX_TURN_DEG {
                            continue;
                        }
                        self.unpair(j, into);
                        self.pair(j, into, b);
                        moved = true;
                        break;
                    }
                }
            }
            if !moved {
                break;
            }
        }
    }
}
