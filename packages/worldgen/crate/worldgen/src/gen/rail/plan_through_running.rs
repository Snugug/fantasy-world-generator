//! Port of packages/generator/src/rail/plan-through-running.ts.
//!
//! Whether a train can run through each station a line meets, and the rules a line is held to
//! before it is laid. The part's closures are methods of `Plan`; its state (`stationCellsAll`)
//! lives in [`PlanThroughRunning`].

use crate::core::{AdministrativeTier, Settlement};
use crate::gen::det_geo::haversine_meters;
use crate::gen::det_math::det_cos;
use crate::gen::min_heap::MinHeap;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_corridor::StopsShort;
use crate::gen::rail::plan_economy::{rail_meters_over, RailLinks};
use crate::gen::rail::plan_legs::dot;
use crate::gen::rail::plan_route_line::RouteLineOpts;
use crate::gen::rail::rules::RAIL_PLAN_RULES;
use crate::gen::voronoi_geom::find_nearest_cell;
use fmg_js::num::number_to_string;
use fmg_js::{JsMap, JsSet};
use rustc_hash::{FxHashMap, FxHashSet};
use std::marker::PhantomData;

const RULES: &crate::gen::rail::rules::RailPlanRules = &RAIL_PLAN_RULES;

/// planThroughRunning's state: `stationCellsAll.now` (replaced by planTidy: assign a new set).
#[derive(Default)]
pub struct PlanThroughRunning<'a> {
    /// `stationCellsAll.now`: cells of every station of the plan's lines (only looked up).
    pub station_cells_all: FxHashSet<u32>,
    _p: PhantomData<&'a ()>,
}

/// The state one `throughRunningOk` call keeps while it runs (its `side`/`turnsAt` caches).
struct ThroughCheck<'l> {
    links: &'l RailLinks,
    path_side: FxHashMap<u64, i32>,
    id_span: u64,
    side_kept: FxHashMap<u64, i32>,
    turns_kept: FxHashMap<u32, bool>,
    far_limit: f64,
}

/// Whether `x` is a major place: a capital, or a large provincial seat or port.
fn is_major(p: &Plan<'_>, st: &Settlement) -> bool {
    st.administrative_tier == AdministrativeTier::Capital
        || (st.population >= RULES.major_population
            && (st.administrative_tier == AdministrativeTier::Provincial || p.args.water_port_ids.contains(&st.id)))
}

impl ThroughCheck<'_> {
    /// `side(s, o)`.
    fn side(&mut self, p: &Plan<'_>, s: u32, o: u32) -> i32 {
        let key = s as u64 * self.id_span + o as u64;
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

    /// `turnsAt(id)`.
    fn turns_at(&mut self, p: &Plan<'_>, id: u32) -> bool {
        if let Some(&v) = self.turns_kept.get(&id) {
            return v;
        }
        let v = self.turns_at_of(p, id);
        self.turns_kept.insert(id, v);
        v
    }

    fn turns_at_of(&mut self, p: &Plan<'_>, id: u32) -> bool {
        let st = p.world.settlement_by_id[&id];
        if is_major(p, st) {
            return true;
        }
        let links = self.links;
        let mut sides: Vec<i32> = Vec::new();
        if let Some(list) = links.get(&id) {
            for &(o, _) in list {
                sides.push(self.side(p, id, o));
            }
        }
        sides.len() >= 2 && sides.iter().all(|&x| x != 0 && x == sides[0])
    }

    /// `runFrom(from, turns)`: metres to each station reached without reversing (JS Map order).
    fn run_from(&mut self, p: &Plan<'_>, from: u32, turns: bool) -> JsMap<u32, f64> {
        let links = self.links;
        let mut best: JsMap<u32, f64> = JsMap::default();
        let mut seen: FxHashMap<u64, f64> = FxHashMap::default();
        let mut heap = MinHeap::new();
        let mut run_meters: Vec<f64> = Vec::new();
        let mut run_at: Vec<u32> = Vec::new();
        let mut run_prev: Vec<u32> = Vec::new();
        if let Some(list) = links.get(&from) {
            for &(o, m) in list {
                run_meters.push(m);
                run_at.push(o);
                run_prev.push(from);
                heap.push((run_meters.len() - 1) as u32, m);
            }
        }
        loop {
            let top = heap.pop_id();
            if top < 0 {
                break;
            }
            let top = top as usize;
            let m = run_meters[top];
            let at = run_at[top];
            let prev = run_prev[top];
            let key = at as u64 * self.id_span + prev as u64;
            if seen.get(&key).copied().unwrap_or(f64::INFINITY) <= m {
                continue;
            }
            seen.insert(key, m);
            if m < best.get(&at).copied().unwrap_or(f64::INFINITY) {
                best.insert(at, m);
            }
            if m > self.far_limit {
                continue;
            }
            let in_side = self.side(p, at, prev);
            let free = turns && self.turns_at(p, at);
            let Some(list) = links.get(&at) else { continue };
            for &(o, w) in list {
                if o == prev {
                    continue;
                }
                let out_side = self.side(p, at, o);
                if !free && in_side != 0 && out_side != 0 && in_side == out_side {
                    continue;
                }
                let nm = m + w;
                run_meters.push(nm);
                run_at.push(o);
                run_prev.push(at);
                heap.push((run_meters.len() - 1) as u32, nm);
            }
        }
        best
    }
}

