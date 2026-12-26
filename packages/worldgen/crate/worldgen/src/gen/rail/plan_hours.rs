//! The line to a place that keeps neighbours near, and the hours a line saves the journeys that trade.

use rayon::prelude::*;
use rustc_hash::FxHashMap;

use crate::core::Settlement;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_calls::nearer_first;
use crate::gen::rail::plan_hours_matrix::compute_road_hours;
pub use crate::gen::rail::plan_hours_matrix::{LegHours, BRANCH_SHARE, RAIL_TARGET_SHARE, SPEED_RAIL, STOP_HOURS};
use crate::gen::rail::plan_hours_saved::{LineStops, SavedKept};
use crate::gen::rail::plan_memo::TakenLine;
use crate::gen::rail::plan_route_line::{RouteLineOpts, RouteLineResult};
use crate::gen::rail::rules::RAIL_PLAN_RULES;

/// Most cells of the hours kept in `memo.taken`.
const TAKEN_CELLS_MOST: usize = 12_000_000;

/// The whole hours are kept each time the lines kept since they last were have changed this many
/// times their cells.
const SNAP_AFTER_HOURS: usize = 4;

/// The hours as they stand with the first `lines` of `memo.taken` taken in.
pub(crate) struct HoursSnap {
    lines: usize,
    h: Vec<f64>,
}

/// The hours part: hours between every two settlements as lines are taken in, and the trade between them.
#[derive(Default)]
pub struct PlanHours {
    pub(crate) n: usize,
    pub(crate) idx: FxHashMap<u32, usize>,
    /// Hours between every two settlements (by index of sorted id), row-major.
    pub(crate) h: Vec<f64>,
    /// Tonnes between settlements, grouped by origin in first-seen order.
    pub(crate) demand_by: Vec<(usize, Vec<(usize, f64)>)>,
    /// How many lines this plan has taken in, whether they follow the memo's so far, and whether
    /// what they change is still kept.
    pub(crate) taken_at: usize,
    pub(crate) taken_follows: bool,
    pub(crate) taken_keeps: bool,
    pub(crate) taken_cells: usize,
    /// The hours before the line being taken in, and how many cells of each row it changed (scratch).
    pub(crate) before: Vec<f64>,
    pub(crate) changed: Vec<usize>,
    /// The hours from each stop of the line being taken in, before it (scratch).
    pub(crate) from_line: Vec<f64>,
    /// What lines would save, kept by the lines taken before they were asked.
    pub(crate) saved: SavedKept,
    /// While the plan follows the memo: how many of its lines `h` has taken in. The rest wait
    /// until the hours are read (see `settle`).
    pub(crate) settled_at: usize,
    /// The hours at points along `memo.taken`, in order, the cells its lines have changed since
    /// the last of them, and spare room for more.
    pub(crate) snaps: Vec<HoursSnap>,
    pub(crate) cells_since_snap: usize,
    pub(crate) spare_hours: Vec<Vec<f64>>,
    /// Every line this plan has taken, in order.
    pub(crate) lines: Vec<LegHours>,
}

impl PlanHours {
    /// Brings the hours to where they stand with the first `upto` lines of `taken` in, while the
    /// plan follows them: from the last hours kept on the way where that is further on than the
    /// hours stand, then by the cells each later line changed.
    pub(crate) fn settle(&mut self, taken: &[TakenLine], upto: usize) {
        if !self.taken_follows || self.settled_at >= upto {
            return;
        }
        let mut from = self.settled_at;
        if let Some(snap) = self.snaps.iter().rev().find(|snap| snap.lines <= upto).filter(|snap| snap.lines > from) {
            self.h.copy_from_slice(&snap.h);
            from = snap.lines;
        }
        for line in &taken[from..upto] {
            for (&c, &v) in line.cells.iter().zip(&line.values) {
                self.h[c as usize] = v;
            }
        }
        self.settled_at = upto;
    }

