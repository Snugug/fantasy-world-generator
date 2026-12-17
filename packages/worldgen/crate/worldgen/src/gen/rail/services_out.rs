//! The services themselves, with the stretches each runs over (steps 6, 6b and 6c).

use super::services::Services;
use super::services_lines::{long_line_stations, unique_count, Line};
use super::services_rules::{BRANCH_JOIN_MAX_TURN_DEG, MIN_STATIONS, THROUGH_RUNNING_MAX_TURN_DEG};
use super::services_stubs::Stubs;
use crate::core::AdministrativeTier;
use rustc_hash::FxHashSet;

/// Line `ib` carried on by the stations (and stretches) line `ia` has beyond its end.
struct CarryOn {
    ia: usize,
    ib: usize,
    forward: bool,
    extra: Vec<u32>,
    extra_s: Vec<usize>,
}

impl Services<'_> {
    fn is_seat_station(&self, v: u32) -> bool {
        matches!(self.by_id[&v].administrative_tier, AdministrativeTier::Capital | AdministrativeTier::Provincial)
    }

    /// The services: the lines with short branches run on, lines run on to hubs, lines that carry
    /// another on merged, and short lines that only serve stations long lines serve dropped.
    pub fn services_out(&self, stubs: Stubs) -> Vec<Line> {
        let mut services = self.run_branches_on(stubs);
        self.run_on_to_hubs(&mut services);
        while let Some(c) = self.find_carry_on(&services) {
            let b = &mut services[c.ib];
            if c.forward {
                b.stations.extend_from_slice(&c.extra);
                b.stretches.extend_from_slice(&c.extra_s);
            } else {
                b.stations.splice(0..0, c.extra.into_iter().rev());
                b.stretches.splice(0..0, c.extra_s.into_iter().rev());
            }
            services.remove(c.ia);
        }
        // No short line all of whose stations a line of the minimum serves already.
        let served_by_long = long_line_stations(&services);
        services.retain(|l| l.is_long() || !l.stations.iter().all(|v| served_by_long.contains(v)));
        services
    }

    /// 6. A branch still short runs its trains through onto the line it joins.
    fn run_branches_on(&self, stubs: Stubs) -> Vec<Line> {
        let paired_keys: FxHashSet<&[usize]> =
            stubs.stubs.iter().enumerate().filter(|(i, _)| stubs.used.contains(i)).map(|(_, l)| &l.stretches[..]).collect();
        let read = self.read_lines();
        // Stations a line of the minimum length or more calls at.
        let long_line_at = long_line_stations(stubs.paired.iter().chain(read.iter()));
        let mut services: Vec<Line> = stubs.paired.clone();
        for line in read.iter().filter(|l| !paired_keys.contains(&l.stretches[..])) {
            if line.is_long() {
                services.push(line.clone());
            } else if !(self.is_secondary(line) && line.stations.iter().all(|v| long_line_at.contains(v))) {
                // A triangle's chord is secondary track (R2), unless the station it serves would
                // otherwise have only a shuttle.
                services.push(self.branch_run_on(line).unwrap_or_else(|| line.clone()));
            }
        }
        services
    }

    /// Short line `line` run on to the nearest hub at either end, ending at a seat tried first.
    fn branch_run_on(&self, line: &Line) -> Option<Line> {
        for strict_seats in [true, false] {
            let mut best: Option<Line> = None;
            for ext in [false, true].into_iter().filter_map(|last| self.branch_extension(line, last, strict_seats)) {
                if best.as_ref().is_none_or(|b| ext.stations.len() < b.stations.len()) {
                    best = Some(ext);
                }
            }
            if best.is_some() {
                return best;
            }
        }
        None
    }

    /// `line` run on from its first (`last` false) or last end along the line it joins to a hub,
    /// where it reaches one with the minimum of stations.
    fn branch_extension(&self, line: &Line, last: bool, strict_seats: bool) -> Option<Line> {
        let (v, e) = line.end(last);
        let limit = if strict_seats && self.is_seat_station(v) { THROUGH_RUNNING_MAX_TURN_DEG } else { BRANCH_JOIN_MAX_TURN_DEG };
        let onto = *self.ways_on(v, e, |f| !line.stretches.contains(&f) && self.runs_on_within(v, e, f, limit)).first()?;
        let mut ext = if last { line.clone() } else { line.reversed() };
        let (mut s, mut at) = (Some(onto), v);
        while let Some(cur) = s.filter(|s| !ext.stretches.contains(s)) {
            at = self.other_end(cur, at);
            if ext.stations.contains(&at) {
                return None;
            }
            ext.stretches.push(cur);
            ext.stations.push(at);
            if ext.stations.len() >= MIN_STATIONS && self.hubs.contains(&at) {
                return Some(ext);
            }
            // On along the line it joined; where that line was cut for length, on along the
            // straightest track that runs on.
            s = self.partner_of(cur, at).or_else(|| {
                let limit = if ext.stations.len() < MIN_STATIONS { BRANCH_JOIN_MAX_TURN_DEG } else { THROUGH_RUNNING_MAX_TURN_DEG };
                self.ways_on(at, cur, |f| self.carries_on(at, cur, f, limit)).first().copied()
            });
        }
        None
    }

    /// 6b. Lines share track: a line that ends at a junction where its track runs on smoothly runs on
    /// along that track to the next hub, within the length caps.
    fn run_on_to_hubs(&self, services: &mut [Line]) {
        for line in services.iter_mut() {
            for last in [false, true] {
                let Some((mut add_s, mut add_v)) = self.hub_run_on(line, last) else { continue };
                if last {
                    line.stretches.extend_from_slice(&add_s);
                    line.stations.extend_from_slice(&add_v);
                } else {
                    add_s.reverse();
                    add_v.reverse();
                    line.stretches.splice(0..0, add_s);
                    line.stations.splice(0..0, add_v);
                }
            }
        }
    }

    /// The stretches and stations `line` runs on over from its junction end to the next hub.
    fn hub_run_on(&self, line: &Line, last: bool) -> Option<(Vec<usize>, Vec<u32>)> {
        let (v, e) = line.end(last);
        if self.legs(v).len() < 3 {
            return None;
        }
        let ways = self.ways_on(v, e, |f| {
            !line.stretches.contains(&f) && !self.is_chord(f) && self.runs_on_within(v, e, f, THROUGH_RUNNING_MAX_TURN_DEG)
        });
        let (mut add_s, mut add_v): (Vec<usize>, Vec<u32>) = (Vec::new(), Vec::new());
        let (mut s, mut at) = (Some(*ways.first()?), v);
        while let Some(cur) = s.filter(|s| !line.stretches.contains(s) && !add_s.contains(s)) {
            let next_at = self.other_end(cur, at);
            // Within the length caps (R15).
            if line.stations.contains(&next_at)
                || add_v.contains(&next_at)
                || unique_count(&line.stations) + add_v.len() + 1 > self.caps_at(v).stations
            {
                return None;
            }
            add_s.push(cur);
            add_v.push(next_at);
            at = next_at;
            if self.hubs.contains(&at) || self.legs(at).len() != 2 {
                return Some((add_s, add_v));
            }
            // Through a plain station the track carries on into its one other track, where trains run on.
            s = self.legs(at).iter().map(|l| l.s).find(|&f| f != cur).filter(|&o| self.track_deg(at, cur, o) <= THROUGH_RUNNING_MAX_TURN_DEG);
        }
        None
    }

    /// 6c. One line, not two: a line that is a run of another line's stations plus stations beyond the
    /// other's end is that other line, carried on (the longest overlap first).
    fn find_carry_on(&self, services: &[Line]) -> Option<CarryOn> {
        for (ia, line) in services.iter().enumerate() {
            for last in [false, true] {
                // Read a so that its overlap comes first and its own continuation `extra` last.
                let a = if last { line.clone() } else { line.reversed() };
                for k in (1..a.stations.len().saturating_sub(1)).rev() {
                    if let Some(c) = self.carry_on_at(services, ia, &a, k) {
                        return Some(c);
                    }
                }
            }
        }
        None
    }

    /// A line other than `ia` that ends with `a`'s first `k + 1` stations, over the same track, and
    /// takes `a`'s stations beyond them within its caps.
    fn carry_on_at(&self, services: &[Line], ia: usize, a: &Line, k: usize) -> Option<CarryOn> {
        let (rest, rest_s) = (&a.stations[..=k], &a.stretches[..k]);
        let (extra, extra_s) = (&a.stations[k + 1..], &a.stretches[k..]);
        for (ib, b) in services.iter().enumerate() {
            if ib == ia
                || b.stations.len() + extra.len() > self.caps_at(b.stations[0]).stations
                || extra.iter().any(|v| b.stations.contains(v))
            {
                continue;
            }
            for forward in [true, false] {
                if ends_with(&b.stations, rest, forward) && ends_with(&b.stretches, rest_s, forward) {
                    return Some(CarryOn { ia, ib, forward, extra: extra.to_vec(), extra_s: extra_s.to_vec() });
                }
            }
        }
        None
    }
}

/// Whether `xs` (read backwards unless `forward`) ends with `tail`.
fn ends_with<T: PartialEq>(xs: &[T], tail: &[T], forward: bool) -> bool {
    if forward {
        xs.ends_with(tail)
    } else {
        tail.len() <= xs.len() && xs[..tail.len()].iter().rev().eq(tail)
    }
}
