//! Port of packages/generator/src/rail/plan-corridor.ts.
//!
//! A line sketched through the places it should call at, and whether it keeps neighbours near and
//! closes no small ring.

use rustc_hash::FxHashMap;

use crate::core::Settlement;
use crate::gen::rail::dry_land::is_dry_land_cell;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_economy::rail_meters_over;
use crate::gen::rail::plan_world::PlanWorld;
use crate::gen::rail::report::RailLineKind;
use crate::gen::rail::rules::RAILWAY_ENGINEERING_RULES;
use crate::gen::rail::search_types::grade_forbids;
use crate::gen::rail_economics::stage1_grade_penalty;
use crate::gen::voronoi_geom::find_nearest_cell;
use fmg_js::JsMap;

/// A bridge span: its length and the water under it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct BridgeSpan {
    pub meters: f64,
    pub water_meters: f64,
}

/// `PlannedLine` (of plan-corridor.ts).
#[derive(Clone, Debug)]
pub struct PlannedLine {
    pub kind: RailLineKind,
    pub path: Vec<u32>,
}

/// `stopsShort.now`: the end a refused line would stop short at (station id), and the station it points at.
#[derive(Clone, Copy, Debug)]
pub struct StopsShort<'a> {
    pub at: u32,
    pub to: &'a Settlement,
}

/// `planCorridor`'s part.
#[derive(Default)]
pub struct PlanCorridor<'a> {
    /// `bridgeSpans`, by `(min, max)` cell.
    pub(crate) bridge_spans: FxHashMap<(u32, u32), Option<BridgeSpan>>,
    /// `plainStepCosts` (NaN: not yet worked out).
    pub(crate) plain_step_costs: Vec<f64>,
    /// `neighboursWhy.now`.
    pub neighbours_why: String,
    pub stops_short: Option<StopsShort<'a>>,
    /// `farApart.now`.
    pub far_apart: Option<(u32, u32)>,
    /// `runningOn.now`.
    pub running_on: bool,
    pub planned: Vec<PlannedLine>,
    pub km_on_land: JsMap<i32, f64>,
}

impl<'a> PlanCorridor<'a> {
    /// `plainStepCost(he, v)` on the world (kept by half-edge).
    pub fn plain_step_cost_in(&mut self, world: &mut PlanWorld<'a>, he: u32, v: u32) -> f64 {
        let had = self.plain_step_costs[he as usize];
        if !had.is_nan() {
            return had;
        }
        let c = plain_step_cost_of(world, he, v);
        self.plain_step_costs[he as usize] = c;
        c
    }

    /// `bridgeSpan(a, b)` on the world.
    pub fn bridge_span_in(&mut self, world: &PlanWorld<'a>, step_meters: impl Fn(u32, u32) -> f64, a: u32, b: u32) -> Option<BridgeSpan> {
        let key = if a < b { (a, b) } else { (b, a) };
        if let Some(had) = self.bridge_spans.get(&key) {
            return *had;
        }
        let state = world.state;
        let mesh = &state.mesh;
        let meters = step_meters(a, b);
        let mut water = 0.0;
        let n = fmg_js::max(2.0, (meters / 250.0).ceil());
        let mut at = a as usize;
        let (alon, alat) = (mesh.cell_lon[a as usize] as f64, mesh.cell_lat[a as usize] as f64);
        let (blon, blat) = (mesh.cell_lon[b as usize] as f64, mesh.cell_lat[b as usize] as f64);
        let mut i = 1.0;
        while i < n {
            let t = i / n;
            at = find_nearest_cell(mesh, alon + (blon - alon) * t, alat + (blat - alat) * t, at as f64);
            if !is_dry_land_cell(state, at as u32) {
                water += meters / n;
            }
            i += 1.0;
        }
        let elev = &state.cells.elevation_meters;
        let grade = (elev[b as usize] as f64 - elev[a as usize] as f64).abs() / fmg_js::max(1.0, meters);
        let out = if water <= RAILWAY_ENGINEERING_RULES.bridge_max_water_km * 1000.0 && grade <= RAILWAY_ENGINEERING_RULES.ruling_gradient {
            Some(BridgeSpan { meters, water_meters: water })
        } else {
            None
        };
        self.bridge_spans.insert(key, out);
        out
    }
}

