//! What one through-running check keeps while it runs: the links it reads, the sides of stations
//! and where trains may turn back (kept as read), and the runs from each station without reversing.

use crate::gen::min_heap::MinHeap;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_calls::is_major_place;
use crate::gen::rail::plan_economy::{RailLinks, RailMetersSearch};
use crate::gen::rail::rules::RAIL_PLAN_RULES;
use rustc_hash::{FxHashMap, FxHashSet};

const RULES: &crate::gen::rail::rules::RailPlanRules = &RAIL_PLAN_RULES;

/// What one through-running check keeps while it runs: the links read, its side and turn caches,
/// and the buffers its runs from each station are worked out in. The caches and buffers are
/// cleared, not dropped: between stations, and between checks (see `ThroughScratch`).
pub(super) struct ThroughCheck<'l> {
    pub(super) links: &'l RailLinks,
    /// Sides of stretches on the new path itself, read from the path.
    pub(super) path_side: FxHashMap<u64, i32>,
    id_span: u64,
    pub(super) side_kept: FxHashMap<u64, i32>,
    pub(super) turns_kept: FxHashMap<u32, bool>,
    far_limit: f64,
    runs: Runs,
    /// The journeys from the station last read.
    pub(super) journeys: Journeys,
    /// Reusable Dijkstra scratch for `ends_ok`.
    pub(super) end_search: RailMetersSearch,
}

/// A through-running check's caches and buffers while no check runs, so the next starts with
/// room already made.
#[derive(Default)]
pub struct ThroughScratch {
    path_side: FxHashMap<u64, i32>,
    side_kept: FxHashMap<u64, i32>,
    turns_kept: FxHashMap<u32, bool>,
    runs: Runs,
    journeys: Journeys,
    end_search: RailMetersSearch,
}

/// Buffers a run from a station is worked out in.
#[derive(Default)]
struct Runs {
    reached: FxHashSet<u32>,
    seen: FxHashMap<u64, f64>,
    seen_any: FxHashSet<u64>,
    heap: MinHeap,
    /// Runs by heap id: (metres, at, came from).
    runs: Vec<(f64, u32, u32)>,
    queue: Vec<(u32, u32)>,
}

/// The journeys from one station: those a train links without reversing (measured along the
/// shortest run journeys take), the shortest runs, and every station reached without reversing.
#[derive(Default)]
pub(super) struct Journeys {
    pub(super) best: Vec<(u32, f64)>,
    pub(super) linked: FxHashSet<u32>,
    pub(super) shortest: FxHashMap<u32, f64>,
    pub(super) reach: Vec<u32>,
    linked_runs: Vec<(u32, f64)>,
    shortest_runs: Vec<(u32, f64)>,
}

impl<'l> ThroughCheck<'l> {
    /// A check of `path`'s station ranges `ranges` on `links`, in the room `scratch` holds.
    pub(super) fn new(p: &Plan<'_>, path: &[u32], ranges: &[(usize, usize)], links: &'l RailLinks, scratch: ThroughScratch) -> Self {
        let id_span = p.world.id_span as u64;
        let ThroughScratch { mut path_side, mut side_kept, mut turns_kept, runs, journeys, end_search } = scratch;
        path_side.clear();
        side_kept.clear();
        turns_kept.clear();
        for &(lo, hi) in ranges {
            let seg = &path[lo..=hi];
            let a = p.world.settlement_by_cell[&seg[0]];
            let b = p.world.settlement_by_cell[&seg[seg.len() - 1]];
            path_side.insert(a.id as u64 * id_span + b.id as u64, p.world.rail_graph.side_of(a.cell_id, seg[1]));
            path_side.insert(b.id as u64 * id_span + a.id as u64, p.world.rail_graph.side_of(b.cell_id, seg[seg.len() - 2]));
        }
        let far_limit = RULES.far_km * 1000.0 * RULES.far_detour;
        ThroughCheck { links, path_side, id_span, side_kept, turns_kept, far_limit, runs, journeys, end_search }
    }

    /// The check's caches and buffers, for the next check.
    pub(super) fn into_scratch(self) -> ThroughScratch {
        let ThroughCheck { path_side, side_kept, turns_kept, runs, journeys, end_search, .. } = self;
        ThroughScratch { path_side, side_kept, turns_kept, runs, journeys, end_search }
    }

    #[inline]
    pub(super) fn key(&self, a: u32, b: u32) -> u64 {
        a as u64 * self.id_span + b as u64
    }

