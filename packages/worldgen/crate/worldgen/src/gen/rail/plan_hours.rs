//! Port of packages/generator/src/rail/plan-hours.ts.
//!
//! The line to a place that keeps neighbours near, and the hours a line saves the journeys that trade.

use rustc_hash::FxHashMap;

use crate::core::{LandRouteSurface, Route, RouteMedium, Settlement};
use crate::gen::det_geo::haversine_meters;
use crate::gen::min_heap::MinHeap;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_memo::TakenLine;
use crate::gen::rail::plan_route_line::{RouteLineOpts, RouteLineResult};
use crate::gen::rail::rules::RAIL_PLAN_RULES;
use fmg_js::{JsMap, JsSet};

/// `DEFAULT_TRAVEL_SPEEDS_KMH` (core), the modes the planner reads.
pub const SPEED_SEA: f64 = 9.0;
pub const SPEED_RIVER: f64 = 6.0;
pub const SPEED_TRAIL: f64 = 4.0;
pub const SPEED_UNPAVED_ROAD: f64 = 5.0;
pub const SPEED_PAVED_ROAD: f64 = 7.0;
pub const SPEED_RAIL: f64 = 60.0;
pub const SPEED_AIRSHIP: f64 = 90.0;
/// Hours a train loses at each stretch's station stop.
pub const STOP_HOURS: f64 = 0.25;
/// Rail a landmass is built to, as a share of its paved road before rail.
pub const RAIL_TARGET_SHARE: f64 = 0.5;
/// Branches and other lines laid after the capitals are joined, as a share of the main lines that join them.
pub const BRANCH_SHARE: f64 = 1.0;
/// Most cells of the hours kept in `memo.taken`.
const TAKEN_CELLS_MOST: usize = 12_000_000;

/// `legHoursOf`'s result.
#[derive(Clone, Debug, Default)]
pub struct LegHours {
    pub stops: Vec<u32>,
    pub hours: Vec<f64>,
}

/// `planHours`'s part.
#[derive(Default)]
pub struct PlanHours {
    pub(crate) n: usize,
    pub(crate) idx: FxHashMap<u32, usize>,
    /// `H`: hours between every two settlements (by index of sorted id), row-major.
    pub(crate) h: Vec<f64>,
    pub(crate) demand_by: JsMap<usize, Vec<(usize, f64)>>,
    pub(crate) taken_at: usize,
    pub(crate) taken_follows: bool,
    pub(crate) taken_keeps: bool,
    pub(crate) taken_cells: usize,
    pub(crate) row_before: Vec<f64>,
    pub(crate) changed_cells: Vec<u32>,
    pub(crate) changed_hours: Vec<f64>,
}

/// `routeKmOf(r)`.
pub fn route_km_of(r: &Route, r_planet: f64) -> f64 {
    if r.length_meters.unwrap_or(0.0) > 0.0 {
        return r.length_meters.unwrap() / 1000.0;
    }
    let c = &r.coordinates;
    let mut m = 0.0;
    let mut i = 0;
    while i + 3 < c.len() {
        m += haversine_meters(c[i] as f64, c[i + 1] as f64, c[i + 2] as f64, c[i + 3] as f64, r_planet);
        i += 2;
    }
    m / 1000.0
}

/// `speedOf(r)`.
pub fn speed_of(r: &Route) -> f64 {
    match r.medium {
        RouteMedium::Land => {
            if r.surface == Some(LandRouteSurface::PavedRoad) {
                SPEED_PAVED_ROAD
            } else {
                SPEED_UNPAVED_ROAD
            }
        }
        RouteMedium::Sea => SPEED_SEA,
        RouteMedium::River => SPEED_RIVER,
        _ => 0.0,
    }
}