impl<'a> Plan<'a> {
    /// `planThroughRunning(...)`: the part's state.
    pub fn plan_through_running(&mut self) {
        self.through_running = PlanThroughRunning::default();
    }

    /// `throughRunningOk(path, collect?, links = railLinks(splitAtStations(path)))`. With `collect`,
    /// every station is read and each breach is added to it (`a~b`, `a>b`) instead of ending the check.
    pub fn through_running_ok(&mut self, path: &[u32], mut collect: Option<&mut JsSet<String>>, links: Option<&RailLinks>) -> bool {
        let segs = self.world.split_at_stations(path);
        let owned_links;
        let links: &RailLinks = match links {
            Some(l) => l,
            None => {
                owned_links = self.rail_links(&segs);
                &owned_links
            }
        };
        let id_span = self.world.id_span as u64;
        // Sides of stretches on the new path itself, read from the path.
        let mut path_side: FxHashMap<u64, i32> = FxHashMap::default();
        for seg in &segs {
            let a = self.world.settlement_by_cell[&seg[0]];
            let b = self.world.settlement_by_cell[&seg[seg.len() - 1]];
            path_side.insert(a.id as u64 * id_span + b.id as u64, self.world.rail_graph.side_of(a.cell_id, seg[1]));
            path_side.insert(b.id as u64 * id_span + a.id as u64, self.world.rail_graph.side_of(b.cell_id, seg[seg.len() - 2]));
        }
        let mut ck = ThroughCheck {
            links,
            path_side,
            id_span,
            side_kept: FxHashMap::default(),
            turns_kept: FxHashMap::default(),
            far_limit: RULES.far_km * 1000.0 * RULES.far_detour,
        };
        let touched: Vec<u32> = if collect.is_some() {
            let mut v: Vec<u32> = self.world.stations.iter().copied().collect();
            fmg_js::sort::v8_sort_copy(&mut v, |x, y| x as f64 - y as f64);
            v
        } else {
            self.stops_on(path).iter().map(|s| s.id).collect()
        };
        let froms: &[u32] = if self.crowding.rings_are_no_journey && collect.is_none() { &[] } else { &touched };
        for &from in froms {
            let me: &'a Settlement = self.world.settlement_by_id[&from];
            // Pairs a train links without reversing, measured along the shortest run journeys take.
            let linked = ck.run_from(self, from, false);
            let shortest = ck.run_from(self, from, true);
            let mut best: JsMap<u32, f64> = JsMap::default();
            for (&o, &lm) in linked.iter() {
                best.insert(o, fmg_js::min(lm, shortest.get(&o).copied().unwrap_or(f64::INFINITY)));
            }
            // Reachability without reversing, unbounded.
            let mut reach: JsSet<u32> = JsSet::default();
            let mut seen_r: FxHashSet<u64> = FxHashSet::default();
            let mut queue: Vec<(u32, u32)> = links.get(&from).map(|l| l.iter().map(|&(o, _)| (o, from)).collect()).unwrap_or_default();
            while let Some((at, prev)) = queue.pop() {
                let key = at as u64 * id_span + prev as u64;
                if !seen_r.insert(key) {
                    continue;
                }
                reach.insert(at);
                let in_side = ck.side(self, at, prev);
                if let Some(list) = links.get(&at) {
                    for &(o, _) in list {
                        if o == prev {
                            continue;
                        }
                        let out_side = ck.side(self, at, o);
                        if in_side != 0 && out_side != 0 && in_side == out_side {
                            continue;
                        }
                        queue.push((o, at));
                    }
                }
            }
            for &o in reach.iter() {
                if o == from || best.contains_key(&o) {
                    continue;
                }
                let so = self.world.settlement_by_id[&o];
                let d = self.world.dist(me, so);
                let m = shortest.get(&o).copied();
                if let Some(m) = m {
                    if !((d < RULES.neighbour_km * 1000.0 && m > RULES.neighbour_detour * d) || m > RULES.far_detour * d) {
                        continue;
                    }
                }
                if d < RULES.far_km * 1000.0 {
                    if let Some(c) = collect.as_deref_mut() {
                        c.insert(format!("{}~{}", from.min(o), from.max(o)));
                        continue;
                    }
                    self.corridor.neighbours_why = format!(
                        "{}~{} over {} km by rail without reversing, {} km straight",
                        me.name,
                        so.name,
                        number_to_string(fmg_js::round(RULES.far_km * RULES.far_detour)),
                        number_to_string(fmg_js::round(d / 1000.0))
                    );
                    return false;
                }
            }
            for (&o, &m) in best.iter() {
                // A run round a ring back to the station itself is no journey.
                if o == from && self.crowding.rings_are_no_journey {
                    continue;
                }
                let so = self.world.settlement_by_id[&o];
                let d = self.world.dist(me, so);
                let fresh = self.corridor.running_on && (!self.world.stations.contains(&me.id) || !self.world.stations.contains(&o));
                if (!fresh && d < RULES.neighbour_km * 1000.0 && m > RULES.neighbour_detour * d)
                    || (d < RULES.far_km * 1000.0 && m > RULES.far_detour * d)
                {
                    if let Some(c) = collect.as_deref_mut() {
                        c.insert(format!("{}~{}", from.min(o), from.max(o)));
                        continue;
                    }
                    self.corridor.neighbours_why = format!(
                        "{}~{} {} km by rail without reversing, {} km straight",
                        me.name,
                        so.name,
                        number_to_string(fmg_js::round(m / 1000.0)),
                        number_to_string(fmg_js::round(d / 1000.0))
                    );
                    self.corridor.far_apart = Some((me.id, o));
                    return false;
                }
            }
        }
        // Lines that stop short: every station with one track, near the path.
        let cone_cos = det_cos((RULES.stop_short_cone_deg * std::f64::consts::PI) / 180.0);
        for (&id, list) in links.iter() {
            if list.len() != 1 {
                continue;
            }
            let me: &'a Settlement = self.world.settlement_by_id[&id];
            if !touched.iter().any(|&t| self.world.dist(self.world.settlement_by_id[&t], me) < RULES.far_km * 1000.0 * 2.0) {
                continue;
            }
            // Only an end this path makes.
            if !path.contains(&me.cell_id) {
                continue;
            }
            let nb = list[0].0;
            let pc: Option<&Vec<u32>> = if ck.path_side.contains_key(&(id as u64 * id_span + nb as u64)) {
                segs.iter().find(|seg| seg[0] == me.cell_id || seg[seg.len() - 1] == me.cell_id)
            } else {
                None
            };
            let first = match pc {
                Some(pc) => {
                    if pc[0] == me.cell_id {
                        pc[1]
                    } else {
                        pc[pc.len() - 2]
                    }
                }
                None => {
                    let chain = self.world.chain_of(id, nb).expect("chain of a linked pair");
                    if id < nb {
                        chain[1]
                    } else {
                        chain[chain.len() - 2]
                    }
                }
            };
            let ahead = self.dir_of(first, me.cell_id);
            let by = rail_meters_over(links, id).meters;
            for (&o, &m) in by.iter() {
                if o == id {
                    continue;
                }
                let so: &'a Settlement = self.world.settlement_by_id[&o];
                let d = self.world.dist(me, so);
                if d >= RULES.far_km * 1000.0 || m <= RULES.far_detour * d {
                    continue;
                }
                // A station this path makes (it had no track): the line runs on to it once laid.
                if !self.world.rail_graph.node_neighbors.contains_key(&so.cell_id) && path.contains(&so.cell_id) {
                    continue;
                }
                if dot(ahead, self.dir_of(me.cell_id, so.cell_id)) >= cone_cos {
                    // In the second pass a station no line within the rules can reach from this end is no stop.
                    if self.crowding.rings_are_no_journey && collect.is_none() {
                        let key = (id, o);
                        let reach = match self.crowding.reachable_ahead.get(&key) {
                            Some(&r) => r,
                            None => {
                                let r = self.route_line(&[me, so], None, &RouteLineOpts::default()).path.is_some();
                                self.crowding.reachable_ahead.insert(key, r);
                                ck.side_kept.clear();
                                ck.turns_kept.clear();
                                r
                            }
                        };
                        if !reach {
                            let ua = self.report.report.unreachable_ahead.get_or_insert_with(Vec::new);
                            ua.push(format!("{id}>{o}"));
                            ua.push(format!("{o}>{id}"));
                            continue;
                        }
                    }
                    if let Some(c) = collect.as_deref_mut() {
                        c.insert(format!("{id}>{o}"));
                        continue;
                    }
                    self.corridor.neighbours_why = format!("{} ends heading at {}", me.name, so.name);
                    self.corridor.stops_short = Some(StopsShort { at: id, to: so });
                    return false;
                }
            }
        }
        true
    }