    /// Leaves the memo's lines after the first `step` behind: the hours kept past them go, and
    /// the cells changed since the last kept are counted again.
    fn part_from(&mut self, taken: &[TakenLine], step: usize) {
        while self.snaps.last().is_some_and(|snap| snap.lines > step) {
            self.spare_hours.extend(self.snaps.pop().map(|snap| snap.h));
        }
        let last = self.snaps.last().map_or(0, |snap| snap.lines);
        self.cells_since_snap = taken[last..step].iter().map(|t| t.cells.len()).sum();
    }

    /// Counts the `cells` the line just kept (the `lines`th) changed, and keeps the whole hours
    /// once enough have changed since they last were.
    fn count_kept(&mut self, cells: usize, lines: usize) {
        self.cells_since_snap += cells;
        if self.cells_since_snap < SNAP_AFTER_HOURS * self.h.len() {
            return;
        }
        let mut h = self.spare_hours.pop().unwrap_or_default();
        h.clear();
        h.extend_from_slice(&self.h);
        self.snaps.push(HoursSnap { lines, h });
        self.cells_since_snap = 0;
    }

    /// Takes the line into the hours: every journey that is quicker by it. The cells it changed
    /// and their new hours, when `keeping`.
    ///
    /// A row of the hours changes by that row and the stops' rows as they were alone, so the rows
    /// are shared out over the thread pool.
    fn relax_through(&mut self, line: &LineStops, keeping: bool) -> (Vec<u32>, Vec<f64>) {
        let (at, _) = line.slices();
        let n = self.n;
        if n == 0 {
            return (Vec::new(), Vec::new());
        }
        self.from_line.clear();
        self.from_line.reserve(at.len() * n);
        for &s in at {
            self.from_line.extend_from_slice(&self.h[s * n..s * n + n]);
        }
        let from_line = self.from_line.as_slice();
        self.before.resize(if keeping { self.h.len() } else { 0 }, 0.0);
        self.changed.resize(n, 0);
        let rows = self.h.par_chunks_mut(n).with_min_len(ROWS_AT_ONCE);
        if !keeping {
            rows.for_each(|row| relax_row(row, line, from_line));
            return (Vec::new(), Vec::new());
        }
        rows.zip(self.before.par_chunks_mut(n)).zip(self.changed.par_iter_mut()).for_each(|((row, was), changed)| {
            was.copy_from_slice(row);
            relax_row(row, line, from_line);
            *changed = row.iter().zip(was.iter()).filter(|(now, was)| now != was).count();
        });
        self.changed_cells()
    }

    /// The cells of the hours that differ from `before` (in order) and their hours. `changed`
    /// counts each row's, so each row has its own stretch of the two lists and the rows are
    /// shared out over the thread pool.
    fn changed_cells(&self) -> (Vec<u32>, Vec<f64>) {
        let n = self.n;
        let total = self.changed.iter().sum();
        let (mut cells, mut hours) = (vec![0u32; total], vec![0.0f64; total]);
        let mut stretches = Vec::with_capacity(n);
        let (mut cells_left, mut hours_left) = (cells.as_mut_slice(), hours.as_mut_slice());
        for &count in &self.changed {
            let (row_cells, rest) = cells_left.split_at_mut(count);
            cells_left = rest;
            let (row_hours, rest) = hours_left.split_at_mut(count);
            hours_left = rest;
            stretches.push((row_cells, row_hours));
        }
        let rows = self.h.par_chunks(n).zip(self.before.par_chunks(n)).zip(stretches).enumerate();
        rows.with_min_len(ROWS_AT_ONCE).for_each(|(a, ((row, before), (row_cells, row_hours)))| {
            if row_cells.is_empty() {
                return;
            }
            let differing = row.iter().zip(before).enumerate().filter(|(_, (now, was))| now != was);
            for (slot, (b, (&now, _))) in differing.enumerate() {
                row_cells[slot] = (a * n + b) as u32;
                row_hours[slot] = now;
            }
        });
        (cells, hours)
    }
}

