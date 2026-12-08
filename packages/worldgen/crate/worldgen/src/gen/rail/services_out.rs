//! Port of packages/generator/src/rail/services-out.ts.

use super::services::Services;
use super::services_lines::{unique_count, Line};
use super::services_rules::{BRANCH_JOIN_MAX_TURN_DEG, MIN_STATIONS, THROUGH_RUNNING_MAX_TURN_DEG};
use crate::core::AdministrativeTier;
use rustc_hash::FxHashSet;

fn reversed(l: &Line) -> Line {
    Line { stations: l.stations.iter().rev().copied().collect(), stretches: l.stretches.iter().rev().copied().collect() }
}

/// `xs.every((x, j) => ys[ys.length - xs.length + j] === x)` (reading past either end is `undefined`).
fn ends_with<T: PartialEq>(ys: &[T], xs: &[T]) -> bool {
    let off = ys.len() as i64 - xs.len() as i64;
    xs.iter().enumerate().all(|(j, x)| {
        let i = off + j as i64;
        i >= 0 && ys.get(i as usize) == Some(x)
    })
}

impl<'a> Services<'a> {
    fn is_seat_station(&self, v: u32) -> bool {
        let t = self.start.by_id[&v].administrative_tier;
        t == AdministrativeTier::Capital || t == AdministrativeTier::Provincial
    }

