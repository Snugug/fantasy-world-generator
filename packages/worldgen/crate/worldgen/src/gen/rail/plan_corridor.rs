//! A line sketched through the places it should call at, and whether it keeps neighbours near and
//! closes no small ring.

use rustc_hash::FxHashMap;
use std::collections::BTreeMap;

use crate::core::geo::haversine_meters;
use crate::core::Settlement;
use crate::gen::rail::dry_land::is_dry_land_cell;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_memo::Mask;
use crate::gen::rail::plan_route_line::{RouteLineOpts, RouteLineResult};
use crate::gen::rail::plan_world::PlanWorld;
use crate::gen::rail::report::RailLineKind;
use crate::gen::rail::rules::{RAILWAY_ENGINEERING_RULES, RAIL_NETWORK_RULES};
use crate::gen::rail::search_types::grade_forbids;
use crate::gen::rail_economics::stage1_grade_penalty;
use crate::gen::voronoi_geom::find_nearest_cell;
use rustc_hash::FxHashSet;
use std::rc::Rc;

/// A bridge span: its length and the water under it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct BridgeSpan {
    pub meters: f64,
    pub water_meters: f64,
}

/// A line laid by the plan, and its kind.
#[derive(Clone, Debug)]
pub struct PlannedLine {
    pub kind: RailLineKind,
    pub path: Vec<u32>,
}

/// The end a refused line would stop short at (station id), and the station it points at.
#[derive(Clone, Copy, Debug)]
pub struct StopsShort<'a> {
    pub at: u32,
    pub to: &'a Settlement,
}

/// What the plan keeps of the lines it lays and of the step prices it has worked out.
#[derive(Default)]
pub struct PlanCorridor<'a> {
    /// Bridge spans, by `(min, max)` cell.
    pub(crate) bridge_spans: FxHashMap<(u32, u32), Option<BridgeSpan>>,
    /// The search's own cost of each step, straight on, on new track (NaN: not yet worked out).
    pub(crate) plain_step_costs: Vec<f64>,
    /// Why the last line was found to crowd its neighbours.
    pub neighbours_why: String,
    pub stops_short: Option<StopsShort<'a>>,
    pub far_apart: Option<(u32, u32)>,
    pub running_on: bool,
    pub planned: Vec<PlannedLine>,
    /// Km of new track laid on each landmass (reported in land order).
    pub km_on_land: BTreeMap<i32, f64>,
}

impl<'a> PlanCorridor<'a> {
    /// The search's own cost of step `he` into `v`, straight on, on new track (kept by half-edge;
    /// Infinity where the step may not be laid).
    #[inline]
    pub fn plain_step_cost(&mut self, world: &mut PlanWorld<'_>, he: u32, v: u32) -> f64 {
        let h = he as usize;
        if self.plain_step_costs[h].is_nan() {
            self.plain_step_costs[h] = plain_step_cost_of(world, he, v);
        }
        self.plain_step_costs[h]
    }

    /// The bridge from cell `a` to cell `b`, where the water under it and the grade allow one. It
    /// runs between the places track passes through the two cells (a town's own place in its cell,
    /// which may lie across a bay from the cell's centre), as the laid line does.
    pub fn bridge_span(&mut self, world: &PlanWorld<'_>, a: u32, b: u32) -> Option<BridgeSpan> {
        let key = if a < b { (a, b) } else { (b, a) };
        if let Some(had) = self.bridge_spans.get(&key) {
            return *had;
        }
        let state = world.state;
        let mesh = &state.mesh;
        let nodes = &world.nodes;
        let (alon, alat) = (nodes.lon[a as usize], nodes.lat[a as usize]);
        let (blon, blat) = (nodes.lon[b as usize], nodes.lat[b as usize]);
        let meters = haversine_meters(alon, alat, blon, blat, state.meta.planet_radius_meters);
        let elev = &state.cells.elevation_meters;
        let grade = (elev[b as usize] as f64 - elev[a as usize] as f64).abs() / f64::max(1.0, meters);
        if grade > RAILWAY_ENGINEERING_RULES.ruling_gradient {
            self.bridge_spans.insert(key, None);
            return None;
        }
        let mut water = 0.0;
        let max_water = RAILWAY_ENGINEERING_RULES.bridge_max_water_km * 1000.0;
        let n = f64::max(2.0, (meters / 250.0).ceil());
        let step_m = meters / n;
        let mut at = a as usize;
        let mut i = 1.0;
        while i < n {
            let t = i / n;
            at = find_nearest_cell(mesh, alon + (blon - alon) * t, alat + (blat - alat) * t, at as f64);
            if !is_dry_land_cell(state, at as u32) {
                water += step_m;
                if water > max_water {
                    self.bridge_spans.insert(key, None);
                    return None;
                }
            }
            i += 1.0;
        }
        let out = Some(BridgeSpan { meters, water_meters: water });
        self.bridge_spans.insert(key, out);
        out
    }
}