    /// `runsThrough(path)`: '' when the line's own train runs through each station between its ends.
    pub fn runs_through(&self, path: &[u32]) -> String {
        let segs = self.world.split_at_stations(path);
        let g = &self.world.rail_graph;
        for i in 0..segs.len().saturating_sub(1) {
            let si = &segs[i];
            let at = si[si.len() - 1];
            let in_first = si[si.len() - 2];
            let out_first = segs[i + 1][1];
            let back = self.dir_of(at, in_first);
            let on = self.dir_of(at, out_first);
            let s_in = g.side_of(at, in_first);
            let s_out = g.side_of(at, out_first);
            if (s_in != 0 && s_out != 0 && s_in == s_out) || dot(back, on) > 0.0 {
                return format!("turns back on itself at {}", self.world.settlement_by_cell[&at].name);
            }
        }
        String::new()
    }

    /// `rulesHold(path, crowdingIn = true, sideBySideIn = true)`: '' when every rule holds, else why not.
    pub fn rules_hold(&mut self, path: &[u32], crowding_in: bool, side_by_side_in: bool) -> String {
        let crowding = crowding_in && !self.crowding.rings_are_no_journey;
        let side_by_side = side_by_side_in && !self.crowding.rings_are_no_journey;
        self.corridor.stops_short = None;
        self.corridor.far_apart = None;
        let back = self.runs_through(path);
        if !back.is_empty() {
            return back;
        }
        if self.ring_closed_by(path) < RULES.min_ring_km * 1000.0 {
            return "closes a short ring".to_string();
        }
        // The three checks below read the same links (none of them lays track or changes them),
        // made once when first asked for (`links ??= railLinks(splitAtStations(path))`).
        let mut links: Option<RailLinks> = None;
        if side_by_side {
            let l = self.links_of(&mut links, path);
            let ok = self.side_by_side_ok(path, Some(&l));
            links = Some(l);
            if !ok {
                return self.corridor.neighbours_why.clone();
            }
        }
        if crowding {
            let l = self.links_of(&mut links, path);
            let ok = self.density_ok(path, Some(&l));
            links = Some(l);
            if !ok {
                return self.corridor.neighbours_why.clone();
            }
        }
        let l = self.links_of(&mut links, path);
        if !self.through_running_ok(path, None, Some(&l)) {
            return self.corridor.neighbours_why.clone();
        }
        String::new()
    }