/// Fewest rows of the hours a thread takes at once.
const ROWS_AT_ONCE: usize = 8;

/// One settlement's hours (`row`) with the line taken in: to each stop by the hours as they
/// were, then on from it by `from_line` (each stop's row before the line, one after another).
fn relax_row(row: &mut [f64], line: &LineStops, from_line: &[f64]) {
    let n = row.len();
    let stops = line.slices().0.len();
    let mut to_inline = [0.0f64; 32];
    let mut to_heap = Vec::new();
    let to: &mut [f64] = if stops <= to_inline.len() {
        &mut to_inline[..stops]
    } else {
        to_heap.resize(stops, 0.0);
        &mut to_heap
    };
    for (j, t) in to.iter_mut().enumerate() {
        *t = line.to_stop(row, j);
    }
    for (&to, from) in to.iter().zip(from_line.chunks_exact(n)) {
        // No way to the line here: nothing it leads to is nearer.
        if to == f64::INFINITY {
            continue;
        }
        for (hours, &on) in row.iter_mut().zip(from) {
            let t = to + on;
            if t < *hours {
                *hours = t;
            }
        }
    }
}

impl<'a> Plan<'a> {
    /// The hours part: the hours by road and water (kept in the memo), and the trade by origin.
    pub fn plan_hours(&mut self) {
        let taken_cells = self.args.memo.taken.get_or_insert_with(Vec::new).iter().map(|t| t.cells.len()).sum();
        if let Some(mut kept) = self.args.memo.hours_scratch.take() {
            let road_hours = self.args.memo.road_hours.as_ref().expect("road_hours computed with hours_scratch");
            if kept.h.len() == road_hours.len() {
                kept.h.copy_from_slice(road_hours);
                kept.taken_at = 0;
                kept.taken_follows = true;
                kept.taken_keeps = true;
                kept.taken_cells = taken_cells;
                kept.settled_at = 0;
                kept.lines.clear();
                self.hours = kept;
                return;
            }
        }
        let mut ids: Vec<u32> = self.args.ordered_settlements.iter().map(|s| s.id).collect();
        ids.sort_unstable();
        let n = ids.len();
        let idx: FxHashMap<u32, usize> = ids.iter().enumerate().map(|(i, &id)| (id, i)).collect();
        let (base_routes, r) = (self.args.base_routes, self.world.r);
        let h = self.args.memo.road_hours.get_or_insert_with(|| compute_road_hours(n, &idx, base_routes, r)).clone();
        let mut demand_slot: Vec<usize> = vec![usize::MAX; n];
        let mut demand_by: Vec<(usize, Vec<(usize, f64)>)> = Vec::new();
        for p in &self.economy().pairs {
            let (Some(&a), Some(&b)) = (idx.get(&p.a), idx.get(&p.b)) else { continue };
            if demand_slot[a] == usize::MAX {
                demand_slot[a] = demand_by.len();
                demand_by.push((a, Vec::new()));
            }
            demand_by[demand_slot[a]].1.push((b, p.tonnes));
        }
        self.hours = PlanHours {
            n,
            idx,
            h,
            demand_by,
            taken_at: 0,
            taken_follows: true,
            taken_keeps: true,
            taken_cells,
            before: Vec::new(),
            changed: Vec::new(),
            from_line: Vec::new(),
            saved: SavedKept::new(),
            settled_at: 0,
            snaps: Vec::new(),
            cells_since_snap: 0,
            spare_hours: Vec::new(),
            lines: Vec::new(),
        };
    }