impl<'a> Plan<'a> {
    /// `planHours(args, worldPart, economyPart, callsPart, corridorPart, routeLinePart)`.
    pub fn plan_hours(&mut self) {
        let r_planet = self.world.r;
        let mut ids: Vec<u32> = self.args.ordered_settlements.iter().map(|s| s.id).collect();
        fmg_js::sort::v8_sort_copy(&mut ids, |a, b| a as f64 - b as f64);
        let n = ids.len();
        let mut idx: FxHashMap<u32, usize> = FxHashMap::default();
        for (i, &id) in ids.iter().enumerate() {
            idx.insert(id, i);
        }
        let memo = &mut self.args.memo;
        let h: Vec<f64> = match &memo.road_hours {
            Some(rh) => rh.clone(),
            None => {
                let mut adj: Vec<Vec<(usize, f64)>> = vec![Vec::new(); n];
                for r in self.args.base_routes {
                    let v = speed_of(r);
                    let a = idx.get(&(r.from_settlement_id as u32)).copied().filter(|_| r.from_settlement_id >= 0);
                    let b = idx.get(&(r.to_settlement_id as u32)).copied().filter(|_| r.to_settlement_id >= 0);
                    let (Some(a), Some(b)) = (a, b) else { continue };
                    if !(v > 0.0) || a == b {
                        continue;
                    }
                    let hr = route_km_of(r, r_planet) / v;
                    adj[a].push((b, hr));
                    adj[b].push((a, hr));
                }
                let mut h = vec![f64::INFINITY; n * n];
                for s in 0..n {
                    let mut heap = MinHeap::new();
                    h[s * n + s] = 0.0;
                    heap.push(s as u32, 0.0);
                    while let Some((u, key)) = heap.pop() {
                        let u = u as usize;
                        if key > h[s * n + u] + 1e-12 {
                            continue;
                        }
                        for &(v, hr) in &adj[u] {
                            let nh = key + hr;
                            if nh < h[s * n + v] - 1e-12 {
                                h[s * n + v] = nh;
                                heap.push(v as u32, nh);
                            }
                        }
                    }
                }
                memo.road_hours = Some(h.clone());
                h
            }
        };
        // Demand, grouped by origin.
        let mut demand_by: JsMap<usize, Vec<(usize, f64)>> = JsMap::default();
        for p in &self.economy().pairs {
            let (Some(&a), Some(&b)) = (idx.get(&p.a), idx.get(&p.b)) else { continue };
            demand_by.entry(a).or_default().push((b, p.tonnes));
        }
        let taken = self.args.memo.taken.get_or_insert_with(Vec::new);
        let taken_cells: usize = taken.iter().map(|t| t.cells.len()).sum();
        self.hours = PlanHours {
            n,
            idx,
            h,
            demand_by,
            taken_at: 0,
            taken_follows: true,
            taken_keeps: true,
            taken_cells,
            row_before: vec![0.0; n],
            changed_cells: Vec::with_capacity(1024),
            changed_hours: Vec::with_capacity(1024),
        };
    }