    /// The side of station `s` the track to `o` leaves by.
    fn side(&mut self, p: &Plan<'_>, s: u32, o: u32) -> i32 {
        let key = self.key(s, o);
        if let Some(&v) = self.side_kept.get(&key) {
            return v;
        }
        let v = match self.path_side.get(&key) {
            Some(&v) => v,
            None => p.side_toward(s, o),
        };
        self.side_kept.insert(key, v);
        v
    }

    /// Whether a train may turn back at station `id`: a major place, or one whose tracks all leave one side.
    fn turns_at(&mut self, p: &Plan<'_>, id: u32) -> bool {
        if let Some(&v) = self.turns_kept.get(&id) {
            return v;
        }
        let v = is_major_place(p.world.settlement_by_id[&id], p.args.water_port_ids) || self.one_sided(p, id);
        self.turns_kept.insert(id, v);
        v
    }

    /// Whether two or more tracks leave station `id`, all by the same side.
    fn one_sided(&mut self, p: &Plan<'_>, id: u32) -> bool {
        let links = self.links;
        let (mut count, mut first, mut same) = (0, 0, true);
        for (o, _) in links.of(id) {
            let side = self.side(p, id, o);
            if count == 0 {
                first = side;
            }
            same &= side != 0 && side == first;
            count += 1;
        }
        count >= 2 && same
    }

    /// The journeys from station `from`, into `self.journeys`.
    pub(super) fn read_journeys(&mut self, p: &Plan<'_>, from: u32) {
        let mut j = std::mem::take(&mut self.journeys);
        self.run_from(p, from, false, &mut j.linked_runs);
        self.run_from(p, from, true, &mut j.shortest_runs);
        j.shortest.clear();
        j.shortest.extend(j.shortest_runs.iter().copied());
        j.best.clear();
        j.best.extend(j.linked_runs.iter().map(|&(o, lm)| (o, f64::min(lm, j.shortest.get(&o).copied().unwrap_or(f64::INFINITY)))));
        j.linked.clear();
        j.linked.extend(j.linked_runs.iter().map(|&(o, _)| o));
        self.reach(p, from, &mut j.reach);
        self.journeys = j;
    }

    /// Metres to each station reached from `from` without reversing, nearest first (each once),
    /// into `best`.
    fn run_from(&mut self, p: &Plan<'_>, from: u32, turns: bool, best: &mut Vec<(u32, f64)>) {
        let links = self.links;
        best.clear();
        let mut kept = std::mem::take(&mut self.runs);
        let Runs { reached, seen, heap, runs, .. } = &mut kept;
        reached.clear();
        seen.clear();
        heap.clear();
        runs.clear();
        for (o, m) in links.of(from) {
            runs.push((m, o, from));
            heap.push((runs.len() - 1) as u32, m);
        }
        while let Some((top, _)) = heap.pop() {
            let (m, at, prev) = runs[top as usize];
            let key = self.key(at, prev);
            if seen.get(&key).copied().unwrap_or(f64::INFINITY) <= m {
                continue;
            }
            seen.insert(key, m);
            // Runs leave the heap nearest first: a station's first run is its nearest.
            if reached.insert(at) {
                best.push((at, m));
            }
            if m > self.far_limit {
                continue;
            }
            let in_side = self.side(p, at, prev);
            let free = turns && self.turns_at(p, at);
            for (o, w) in links.of(at) {
                if o == prev {
                    continue;
                }
                let out_side = self.side(p, at, o);
                if !free && in_side != 0 && out_side != 0 && in_side == out_side {
                    continue;
                }
                runs.push((m + w, o, at));
                heap.push((runs.len() - 1) as u32, m + w);
            }
        }
        self.runs = kept;
    }

    /// Every station reached from `from` without reversing, however far (in the order reached),
    /// into `reach`.
    fn reach(&mut self, p: &Plan<'_>, from: u32, reach: &mut Vec<u32>) {
        let links = self.links;
        reach.clear();
        let mut kept = std::mem::take(&mut self.runs);
        let Runs { reached, seen_any: seen, queue, .. } = &mut kept;
        reached.clear();
        seen.clear();
        queue.clear();
        queue.extend(links.of(from).map(|(o, _)| (o, from)));
        while let Some((at, prev)) = queue.pop() {
            if !seen.insert(self.key(at, prev)) {
                continue;
            }
            if reached.insert(at) {
                reach.push(at);
            }
            let in_side = self.side(p, at, prev);
            for (o, _) in links.of(at) {
                if o == prev {
                    continue;
                }
                let out_side = self.side(p, at, o);
                if !(in_side != 0 && out_side != 0 && in_side == out_side) {
                    queue.push((o, at));
                }
            }
        }
        self.runs = kept;
    }
}