    /// A line from `t` to the nearest stations in `pool`, within `max_km`; searched in widening
    /// corridors covering all candidate goals before falling back to the whole landmass.
    pub fn line_to(&mut self, t: &'a Settlement, pool: &[&'a Settlement], max_km: f64, whole_land: bool) -> RouteLineResult {
        let mut cand: Vec<(f64, &'a Settlement)> = pool.iter().map(|&x| (self.world.dist(x, t), x)).collect();
        let tries = RAIL_PLAN_RULES.attach_stations as usize;
        if cand.len() > tries {
            cand.select_nth_unstable_by(tries, nearer_first);
            cand.truncate(tries);
        }
        cand.sort_unstable_by(nearer_first);
        cand.retain(|&(d, s)| s.id != t.id && d <= max_km * 1000.0);
        let (Some(&(_, nearest)), Some(&(_, farthest))) = (cand.first(), cand.last()) else {
            return RouteLineResult { path: None, why: "no station in reach".to_string() };
        };
        let goals: Vec<(u32, f64)> = cand.iter().map(|&(_, s)| (s.cell_id, 0.0)).collect();
        let opts = RouteLineOpts { end_goals: Some(&goals), ..Default::default() };
        if !whole_land {
            let area = Some(self.gap_corridor(t, farthest));
            return self.route_line(&[t, nearest], area, &opts);
        }
        let targets: Vec<&'a Settlement> = cand.iter().map(|&(_, s)| s).collect();
        let mut last = RouteLineResult { path: None, why: String::new() };
        for tier in 0..=1u8 {
            let band = self.multi_goal_corridor(t, &targets, tier);
            last = self.route_line(&[t, nearest], Some(band), &opts);
            if last.path.is_some() || Self::corridor_widen_futile(&last.why) {
                return last;
            }
        }
        last
    }

    /// Takes a line through `stops` into the hours of the whole system. Where the plan so far
    /// follows the last one and this is the line it took next, the memo has what the line changes:
    /// the hours take it in when they are next read.
    pub fn take_line(&mut self, stops: &[u32], leg_hours: &[f64]) {
        let Plan { hours: hp, args, .. } = self;
        let taken = args.memo.taken.get_or_insert_with(Vec::new);
        let step = hp.taken_at;
        hp.taken_at += 1;
        hp.lines.push(LegHours { stops: stops.to_vec(), hours: leg_hours.to_vec() });
        if hp.taken_follows {
            if taken.get(step).is_some_and(|had| had.stops == stops && had.hours == leg_hours) {
                return;
            }
            hp.settle(taken, step);
            hp.part_from(taken, step);
        }
        // From here this plan is its own: what later lines change is kept anew, and what lines
        // would save once this one is taken is no longer what the last plan read.
        hp.taken_follows = false;
        hp.saved.truncate(step + 1);
        if taken.len() > step {
            taken.truncate(step);
            hp.taken_cells = taken.iter().map(|t| t.cells.len()).sum();
        }
        // Only while every line of this plan so far is kept.
        let keeping = hp.taken_keeps && taken.len() == step;
        hp.taken_keeps = keeping;
        let line = LineStops::new(&hp.idx, stops, leg_hours);
        let (cells, values) = hp.relax_through(&line, keeping);
        if !keeping {
            return;
        }
        hp.taken_cells += cells.len();
        hp.count_kept(cells.len(), step + 1);
        taken.push(TakenLine { stops: stops.to_vec(), hours: leg_hours.to_vec(), cells, values });
        // Past this much kept, the rest of this plan's lines are worked out each time.
        if hp.taken_cells > TAKEN_CELLS_MOST {
            hp.taken_keeps = false;
        }
    }

    /// The stations along `path` and the hours of each stretch between them.
    pub fn leg_hours_of(&self, path: &[u32]) -> LegHours {
        let mut stops: Vec<u32> = Vec::new();
        let mut hours: Vec<f64> = Vec::new();
        for (lo, hi) in self.world.split_ranges_at_stations(path) {
            if stops.is_empty() {
                stops.push(self.world.settlement_by_cell[&path[lo]].id);
            }
            stops.push(self.world.settlement_by_cell[&path[hi]].id);
            hours.push(self.world.path_meters(&path[lo..=hi]) / 1000.0 / SPEED_RAIL + STOP_HOURS);
        }
        LegHours { stops, hours }
    }
}