/// The search's own cost of a step, straight on, on new track.
fn plain_step_cost_of(world: &mut PlanWorld<'_>, he: u32, v: u32) -> f64 {
    if world.he_metrics.ensure(he) != 1 {
        return f64::INFINITY;
    }
    let m = &world.he_metrics;
    let tr = m.tunnel();
    if grade_forbids(m, tr, he, -1, 0.0) {
        return f64::INFINITY;
    }
    let h = he as usize;
    let d = m.dist_meters[h] as f64;
    let tunnel = tr.filter(|_| m.steep[h] == 1);
    let (slope, under, climb, under_cost) = match tunnel {
        Some(t) => (t.grade, t.meters[h] as f64, t.grade * d, t.cost_per_meter[h] as f64),
        None => (m.raw_slope[h] as f64, 0.0, m.climb_meters[h] as f64, 0.0),
    };
    let grade_penalty = stage1_grade_penalty(slope, RAILWAY_ENGINEERING_RULES.steep_grade_onset);
    let climb = climb * RAILWAY_ENGINEERING_RULES.climb_cost_meters_per_meter;
    let snap = if world.settlement_cells.contains(&v) { 0.52 } else { 1.0 };
    ((d - under) * m.static_multiplier[h] as f64 * grade_penalty + under * under_cost + climb) * snap
}

impl<'a> Plan<'a> {
    /// The corridor part, with the step prices and bridge spans the memo kept.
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

    /// The shortest ring, metres of track, that laying `path` would close (Infinity when none).
    pub fn ring_closed_by(&mut self, path: &[u32]) -> f64 {
        let w = &self.world;
        let on_net: Vec<u32> = path.iter().filter_map(|c| w.settlement_by_cell.get(c)).map(|s| s.id).filter(|id| w.stations.contains(id)).collect();
        if on_net.len() < 2 {
            return f64::INFINITY;
        }
        let links = self.rail_links(&[]);
        let mut best = f64::INFINITY;
        let mut along: Vec<f64> = vec![0.0];
        for (i, p) in path.windows(2).enumerate() {
            along.push(along[i] + self.world.cell_meters(p[0], p[1]));
        }
        // The last index of each station on the path.
        let index_of: FxHashMap<u32, usize> =
            path.iter().enumerate().filter_map(|(i, c)| self.world.settlement_by_cell.get(c).map(|s| (s.id, i))).collect();
        let search = &mut self.crowding.meters_search;
        for i in 0..on_net.len() {
            search.run(&links, on_net[i]);
            let back = &search.found.meters;
            for j in i + 1..on_net.len() {
                let Some(&m) = back.get(&on_net[j]) else { continue };
                best = f64::min(best, m + (along[index_of[&on_net[j]]] - along[index_of[&on_net[i]]]).abs());
            }
        }
        best
    }