/// `plainStepCostOf(he, v)`: the search's own cost of a step, straight on, on new track.
pub fn plain_step_cost_of(world: &mut PlanWorld<'_>, he: u32, v: u32) -> f64 {
    let m = &mut world.he_metrics;
    if m.ensure(he) != 1 {
        return f64::INFINITY;
    }
    let m = &world.he_metrics;
    let tr = m.tunnel();
    if grade_forbids(m, tr, he, -1, 0.0) {
        return f64::INFINITY;
    }
    let h = he as usize;
    let tunnelled = m.steep[h] == 1 && tr.is_some();
    let slope = if tunnelled { tr.unwrap().grade } else { m.raw_slope[h] as f64 };
    let grade_penalty = stage1_grade_penalty(slope, RAILWAY_ENGINEERING_RULES.steep_grade_onset);
    let d = m.dist_meters[h] as f64;
    let under = if tunnelled { tr.unwrap().meters[h] as f64 } else { 0.0 };
    let climb = (if tunnelled { tr.unwrap().grade * d } else { m.climb_meters[h] as f64 }) * RAILWAY_ENGINEERING_RULES.climb_cost_meters_per_meter;
    let snap = if world.settlement_cells.contains(&v) { 0.52 } else { 1.0 };
    ((d - under) * m.static_multiplier[h] as f64 * grade_penalty
        + under * (if tunnelled { tr.unwrap().cost_per_meter[h] as f64 } else { 0.0 })
        + climb)
        * snap
}

impl<'a> Plan<'a> {
    /// `planCorridor(args, reportPart, worldPart, pathsPart, defectsPart, economyPart, callsPart)`.
    pub fn plan_corridor(&mut self) {
        let total = self.args.state.mesh.cell_neighbor_ids.len();
        let plain_step_costs = self
            .args
            .memo
            .plain_step_costs
            .take()
            .filter(|v| v.len() == total)
            .unwrap_or_else(|| vec![f64::NAN; total]);
        let bridge_spans = std::mem::take(&mut self.args.memo.bridge_spans);
        self.corridor = PlanCorridor { bridge_spans, plain_step_costs, ..Default::default() };
    }

    /// `bridgeSpan(a, b)`.
    pub fn bridge_span(&mut self, a: u32, b: u32) -> Option<BridgeSpan> {
        let (world, paths) = (&self.world, &self.paths);
        self.corridor.bridge_span_in(world, |u, v| crate::gen::rail::plan_paths::cell_meters(world, paths, u, v), a, b)
    }

    /// `plainStepCost(he, v)`.
    pub fn plain_step_cost(&mut self, he: u32, v: u32) -> f64 {
        self.corridor.plain_step_cost_in(&mut self.world, he, v)
    }

    /// `stationsNear(s, km, pool)`.
    pub fn stations_near(&self, s: &Settlement, km: f64, pool: impl IntoIterator<Item = u32>) -> Vec<&'a Settlement> {
        let mut out = Vec::new();
        for id in pool {
            let o = self.world.settlement_by_id[&id];
            if o.id != s.id && self.world.dist(o, s) < km * 1000.0 {
                out.push(o);
            }
        }
        out
    }

    /// `ringClosedBy(path)`: shortest ring, metres of track, that laying `path` would close (Infinity when none).
    pub fn ring_closed_by(&self, path: &[u32]) -> f64 {
        let w = &self.world;
        let stops: Vec<u32> = path.iter().filter(|c| w.settlement_cells.contains(c)).map(|c| w.settlement_by_cell[c].id).collect();
        let on_net: Vec<u32> = stops.into_iter().filter(|id| w.stations.contains(id)).collect();
        if on_net.len() < 2 {
            return f64::INFINITY;
        }
        let links = self.rail_links(&[]);
        let mut best = f64::INFINITY;
        let mut along: Vec<f64> = Vec::with_capacity(path.len());
        along.push(0.0);
        for i in 0..path.len() - 1 {
            along.push(along[i] + self.cell_meters(path[i], path[i + 1]));
        }
        let mut index_of: FxHashMap<u32, usize> = FxHashMap::default();
        for (i, c) in path.iter().enumerate() {
            if let Some(s) = w.settlement_by_cell.get(c) {
                index_of.insert(s.id, i);
            }
        }
        for i in 0..on_net.len() {
            let back = rail_meters_over(&links, on_net[i]).meters;
            for j in i + 1..on_net.len() {
                let Some(&m) = back.get(&on_net[j]) else { continue };
                best = fmg_js::min(best, m + (along[index_of[&on_net[j]]] - along[index_of[&on_net[i]]]).abs());
            }
        }
        best
    }

    /// `onLandStations(land)`.
    pub fn on_land_stations(&self, land: i32) -> Vec<&'a Settlement> {
        match self.calls.settlements_on_land.get(&land) {
            Some(list) => list.iter().copied().filter(|s| self.world.stations.contains(&s.id)).collect(),
            None => Vec::new(),
        }
    }
}