    /// `lineTo(t, pool, maxKm, exclude, wholeLand)`: a line from `t` to the nearest stations in `pool`.
    pub fn line_to(&mut self, t: &'a Settlement, pool: &[&'a Settlement], max_km: f64, exclude: Option<&JsSet<u32>>, whole_land: bool) -> RouteLineResult {
        let mut cand: Vec<&'a Settlement> = pool.iter().copied().filter(|x| !exclude.is_some_and(|e| e.contains(&x.id))).collect();
        {
            let w = &self.world;
            let cmp = |a: &&Settlement, b: &&Settlement| {
                let d = w.dist(a, t) - w.dist(b, t);
                if fmg_js::truthy(d) {
                    d
                } else {
                    a.id as f64 - b.id as f64
                }
            };
            fmg_js::sort::sort_by(&mut cand, cmp);
        }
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
        {
            let w = &self.world;
            fmg_js::sort::sort_by(&mut by_near, |a, b| {
                let d = w.dist(a, t) - w.dist(b, t);
                if fmg_js::truthy(d) {
                    d
                } else {
                    a.id as f64 - b.id as f64
                }
            });
        }
        let area = if whole_land { None } else { Some(self.gap_corridor(t, by_near[by_near.len() - 1])) };
        let opts = RouteLineOpts { end_goals: Some(&goals), ..Default::default() };
        self.route_line(&[t, by_near[0]], area, &opts)
    }

    /// `hoursSaved(stops, legHours)`: tonne-hours a year a line through `stops` would save.
    pub fn hours_saved(&self, stops: &[u32], leg_hours: &[f64]) -> f64 {
        let hp = &self.hours;
        let n = hp.n;
        let h = &hp.h;
        let k = stops.len();
        let at: Vec<usize> = stops.iter().map(|id| hp.idx[id]).collect();
        let mut along: Vec<f64> = Vec::with_capacity(leg_hours.len() + 1);
        along.push(0.0);
        for i in 0..leg_hours.len() {
            along.push(along[i] + leg_hours[i]);
        }
        let mut saved = 0.0;
        let mut entry = vec![0.0f64; k];
        for (&a, list) in &hp.demand_by {
            // Best time from a to each station of the line, by the line itself from where a joins it.
            for j in 0..k {
                let mut best = f64::INFINITY;
                for i in 0..k {
                    let t = h[a * n + at[i]] + (along[j] - along[i]).abs();
                    if t < best {
                        best = t;
                    }
                }
                entry[j] = best;
            }
            for &(b, tonnes) in list {
                let now = h[a * n + b];
                let mut best = now;
                for j in 0..k {
                    let t = entry[j] + h[at[j] * n + b];
                    if t < best {
                        best = t;
                    }
                }
                if best < now {
                    saved += tonnes * (if now.is_finite() { now - best } else { 24.0 * 30.0 });
                }
            }
        }
        saved
    }

    /// `takeLine(stops, legHours)`: the hours of the whole system once a line through `stops` is laid.
    pub fn take_line(&mut self, stops: &[u32], leg_hours: &[f64]) {
        let Plan { hours: hp, args, .. } = self;
        let taken = args.memo.taken.get_or_insert_with(Vec::new);
        let step = hp.taken_at;
        hp.taken_at += 1;
        if hp.taken_follows {
            if let Some(had) = taken.get(step) {
                if had.stops.len() == stops.len()
                    && had.hours.len() == leg_hours.len()
                    && had.stops.iter().zip(stops).all(|(x, y)| x == y)
                    && had.hours.iter().zip(leg_hours).all(|(x, y)| x == y)
                {
                    for i in 0..had.cells.len() {
                        hp.h[had.cells[i] as usize] = had.values[i];
                    }
                    return;
                }
            }
        }
        // From here this plan is its own: what later lines change is kept anew.
        hp.taken_follows = false;
        if taken.len() > step {
            taken.truncate(step);
            hp.taken_cells = taken.iter().map(|t| t.cells.len()).sum();
        }
        // Only while every line of this plan so far is kept.
        let keeping = hp.taken_keeps && taken.len() == step;
        if !keeping {
            hp.taken_keeps = false;
        }
        hp.changed_cells.clear();
        hp.changed_hours.clear();
        let n = hp.n;
        let k = stops.len();
        let at: Vec<usize> = stops.iter().map(|id| hp.idx[id]).collect();
        let mut along: Vec<f64> = Vec::with_capacity(leg_hours.len() + 1);
        along.push(0.0);
        for i in 0..leg_hours.len() {
            along.push(along[i] + leg_hours[i]);
        }
        let h = &mut hp.h;
        let mut to_line = vec![0.0f64; n * k];
        for a in 0..n {
            for j in 0..k {
                let mut best = f64::INFINITY;
                for i in 0..k {
                    let t = h[a * n + at[i]] + (along[j] - along[i]).abs();
                    if t < best {
                        best = t;
                    }
                }
                to_line[a * k + j] = best;
            }
        }
        let mut from_line = vec![0.0f64; k * n];
        for j in 0..k {
            for b in 0..n {
                from_line[j * n + b] = h[at[j] * n + b];
            }
        }
        for a in 0..n {
            let row = a * n;
            if keeping {
                hp.row_before.copy_from_slice(&h[row..row + n]);
            }
            for j in 0..k {
                let to = to_line[a * k + j];
                // No way to the line here: nothing it leads to is nearer.
                if to == f64::INFINITY {
                    continue;
                }
                let line = j * n;
                for b in 0..n {
                    let t = to + from_line[line + b];
                    if t < h[row + b] {
                        h[row + b] = t;
                    }
                }
            }
            if keeping {
                for b in 0..n {
                    if h[row + b] == hp.row_before[b] {
                        continue;
                    }
                    hp.changed_cells.push((row + b) as u32);
                    hp.changed_hours.push(h[row + b]);
                }
            }
        }
        if !keeping {
            return;
        }
        let changed = hp.changed_cells.len();
        taken.push(TakenLine { stops: stops.to_vec(), hours: leg_hours.to_vec(), cells: hp.changed_cells.clone(), values: hp.changed_hours.clone() });
        hp.taken_cells += changed;
        // Past this much kept, the rest of this plan's lines are worked out each time.
        if hp.taken_cells > TAKEN_CELLS_MOST {
            hp.taken_keeps = false;
        }
    }

    /// `legHoursOf(path)`.
    pub fn leg_hours_of(&self, path: &[u32]) -> LegHours {
        let mut stops: Vec<u32> = Vec::new();
        let mut hours: Vec<f64> = Vec::new();
        for (lo, hi) in self.world.split_ranges_at_stations(path) {
            let seg = &path[lo..=hi];
            if stops.is_empty() {
                stops.push(self.world.settlement_by_cell[&seg[0]].id);
            }
            stops.push(self.world.settlement_by_cell[&seg[seg.len() - 1]].id);
            hours.push(self.path_meters(seg) / 1000.0 / SPEED_RAIL + STOP_HOURS);
        }
        LegHours { stops, hours }
    }
}
