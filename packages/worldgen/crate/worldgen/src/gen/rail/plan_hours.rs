//! The line to a place that keeps neighbours near, and the hours a line saves the journeys that trade.

use rustc_hash::FxHashMap;

use crate::core::Settlement;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_hours_matrix::compute_road_hours;
pub use crate::gen::rail::plan_hours_matrix::{LegHours, BRANCH_SHARE, RAIL_TARGET_SHARE, SPEED_RAIL, STOP_HOURS};
use crate::gen::rail::plan_memo::TakenLine;
use crate::gen::rail::plan_route_line::{RouteLineOpts, RouteLineResult};
use crate::gen::rail::plan_world::PlanWorld;
use crate::gen::rail::rules::RAIL_PLAN_RULES;
use crate::math::cmp_f64;
use fmg_js::{JsMap, JsSet};

/// Most cells of the hours kept in `memo.taken`.
const TAKEN_CELLS_MOST: usize = 12_000_000;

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
    pub(crate) row_before: Vec<f64>,
}

/// A line's stops (as hour-matrix indices) and the hours along it to each.
struct LineStops {
    at: Vec<usize>,
    along: Vec<f64>,
}

impl LineStops {
    fn new(idx: &FxHashMap<u32, usize>, stops: &[u32], leg_hours: &[f64]) -> Self {
        let mut along: Vec<f64> = Vec::with_capacity(leg_hours.len() + 1);
        along.push(0.0);
        for &lh in leg_hours {
            along.push(along[along.len() - 1] + lh);
        }
        LineStops { at: stops.iter().map(|id| idx[id]).collect(), along }
    }

    /// Hours from the settlement whose hours are `row` to stop `j`, boarding the line at its best stop.
    #[inline]
    fn to_stop(&self, row: &[f64], j: usize) -> f64 {
        let mut best = f64::INFINITY;
        for i in 0..self.at.len() {
            let t = row[self.at[i]] + (self.along[j] - self.along[i]).abs();
            if t < best {
                best = t;
            }
        }
        best
    }

    /// Tonne-hours the line saves the trade out of settlement `a` (`entry`: scratch, one per stop).
    fn origin_saving(&self, h: &[f64], n: usize, entry: &mut [f64], a: usize, list: &[(usize, f64)]) -> f64 {
        let row_a = &h[a * n..a * n + n];
        let mut min_entry = f64::INFINITY;
        for (j, e) in entry.iter_mut().enumerate() {
            *e = self.to_stop(row_a, j);
            if *e < min_entry {
                min_entry = *e;
            }
        }
        if !min_entry.is_finite() {
            return 0.0;
        }
        let mut local = 0.0;
        for &(b, tonnes) in list {
            let now = row_a[b];
            if min_entry >= now {
                continue;
            }
            let mut best = now;
            for (j, &e) in entry.iter().enumerate() {
                let t = e + h[self.at[j] * n + b];
                if t < best {
                    best = t;
                }
            }
            if best < now {
                local += tonnes * (if now.is_finite() { now - best } else { 24.0 * 30.0 });
            }
        }
        local
    }
}

/// Settlements nearer `t` first (by id among equals).
fn by_distance_to<'w>(w: &'w PlanWorld<'_>, t: &'w Settlement) -> impl Fn(&&Settlement, &&Settlement) -> std::cmp::Ordering + 'w {
    move |a, b| cmp_f64(w.dist(a, t), w.dist(b, t)).then(a.id.cmp(&b.id))
}

impl PlanHours {
    /// Replays a line the memo kept at this step, if it is the same line: whether it was.
    fn replay(&mut self, had: Option<&TakenLine>, stops: &[u32], leg_hours: &[f64]) -> bool {
        let Some(had) = had.filter(|had| had.stops == stops && had.hours == leg_hours) else { return false };
        for (&c, &v) in had.cells.iter().zip(&had.values) {
            self.h[c as usize] = v;
        }
        true
    }