    /// `servicesOut`: the services themselves, with the stretches each runs over (steps 6, 6b, 6c).
    pub fn services_out(&self) -> Vec<Line> {
        let stubs = &self.stubs;
        let paired_stretch_key: FxHashSet<Vec<usize>> = stubs
            .stubs
            .iter()
            .enumerate()
            .filter(|(i, _)| stubs.used_stub.contains(i))
            .map(|(_, l)| l.stretches.clone())
            .collect();
        // ---- 6. A branch still short runs its trains through onto the line it joins.
        // Stations a line of the minimum length or more calls at.
        let mut long_line_at: FxHashSet<u32> = FxHashSet::default();
        let read = self.read_lines();
        for l in stubs.paired.iter().chain(read.iter()) {
            if unique_count(&l.stations) >= MIN_STATIONS {
                long_line_at.extend(l.stations.iter().copied());
            }
        }
        let mut services: Vec<Line> = stubs.paired.clone();
        for line in self.read_lines() {
            if paired_stretch_key.contains(&line.stretches) {
                continue;
            }
            if unique_count(&line.stations) >= MIN_STATIONS {
                services.push(line);
                continue;
            }
            // A triangle's chord is secondary track (R2) ... unless the station it serves would
            // otherwise have only a shuttle.
            if (line.stretches.iter().all(|&s| self.is_chord(s)) || line.stretches.iter().all(|&s| self.is_spare_side(s)))
                && line.stations.iter().all(|v| long_line_at.contains(v))
            {
                continue;
            }
            let mut best: Option<Line> = None;
            // Ending at a seat is tried first.
            for strict_seats in [true, false] {
                if best.is_some() {
                    break;
                }
                for side in [0, 1] {
                    let v = if side == 1 { line.stations[line.stations.len() - 1] } else { line.stations[0] };
                    let e = if side == 1 { line.stretches[line.stretches.len() - 1] } else { line.stretches[0] };
                    let limit = if strict_seats && self.is_seat_station(v) { THROUGH_RUNNING_MAX_TURN_DEG } else { BRANCH_JOIN_MAX_TURN_DEG };
                    let mut onto: Vec<usize> = self
                        .legs(v)
                        .iter()
                        .map(|l| l.s)
                        .filter(|&f| f != e && !line.stretches.contains(&f) && self.runs_on(v, e, f) && self.turn_deg(v, e, f) <= limit)
                        .collect();
                    self.sort_by_turn(v, e, &mut onto);
                    let Some(&onto) = onto.first() else { continue };
                    let mut ext = if side == 1 { line.clone() } else { reversed(&line) };
                    let mut s = onto as i32;
                    let mut at = v;
                    let mut reached = false;
                    while s >= 0 && !ext.stretches.contains(&(s as usize)) {
                        let su = s as usize;
                        let next_at = self.other_end(su, at);
                        if ext.stations.contains(&next_at) {
                            break;
                        }
                        ext.stretches.push(su);
                        ext.stations.push(next_at);
                        at = next_at;
                        if ext.stations.len() >= MIN_STATIONS && self.network.hubs.contains(&at) {
                            reached = true;
                            break;
                        }
                        // On along the line it joined; where that line was cut for length, on along the
                        // straightest track that runs on.
                        let cur = su;
                        let here = at;
                        s = self.partner_of(cur, here);
                        if s < 0 {
                            let limit = if ext.stations.len() < MIN_STATIONS { BRANCH_JOIN_MAX_TURN_DEG } else { THROUGH_RUNNING_MAX_TURN_DEG };
                            let mut ways: Vec<usize> = self
                                .legs(here)
                                .iter()
                                .map(|l| l.s)
                                .filter(|&f| f != cur && self.track_deg(here, cur, f) <= THROUGH_RUNNING_MAX_TURN_DEG && self.turn_deg(here, cur, f) <= limit)
                                .collect();
                            self.sort_by_turn(here, cur, &mut ways);
                            s = ways.first().map_or(-1, |&f| f as i32);
                        }
                    }
                    if reached && best.as_ref().is_none_or(|b| ext.stations.len() < b.stations.len()) {
                        best = Some(ext);
                    }
                }
            }
            services.push(best.unwrap_or(line));
        }
        // ---- 6b. Lines share track: a line that ends at a junction where its track runs on smoothly
        // runs on along that track to the next hub, within the length caps.
        for li in 0..services.len() {
            for side in [0, 1] {
                let line = &services[li];
                let v = if side == 1 { line.stations[line.stations.len() - 1] } else { line.stations[0] };
                let e = if side == 1 { line.stretches[line.stretches.len() - 1] } else { line.stretches[0] };
                if self.legs(v).len() < 3 {
                    continue;
                }
                let mut onto: Vec<usize> = self
                    .legs(v)
                    .iter()
                    .map(|l| l.s)
                    .filter(|&f| {
                        f != e
                            && !line.stretches.contains(&f)
                            && !self.is_chord(f)
                            && self.runs_on(v, e, f)
                            && self.turn_deg(v, e, f) <= THROUGH_RUNNING_MAX_TURN_DEG
                    })
                    .collect();
                self.sort_by_turn(v, e, &mut onto);
                let Some(&onto) = onto.first() else { continue };
                let mut add_s: Vec<usize> = Vec::new();
                let mut add_v: Vec<u32> = Vec::new();
                let mut s = onto as i32;
                let mut at = v;
                let mut reached = false;
                while s >= 0 && !line.stretches.contains(&(s as usize)) && !add_s.contains(&(s as usize)) {
                    let su = s as usize;
                    let next_at = self.other_end(su, at);
                    if line.stations.contains(&next_at) || add_v.contains(&next_at) {
                        break;
                    }
                    // Within the length caps (R15).
                    if (unique_count(&line.stations) + add_v.len() + 1) as f64 > self.caps_at(v).stations {
                        break;
                    }
                    add_s.push(su);
                    add_v.push(next_at);
                    let cur = su;
                    at = next_at;
                    if self.network.hubs.contains(&at) || self.legs(at).len() != 2 {
                        reached = true;
                        break;
                    }
                    // Through a plain station the track carries on into its one other track, where trains run on.
                    let other = self.legs(at).iter().map(|l| l.s).find(|&f| f != cur);
                    s = match other {
                        Some(o) if self.track_deg(at, cur, o) <= THROUGH_RUNNING_MAX_TURN_DEG => o as i32,
                        _ => -1,
                    };
                }
                if !reached {
                    continue;
                }
                let line = &mut services[li];
                if side == 1 {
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
        // ---- 6c. One line, not two: a line that is a run of another line's stations plus stations
        // beyond the other's end is that other line, carried on.
        let mut changed = true;
        while changed {
            changed = false;
            let mut ia = 0;
            while ia < services.len() && !changed {
                for side in [0, 1] {
                    if changed {
                        break;
                    }
                    // Read a so that its overlap comes first and its own continuation `extra` last.
                    let a = if side == 1 { services[ia].clone() } else { reversed(&services[ia]) };
                    let (st, sr) = (&a.stations, &a.stretches);
                    // Longest overlap first: rest = st[0..k], extra = st[k+1..].
                    let mut k = st.len() as i64 - 2;
                    while k >= 1 && !changed {
                        let ku = k as usize;
                        let rest = &st[..=ku];
                        let rest_s = &sr[..ku];
                        let extra = &st[ku + 1..];
                        let extra_s = &sr[ku..];
                        for ib in 0..services.len() {
                            if ib == ia {
                                continue;
                            }
                            let b = &services[ib];
                            if (b.stations.len() + extra.len()) as f64 > self.caps_at(b.stations[0]).stations
                                || extra.iter().any(|v| b.stations.contains(v))
                            {
                                continue;
                            }
                            for forward in [true, false] {
                                let b = &services[ib];
                                let rb;
                                let (bs, b_s) = if forward {
                                    (&b.stations, &b.stretches)
                                } else {
                                    rb = reversed(b);
                                    (&rb.stations, &rb.stretches)
                                };
                                if bs.len() < rest.len() {
                                    continue;
                                }
                                // b ends with a's overlap, the same stations over the same track.
                                if !ends_with(bs, rest) || !ends_with(b_s, rest_s) {
                                    continue;
                                }
                                let b = &mut services[ib];
                                if forward {
                                    b.stations.extend_from_slice(extra);
                                    b.stretches.extend_from_slice(extra_s);
                                } else {
                                    b.stations.splice(0..0, extra.iter().rev().copied());
                                    b.stretches.splice(0..0, extra_s.iter().rev().copied());
                                }
                                services.remove(ia);
                                changed = true;
                                break;
                            }
                            if changed {
                                break;
                            }
                        }
                        k -= 1;
                    }
                }
                ia += 1;
            }
        }
        // No short line all of whose stations a line of the minimum serves already.
        let mut served_by_long: FxHashSet<u32> = FxHashSet::default();
        for l in &services {
            if unique_count(&l.stations) >= MIN_STATIONS {
                served_by_long.extend(l.stations.iter().copied());
            }
        }
        for i in (0..services.len()).rev() {
            let l = &services[i];
            if unique_count(&l.stations) < MIN_STATIONS && l.stations.iter().all(|v| served_by_long.contains(v)) {
                services.remove(i);
            }
        }
        services
    }
}