    /// rulesHold's `linksOf()`: the kept links taken out (made on first use); put them back after.
    fn links_of(&self, kept: &mut Option<RailLinks>, path: &[u32]) -> RailLinks {
        match kept.take() {
            Some(l) => l,
            None => {
                let segs = self.world.split_at_stations(path);
                self.rail_links(&segs)
            }
        }
    }

    /// `rasterLine(a, b, _maxSteps)`: the cells the straight line from cell a to cell b crosses, in
    /// order (None if they are not a chain of neighbours); kept in `memo.raster`.
    pub fn raster_line(&mut self, a: u32, b: u32, _max_steps: u32) -> Option<Vec<u32>> {
        let key = a as u64 * self.args.state.mesh.cell_count as u64 + b as u64;
        if let Some(line) = self.args.memo.raster.get(&key) {
            return line.clone();
        }
        let line = self.raster_line_of(a, b);
        self.args.memo.raster.insert(key, line.clone());
        line
    }

    fn raster_line_of(&self, a: u32, b: u32) -> Option<Vec<u32>> {
        let mesh = &self.args.state.mesh;
        let [lon_a, lat_a] = self.lon_lat_of(a);
        let [lon_b, lat_b] = self.lon_lat_of(b);
        let km = haversine_meters(lon_a, lat_a, lon_b, lat_b, self.world.r) / 1000.0;
        let n = fmg_js::max(8.0, ((km / self.calls.cell_km) * 24.0).ceil());
        let mut out: Vec<u32> = vec![a];
        let mut i = 1.0;
        while i <= n {
            let t = i / n;
            let last = out[out.len() - 1];
            let c = if i == n {
                b
            } else {
                find_nearest_cell(mesh, lon_a + (lon_b - lon_a) * t, lat_a + (lat_b - lat_a) * t, last as f64) as u32
            };
            i += 1.0;
            if c == last {
                continue;
            }
            if self.world.half_edge_of(last, c) < 0 {
                return None;
            }
            // Drop any grazing corner cell when the previous and next cells are already direct neighbors.
            if out.len() >= 2 && self.world.half_edge_of(out[out.len() - 2], c) >= 0 {
                out.pop();
            }
            out.push(c);
        }
        if out[out.len() - 1] == b {
            Some(out)
        } else {
            None
        }
    }
}
