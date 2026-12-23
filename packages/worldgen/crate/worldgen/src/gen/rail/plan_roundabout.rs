//! Ways a network leaves stations badly off by rail: journeys made far round without reversing,
//! and line ends pointed at a station they stop short of.

use std::f64::consts::PI;

use rustc_hash::{FxHashMap, FxHashSet};

use crate::gen::min_heap::MinHeap;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_calls::is_calling_place;
use crate::gen::rail::rules::RAIL_PLAN_RULES;
use crate::math::dot;

/// A journey fault: a pair far round by rail (`min, max`), or an end stopping short, pointed at a
/// station it is far round from (`end, station`). Of cells or station ids, as the reader says.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum JourneyFault {
    FarRound(u32, u32),
    StopsShort(u32, u32),
}

/// The stretches between station cells of some paths.
struct Stretches {
    /// By station: the station at the other end, the stretch's metres, the cell a train arrives by.
    adj: FxHashMap<u32, Vec<(u32, f64, u32)>>,
    /// The first cell out of station u on the stretch to v.
    first_out: FxHashMap<(u32, u32), u32>,
}

/// Shortest runs without reversing: a state is a station and the cell the train came in by.
#[derive(Default)]
struct RunSearch {
    by: FxHashMap<u32, f64>,
    seen: FxHashMap<(u32, u32), f64>,
    heap: MinHeap,
    states: Vec<(u32, u32, f64)>,
}

impl RunSearch {
    fn push(&mut self, u: u32, in_cell: u32, m: f64) {
        if *self.seen.get(&(u, in_cell)).unwrap_or(&f64::INFINITY) <= m {
            return;
        }
        self.seen.insert((u, in_cell), m);
        self.states.push((u, in_cell, m));
        self.heap.push((self.states.len() - 1) as u32, m);
        if m < *self.by.get(&u).unwrap_or(&f64::INFINITY) {
            self.by.insert(u, m);
        }
    }
}

impl<'a> Plan<'a> {
    /// Whether the network of `paths` has any roundabout fault at `at` that is not in `within`.
    pub fn roundabout_adds_fault(&self, paths: &[&[u32]], at: &[u32], within: &FxHashSet<JourneyFault>) -> bool {
        let st = self.stretches_of(paths);
        let mut s = RunSearch::default();
        for &c in at {
            if is_calling_place(self.world.settlement_by_cell[&c]) {
                self.runs_without_reversing(&st, c, &mut s);
                if self.far_round_from_adds(c, &st, &s.by, within) {
                    return true;
                }
            }
        }
        false
    }

    /// Ways the network of `paths` leaves stations `at` (cells) badly off by rail.
    pub fn roundabout(&self, paths: &[&[u32]], at: &[u32]) -> FxHashSet<JourneyFault> {
        let st = self.stretches_of(paths);
        let mut out: FxHashSet<JourneyFault> = FxHashSet::default();
        let mut s = RunSearch::default();
        for &c in at {
            // Only journeys between places a line calls at (a seat, or a town of callPopulation or more).
            if is_calling_place(self.world.settlement_by_cell[&c]) {
                self.runs_without_reversing(&st, c, &mut s);
                self.far_round_from(c, &st, &s.by, &mut out);
            }
        }
        out
    }

    fn stretches_of(&self, paths: &[&[u32]]) -> Stretches {
        let mut st = Stretches { adj: FxHashMap::default(), first_out: FxHashMap::default() };
        for p in paths {
            for (lo, hi) in self.world.split_ranges_at_stations(p) {
                let seg = &p[lo..=hi];
                let (u, v) = (seg[0], seg[seg.len() - 1]);
                if u == v {
                    continue;
                }
                let m = self.world.path_meters(seg);
                st.adj.entry(u).or_default().push((v, m, seg[seg.len() - 2]));
                st.adj.entry(v).or_default().push((u, m, seg[1]));
                st.first_out.insert((u, v), seg[1]);
                st.first_out.insert((v, u), seg[seg.len() - 2]);
            }
        }
        st
    }

    /// Metres to each station from station `c` without reversing (turning only at a major place),
    /// within the far-round limit, into `s.by` (`s` is cleared first: its room is kept).
    fn runs_without_reversing(&self, st: &Stretches, c: u32, s: &mut RunSearch) {
        let rules = &RAIL_PLAN_RULES;
        s.by.clear();
        s.seen.clear();
        s.heap.clear();
        s.states.clear();
        s.by.insert(c, 0.0);
        for &(v, m, in_v) in st.adj.get(&c).into_iter().flatten() {
            s.push(v, in_v, m);
        }
        while let Some((id, _)) = s.heap.pop() {
            let (u, in_cell, mu) = s.states[id as usize];
            if s.seen[&(u, in_cell)] < mu || mu > rules.far_km * 1000.0 * rules.far_detour {
                continue;
            }
            let back = self.world.dir_of(u, in_cell);
            for &(v, m, in_v) in st.adj.get(&u).into_iter().flatten() {
                let first = st.first_out[&(u, v)];
                if first == in_cell || (!self.is_interchange_cell(u) && dot(back, self.world.dir_of(u, first)) > 0.0) {
                    continue;
                }
                s.push(v, in_v, mu + m);
            }
        }
    }

    /// Adds to `out` the journeys from station `c` made far round (and, at a line end, the stations it stops short of).
    fn far_round_from(&self, c: u32, st: &Stretches, by: &FxHashMap<u32, f64>, out: &mut FxHashSet<JourneyFault>) {
        self.visit_far_round_from(c, st, by, |f| {
            out.insert(f);
            true
        });
    }

    /// True as soon as any fault from station `c` is not in `within`.
    fn far_round_from_adds(&self, c: u32, st: &Stretches, by: &FxHashMap<u32, f64>, within: &FxHashSet<JourneyFault>) -> bool {
        !self.visit_far_round_from(c, st, by, |f| within.contains(&f))
    }

    /// Visits each fault from station `c`; stops early and returns `false` if `on_fault` returns `false`.
    fn visit_far_round_from(&self, c: u32, st: &Stretches, by: &FxHashMap<u32, f64>, mut on_fault: impl FnMut(JourneyFault) -> bool) -> bool {
        let rules = &RAIL_PLAN_RULES;
        let cone_cos = f64::cos((rules.stop_short_cone_deg * PI) / 180.0);
        let me = self.world.settlement_by_cell[&c];
        let tracks: &[(u32, f64, u32)] = st.adj.get(&c).map_or(&[], |v| v.as_slice());
        let ahead = if tracks.len() == 1 { Some(self.world.dir_of(tracks[0].2, c)) } else { None };
        for (&o, &m) in by {
            if o == c || !is_calling_place(self.world.settlement_by_cell[&o]) {
                continue;
            }
            let d = self.world.dist(me, self.world.settlement_by_cell[&o]);
            if d >= rules.far_km * 1000.0 || !((d < rules.neighbour_km * 1000.0 && m > rules.neighbour_detour * d) || m > rules.far_detour * d) {
                continue;
            }
            if !on_fault(JourneyFault::FarRound(c.min(o), c.max(o))) {
                return false;
            }
            if ahead.is_some_and(|ahead| dot(ahead, self.world.dir_of(c, o)) >= cone_cos) && !on_fault(JourneyFault::StopsShort(c, o)) {
                return false;
            }
        }
        true
    }
}
