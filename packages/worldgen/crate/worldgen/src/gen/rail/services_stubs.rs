//! Port of packages/generator/src/rail/services-stubs.ts.

use super::services::Services;
use super::services_lines::{unique_count, Line};
use super::services_network::js_or;
use super::services_rules::{MIN_STATIONS, THROUGH_RUNNING_MAX_TURN_DEG};
use fmg_js::sort::sort_by;
use rustc_hash::{FxHashMap, FxHashSet};

pub struct Link {
    pub a: usize,
    pub b: usize,
    pub km: f64,
    pub stations: Vec<u32>,
    pub stretches: Vec<usize>,
}

/// A free end of a short line (`stubEnds` entry).
#[derive(Clone, Copy, Debug)]
pub struct StubEnd {
    pub stub: usize,
    pub v: u32,
    pub e: usize,
}

/// `servicesStubs`' results (its `isSpareSide` is a method of [`Services`]).
#[derive(Default)]
pub struct ServicesStubs {
    pub paired: Vec<Line>,
    pub stubs: Vec<Line>,
    pub used_stub: FxHashSet<usize>,
}

/// A search state `${s}@${at}` of the shortest run.
type RunKey = (usize, u32);

#[derive(Clone, Copy)]
struct RunBest {
    km: f64,
    prev: Option<RunKey>,
    s: usize,
    at: u32,
}

impl<'a> Services<'a> {
    /// A direct stretch whose chord carries the line on is the triangle's spare side.
    pub fn is_spare_side(&self, f: usize) -> bool {
        let st = &self.start.stretches[f];
        (self.dead_ends_beside_chord(st.a, f) && self.legs(st.a).iter().any(|l| self.chord_is_way_on(st.a, l.s)))
            || (self.dead_ends_beside_chord(st.b, f) && self.legs(st.b).iter().any(|l| self.chord_is_way_on(st.b, l.s)))
    }

    /// `servicesStubs`: step 5b, two short branches made one line through the track between them.
    pub fn services_stubs(&mut self) {
        let stubs: Vec<Line> = self
            .read_lines()
            .into_iter()
            .filter(|l| {
                unique_count(&l.stations) < MIN_STATIONS
                    && !l.stretches.iter().all(|&s| self.is_chord(s))
                    && !l.stretches.iter().all(|&s| self.is_spare_side(s))
            })
            .collect();
        let mut stub_ends: Vec<StubEnd> = Vec::new();
        for (i, l) in stubs.iter().enumerate() {
            for (v, e) in [
                (l.stations[0], l.stretches[0]),
                (l.stations[l.stations.len() - 1], l.stretches[l.stretches.len() - 1]),
            ] {
                if self.partner_of(e, v) == -1 && self.legs(v).len() > 1 {
                    stub_ends.push(StubEnd { stub: i, v, e });
                }
            }
        }
        let stretches = &self.start.stretches;
        let mut links: Vec<Link> = Vec::new();
        for (fi, from) in stub_ends.iter().enumerate() {
            // Shortest run from this end, over (stretch, station) states, through every station without reversing.
            let mut best: FxHashMap<RunKey, RunBest> = FxHashMap::default();
            let mut heap: Vec<(f64, RunKey)> = Vec::new();
            let caps = self.caps_at(from.v);
            for l in self.legs(from.v) {
                if l.s == from.e
                    || stubs[from.stub].stretches.contains(&l.s)
                    || self.track_deg(from.v, from.e, l.s) > THROUGH_RUNNING_MAX_TURN_DEG
                    || self.turn_deg(from.v, from.e, l.s) > THROUGH_RUNNING_MAX_TURN_DEG
                {
                    continue;
                }
                let at = self.other_end(l.s, from.v);
                let key = (l.s, at);
                best.insert(key, RunBest { km: stretches[l.s].km, prev: None, s: l.s, at });
                heap.push((stretches[l.s].km, key));
            }
            while !heap.is_empty() {
                sort_by(&mut heap, |x, y| x.0 - y.0);
                let (km, key) = heap.remove(0);
                let cur = best[&key];
                if km > cur.km || km > caps.km {
                    continue;
                }
                for (ti, to) in stub_ends.iter().enumerate() {
                    if to.stub == from.stub
                        || to.v != cur.at
                        || self.track_deg(cur.at, cur.s, to.e) > THROUGH_RUNNING_MAX_TURN_DEG
                        || self.turn_deg(cur.at, cur.s, to.e) > THROUGH_RUNNING_MAX_TURN_DEG
                    {
                        continue;
                    }
                    let mut path: Vec<usize> = Vec::new();
                    let mut k = Some(key);
                    while let Some(kk) = k {
                        let b = &best[&kk];
                        path.push(b.s);
                        k = b.prev;
                    }
                    path.reverse();
                    let mut st: Vec<u32> = vec![from.v];
                    for &s in &path {
                        let last = st[st.len() - 1];
                        st.push(self.other_end(s, last));
                    }
                    links.push(Link { a: fi, b: ti, km, stations: st, stretches: path });
                }
                for l in self.legs(cur.at) {
                    if l.s == cur.s
                        || self.track_deg(cur.at, cur.s, l.s) > THROUGH_RUNNING_MAX_TURN_DEG
                        || self.turn_deg(cur.at, cur.s, l.s) > THROUGH_RUNNING_MAX_TURN_DEG
                    {
                        continue;
                    }
                    let at = self.other_end(l.s, cur.at);
                    if at == from.v {
                        continue;
                    }
                    let nk = (l.s, at);
                    let nkm = km + stretches[l.s].km;
                    if nkm < best.get(&nk).map_or(f64::INFINITY, |b| b.km) {
                        best.insert(nk, RunBest { km: nkm, prev: Some(key), s: l.s, at });
                        heap.push((nkm, nk));
                    }
                }
            }
        }
        sort_by(&mut links, |x, y| js_or(js_or(x.km - y.km, x.a as f64 - y.a as f64), x.b as f64 - y.b as f64));
        let mut used_stub: FxHashSet<usize> = FxHashSet::default();
        let mut paired: Vec<Line> = Vec::new();
        for k in &links {
            let a_end = stub_ends[k.a];
            let b_end = stub_ends[k.b];
            if used_stub.contains(&a_end.stub) || used_stub.contains(&b_end.stub) {
                continue;
            }
            let la = &stubs[a_end.stub];
            let lb = &stubs[b_end.stub];
            let reversed = |l: &Line| Line {
                stations: l.stations.iter().rev().copied().collect(),
                stretches: l.stretches.iter().rev().copied().collect(),
            };
            let a_ids = if la.stations[la.stations.len() - 1] == a_end.v { la.clone() } else { reversed(la) };
            let b_ids = if lb.stations[0] == b_end.v { lb.clone() } else { reversed(lb) };
            let mut stations = a_ids.stations.clone();
            stations.extend_from_slice(&k.stations[1..]);
            stations.extend_from_slice(&b_ids.stations[1..]);
            if unique_count(&stations) != stations.len() {
                continue;
            }
            let caps = self.caps_at(a_end.v);
            if stations.len() as f64 > caps.stations {
                continue;
            }
            used_stub.insert(a_end.stub);
            used_stub.insert(b_end.stub);
            let mut st = a_ids.stretches;
            st.extend_from_slice(&k.stretches);
            st.extend_from_slice(&b_ids.stretches);
            paired.push(Line { stations, stretches: st });
        }
        self.stubs = ServicesStubs { paired, stubs, used_stub };
    }
}