    /// Takes the line into the hours: every journey that is quicker by it. The cells it changed
    /// and their new hours, when `keeping`.
    fn relax_through(&mut self, line: &LineStops, keeping: bool) -> (Vec<u32>, Vec<f64>) {
        let (n, k) = (self.n, line.at.len());
        let h = &mut self.h;
        let mut to_line = vec![0.0f64; n * k];
        for a in 0..n {
            for j in 0..k {
                to_line[a * k + j] = line.to_stop(&h[a * n..a * n + n], j);
            }
        }
        let from_line: Vec<f64> = line.at.iter().flat_map(|&s| h[s * n..s * n + n].iter().copied()).collect();
        let (mut cells, mut hours) = (Vec::new(), Vec::new());
        for a in 0..n {
            let row = a * n;
            if keeping {
                self.row_before.copy_from_slice(&h[row..row + n]);
            }
            for j in 0..k {
                let to = to_line[a * k + j];
                // No way to the line here: nothing it leads to is nearer.
                if to == f64::INFINITY {
                    continue;
                }
                for b in 0..n {
                    let t = to + from_line[j * n + b];
                    if t < h[row + b] {
                        h[row + b] = t;
                    }
                }
            }
            if keeping {
                for b in (0..n).filter(|&b| h[row + b] != self.row_before[b]) {
                    cells.push((row + b) as u32);
                    hours.push(h[row + b]);
                }
            }
        }
        (cells, hours)
    }
}

impl<'a> Plan<'a> {
    /// The hours part: the hours by road and water (kept in the memo), and the trade by origin.
    pub fn plan_hours(&mut self) {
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
        let taken_cells = self.args.memo.taken.get_or_insert_with(Vec::new).iter().map(|t| t.cells.len()).sum();
        self.hours = PlanHours { n, idx, h, demand_by, taken_at: 0, taken_follows: true, taken_keeps: true, taken_cells, row_before: vec![0.0; n] };
    }

    /// A line from `t` to the nearest stations in `pool` (not `exclude`d), within `max_km`;
    /// searched in the corridor to the farthest of them unless `whole_land`.
    pub fn line_to(&mut self, t: &'a Settlement, pool: &[&'a Settlement], max_km: f64, exclude: Option<&JsSet<u32>>, whole_land: bool) -> RouteLineResult {
        let mut cand: Vec<&'a Settlement> = pool.iter().copied().filter(|x| !exclude.is_some_and(|e| e.contains(&x.id))).collect();
        cand.sort_by(by_distance_to(&self.world, t));
        let mut goals: JsMap<u32, f64> = JsMap::default();
        for &s in cand.iter().take(RAIL_PLAN_RULES.attach_stations as usize) {
            if s.id != t.id && self.world.dist(s, t) <= max_km * 1000.0 {
                goals.insert(s.cell_id, 0.0);
            }
        }
        if goals.is_empty() {
            return RouteLineResult { path: None, why: "no station in reach".to_string() };
        }
        let mut by_near: Vec<&'a Settlement> = goals.keys().map(|c| self.world.settlement_by_cell[c]).collect();
        by_near.sort_by(by_distance_to(&self.world, t));
        let area = if whole_land { None } else { Some(self.gap_corridor(t, by_near[by_near.len() - 1])) };
        let opts = RouteLineOpts { end_goals: Some(&goals), ..Default::default() };
        self.route_line(&[t, by_near[0]], area, &opts)
    }

    /// Tonne-hours a year a line through `stops` (with `leg_hours` between them) would save.
    pub fn hours_saved(&self, stops: &[u32], leg_hours: &[f64]) -> f64 {
        let hp = &self.hours;
        let line = LineStops::new(&hp.idx, stops, leg_hours);
        let mut entry = vec![0.0f64; stops.len()];
        hp.demand_by.iter().fold(0.0, |saved, (a, list)| saved + line.origin_saving(&hp.h, hp.n, &mut entry, *a, list))
    }

    /// Takes a line through `stops` into the hours of the whole system (read back from the memo
    /// where the plan so far follows the last one).
    pub fn take_line(&mut self, stops: &[u32], leg_hours: &[f64]) {
        let Plan { hours: hp, args, .. } = self;
        let taken = args.memo.taken.get_or_insert_with(Vec::new);
        let step = hp.taken_at;
        hp.taken_at += 1;
        if hp.taken_follows && hp.replay(taken.get(step), stops, leg_hours) {
            return;
        }
        // From here this plan is its own: what later lines change is kept anew.
        hp.taken_follows = false;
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