    /// The stations on landmass `land`.
    pub fn on_land_stations(&self, land: i32) -> Vec<&'a Settlement> {
        let list = self.calls.settlements_on_land.get(&land).map_or(&[][..], |l| &l[..]);
        list.iter().copied().filter(|s| self.world.stations.contains(&s.id)).collect()
    }

    /// The corridor between `a` and `b` at widening `tier` (0 = 1.4x, 1 = 2.6x, 2 = 3.2x), kept in `memo.corridor`.
    pub fn corridor_tier(&mut self, a: &Settlement, b: &Settlement, tier: u8) -> Mask {
        let key = (a.id.min(b.id), a.id.max(b.id), tier);
        if let Some(kept) = self.args.memo.corridor.get(&key) {
            return kept.clone();
        }
        let (factor, margin) = match tier {
            0 => (RAIL_NETWORK_RULES.max_stretch_detour, 2.0),
            1 => (2.6, 4.5),
            _ => (3.2, 6.0),
        };
        let kept: Mask = Rc::new(self.corridor_of(a, b, factor, margin));
        self.args.memo.corridor.insert(key, kept.clone());
        self.args.memo.kept_corridors.get_or_insert_with(FxHashSet::default).insert(Rc::as_ptr(&kept) as usize);
        kept
    }

    /// The narrow 1.4x corridor between `a` and `b` (kept in `memo.corridor`).
    pub fn gap_corridor(&mut self, a: &Settlement, b: &Settlement) -> Mask {
        self.corridor_tier(a, b, 0)
    }

    /// Cells no farther from `a` and `b` together than `factor` times their straight distance plus `margin` cells.
    pub fn corridor_of(&self, a: &Settlement, b: &Settlement, factor: f64, margin: f64) -> Vec<u8> {
        let mesh = &self.args.state.mesh;
        let r = self.world.r;
        let mut mask = vec![0u8; mesh.cell_count as usize];
        let reach = factor * self.world.dist(a, b) + margin * self.calls.cell_km * 1000.0;
        let mut queue: Vec<u32> = vec![a.cell_id];
        mask[a.cell_id as usize] = 1;
        let mut i = 0;
        while i < queue.len() {
            let c = queue[i] as usize;
            for k in mesh.cell_neighbor_offsets[c] as usize..mesh.cell_neighbor_offsets[c + 1] as usize {
                let nb = mesh.cell_neighbor_ids[k];
                if mask[nb as usize] == 1 {
                    continue;
                }
                let lon = mesh.cell_lon[nb as usize] as f64;
                let lat = mesh.cell_lat[nb as usize] as f64;
                if haversine_meters(a.lon, a.lat, lon, lat, r) + haversine_meters(lon, lat, b.lon, b.lat, r) > reach {
                    continue;
                }
                mask[nb as usize] = 1;
                queue.push(nb);
            }
            i += 1;
        }
        mask[b.cell_id as usize] = 1;
        mask
    }

    /// Whether widening a corridor cannot fix a `route_line` failure (either no track can enter
    /// or leave the endpoints at all, or a path was already found inside the narrower corridor and
    /// failed only on intermediate call/clearance settling).
    #[inline]
    pub(crate) fn corridor_widen_futile(why: &str) -> bool {
        why.contains("every way into the goal refused")
            || why.contains("starts 0,")
            || why.starts_with("could not keep clear of ")
            || why.starts_with("could not call at ")
            || why == "calls did not settle"
    }

    /// A line through `stops`, searched in progressively wider corridors (1.4x -> 2.6x).
    pub fn route_line_banded(&mut self, stops: &[&'a Settlement], opts: &RouteLineOpts<'_>) -> RouteLineResult {
        let (a, b) = (stops[0], stops[stops.len() - 1]);
        let band0 = self.corridor_tier(a, b, 0);
        let r0 = self.route_line(stops, Some(band0), opts);
        if r0.path.is_some() || Self::corridor_widen_futile(&r0.why) {
            return r0;
        }
        let band1 = self.corridor_tier(a, b, 1);
        self.route_line(stops, Some(band1), opts)
    }

    /// Union of ellipses from `t` to each target in `targets` (tier 0 = 1.5x + 3 cells, tier 1 = 2.4x + 4 cells).
    pub(crate) fn multi_goal_corridor(&mut self, t: &Settlement, targets: &[&Settlement], tier: u8) -> Mask {
        let ids: Vec<u32> = targets.iter().map(|s| s.id).collect();
        let key = (t.id, ids, tier);
        if let Some(kept) = self.args.memo.multi_corridor.get(&key) {
            return kept.clone();
        }
        let (factor, margin) = if tier == 0 { (1.5, 3.0) } else { (3.0, 5.0) };
        let mask = Rc::new(self.multi_goal_corridor_of(t, targets, factor, margin));
        self.args.memo.multi_corridor.insert(key, mask.clone());
        self.args.memo.kept_corridors.get_or_insert_with(FxHashSet::default).insert(Rc::as_ptr(&mask) as usize);
        mask
    }

    fn multi_goal_corridor_of(&self, t: &Settlement, targets: &[&Settlement], factor: f64, margin: f64) -> Vec<u8> {
        let mesh = &self.args.state.mesh;
        let r = self.world.r;
        let mut mask = vec![0u8; mesh.cell_count as usize];
        let margin_m = margin * self.calls.cell_km * 1000.0;
        let max_excess_m = if factor <= 1.6 { 600_000.0 } else { 950_000.0 };
        let reaches: Vec<(f64, f64, f64)> = targets
            .iter()
            .map(|s| {
                let d = self.world.dist(t, s);
                let reach = (factor * d + margin_m).min(d + max_excess_m);
                (s.lon, s.lat, reach)
            })
            .collect();
        let mut queue: Vec<u32> = vec![t.cell_id];
        mask[t.cell_id as usize] = 1;
        let mut i = 0;
        while i < queue.len() {
            let c = queue[i] as usize;
            for k in mesh.cell_neighbor_offsets[c] as usize..mesh.cell_neighbor_offsets[c + 1] as usize {
                let nb = mesh.cell_neighbor_ids[k];
                if mask[nb as usize] == 1 {
                    continue;
                }
                let lon = mesh.cell_lon[nb as usize] as f64;
                let lat = mesh.cell_lat[nb as usize] as f64;
                let dt = haversine_meters(t.lon, t.lat, lon, lat, r);
                if !reaches.iter().any(|&(glon, glat, reach)| dt + haversine_meters(lon, lat, glon, glat, r) <= reach) {
                    continue;
                }
                mask[nb as usize] = 1;
                queue.push(nb);
            }
            i += 1;
        }
        for s in targets {
            mask[s.cell_id as usize] = 1;
        }
        mask
    }
}
