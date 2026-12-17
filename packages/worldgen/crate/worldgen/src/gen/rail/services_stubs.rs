//! Step 5b: two short branches made one line through the track between them.

use super::services::Services;
use super::services_lines::{unique_count, Line};
use super::services_rules::THROUGH_RUNNING_MAX_TURN_DEG;
use crate::gen::min_heap::MinHeap;
use rustc_hash::{FxHashMap, FxHashSet};

/// The short lines, and the lines made of pairs of them.
pub struct Stubs {
    pub paired: Vec<Line>,
    pub stubs: Vec<Line>,
    /// Indexes into `stubs` of those made part of a paired line.
    pub used: FxHashSet<usize>,
}

/// A free end of a short line.
#[derive(Clone, Copy, Debug)]
struct StubEnd {
    stub: usize,
    v: u32,
    e: usize,
}

/// A run over the track from one stub end to another.
struct Link {
    a: usize,
    b: usize,
    km: f64,
    stations: Vec<u32>,
    stretches: Vec<usize>,
}

/// A state of the shortest run: (stretch arrived over, station).
type RunKey = (usize, u32);

#[derive(Clone, Copy)]
struct RunBest {
    km: f64,
    prev: Option<RunKey>,
}

impl Services<'_> {
    /// A direct stretch whose chord carries the line on is the triangle's spare side.
    pub fn is_spare_side(&self, f: usize) -> bool {
        let st = &self.stretches[f];
        [st.a, st.b]
            .into_iter()
            .any(|v| self.dead_ends_beside_chord(v, f) && self.legs(v).iter().any(|l| self.chord_is_way_on(v, l.s)))
    }

    /// Whether all of `line` is chords, or all of it spare sides.
    pub fn is_secondary(&self, line: &Line) -> bool {
        line.stretches.iter().all(|&s| self.is_chord(s)) || line.stretches.iter().all(|&s| self.is_spare_side(s))
    }

    /// Pairs short lines whose free ends a run over the track joins, shortest run first.
    pub fn join_stubs(&self) -> Stubs {
        let stubs: Vec<Line> = self
            .read_lines()
            .into_iter()
            .filter(|l| !l.is_long() && !self.is_secondary(l))
            .collect();
        let mut ends: Vec<StubEnd> = Vec::new();
        for (i, l) in stubs.iter().enumerate() {
            for last in [false, true] {
                let (v, e) = l.end(last);
                if self.partner_of(e, v).is_none() && self.legs(v).len() > 1 {
                    ends.push(StubEnd { stub: i, v, e });
                }
            }
        }
        let mut links: Vec<Link> = Vec::new();
        for fi in 0..ends.len() {
            self.links_from(fi, &ends, &stubs[ends[fi].stub], &mut links);
        }
        links.sort_unstable_by(|x, y| x.km.total_cmp(&y.km).then(x.a.cmp(&y.a)).then(x.b.cmp(&y.b)));
        self.pair_stubs(stubs, &ends, &links)
    }

    /// The shortest runs from stub end `ends[fi]` to the other stubs' ends, through every station
    /// without reversing, within the caps.
    fn links_from(&self, fi: usize, ends: &[StubEnd], own: &Line, links: &mut Vec<Link>) {
        let from = ends[fi];
        let caps = self.caps_at(from.v);
        let mut best: FxHashMap<RunKey, RunBest> = FxHashMap::default();
        // Runs pushed, taken least km first (the first pushed among equals).
        let mut runs: Vec<(f64, RunKey)> = Vec::new();
        let mut heap = MinHeap::new();
        for l in self.legs(from.v) {
            if l.s != from.e && !own.stretches.contains(&l.s) && self.carries_on(from.v, from.e, l.s, THROUGH_RUNNING_MAX_TURN_DEG) {
                let key = (l.s, self.other_end(l.s, from.v));
                best.insert(key, RunBest { km: self.stretches[l.s].km, prev: None });
                heap.push(runs.len() as u32, self.stretches[l.s].km);
                runs.push((self.stretches[l.s].km, key));
            }
        }
        while let Some((i, _)) = heap.pop() {
            let (km, key) = runs[i as usize];
            let (s, at) = key;
            if km > best[&key].km || km > caps.km {
                continue;
            }
            for (ti, to) in ends.iter().enumerate() {
                if to.stub != from.stub && to.v == at && self.carries_on(at, s, to.e, THROUGH_RUNNING_MAX_TURN_DEG) {
                    let (stations, stretches) = self.run_to(&best, key, from.v);
                    links.push(Link { a: fi, b: ti, km, stations, stretches });
                }
            }
            for l in self.legs(at) {
                if l.s == s || !self.carries_on(at, s, l.s, THROUGH_RUNNING_MAX_TURN_DEG) {
                    continue;
                }
                let next = (l.s, self.other_end(l.s, at));
                let nkm = km + self.stretches[l.s].km;
                if next.1 != from.v && nkm < best.get(&next).map_or(f64::INFINITY, |b| b.km) {
                    best.insert(next, RunBest { km: nkm, prev: Some(key) });
                    heap.push(runs.len() as u32, nkm);
                    runs.push((nkm, next));
                }
            }
        }
    }

    /// The stations and stretches of the run from `start` ending in state `key`.
    fn run_to(&self, best: &FxHashMap<RunKey, RunBest>, key: RunKey, start: u32) -> (Vec<u32>, Vec<usize>) {
        let mut path: Vec<usize> = Vec::new();
        let mut k = Some(key);
        while let Some(kk) = k {
            path.push(kk.0);
            k = best[&kk].prev;
        }
        path.reverse();
        let mut stations = vec![start];
        for &s in &path {
            stations.push(self.other_end(s, stations[stations.len() - 1]));
        }
        (stations, path)
    }

    /// Each link, shortest first, joining its two stubs into one line where neither is used yet and
    /// the line calls at no station twice, within the caps.
    fn pair_stubs(&self, stubs: Vec<Line>, ends: &[StubEnd], links: &[Link]) -> Stubs {
        let mut used: FxHashSet<usize> = FxHashSet::default();
        let mut paired: Vec<Line> = Vec::new();
        for k in links {
            let (a_end, b_end) = (ends[k.a], ends[k.b]);
            if used.contains(&a_end.stub) || used.contains(&b_end.stub) {
                continue;
            }
            let (la, lb) = (&stubs[a_end.stub], &stubs[b_end.stub]);
            let a = if la.stations[la.stations.len() - 1] == a_end.v { la.clone() } else { la.reversed() };
            let b = if lb.stations[0] == b_end.v { lb.clone() } else { lb.reversed() };
            let stations: Vec<u32> = [&a.stations[..], &k.stations[1..], &b.stations[1..]].concat();
            if unique_count(&stations) != stations.len() || stations.len() > self.caps_at(a_end.v).stations {
                continue;
            }
            used.insert(a_end.stub);
            used.insert(b_end.stub);
            paired.push(Line { stations, stretches: [a.stretches, k.stretches.clone(), b.stretches].concat() });
        }
        Stubs { paired, stubs, used }
    }
}
