//! Port of packages/generator/src/rail/plan-straighten.ts.
//!
//! A laid line straightened: detours skipped and the path pulled tight where the ground allows.
//! The graph `g` the closures take is the caller's (planBuilt makes one per line, holding every
//! line but its own), passed as `&mut PlanarRailGraphState`.

use crate::core::{AdministrativeTier, Settlement};
use crate::gen::rail::graph::PlanarRailGraphState;
use crate::gen::rail::dry_land::{edge_key, is_dry_land_cell};
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_calls::is_calling_place;
use crate::gen::rail::plan_legs::{dot, COS_OWN_CELL};
use crate::gen::rail::plan_memo::GROUND_PROFILE_OPTS;
use crate::gen::rail::rules::{COS_MAX_STATION, RAILWAY_ENGINEERING_RULES, RAIL_PLAN_RULES};
use crate::gen::rail::search_types::REFUSED;
use crate::gen::rail::step_ground::elevation_penalty_of;
use crate::gen::rail_economics::stage1_grade_penalty;
use crate::gen::rail_ground::{ground_profile_of_piece, GroundProfile};
use crate::gen::voronoi_geom::find_nearest_cell;
use fmg_js::JsObject;
use rustc_hash::{FxHashMap, FxHashSet};
use std::marker::PhantomData;

const RULES: &crate::gen::rail::rules::RailPlanRules = &RAIL_PLAN_RULES;

/// A line meets a station along its axis within this many degrees.
pub const SQUARE_DEG: f64 = 30.0;
/// A stretch is routed again square to its stations where that costs at most this share as much on the ground.
pub const SQUARE_COST_SHARE: f64 = 1.25;
/// Running on along another line's track to its end is priced at this share of new line.
pub const RUN_ON_SHARED_SHARE: f64 = 0.6;
/// What a step into a river's cell costs on top of the ground: a bridge, m.
pub const RIVER_CELL_COST_M: f64 = 5_000.0;

/// planStraighten's state: the square search's scratch (`sqG`, `sqPrev`, `sqStamp`, `sqGen.now`) and
/// the drawn river of each cell.
#[derive(Default)]
pub struct PlanStraighten<'a> {
    pub sq_g: Vec<f64>,
    pub sq_prev: Vec<i32>,
    pub sq_stamp: Vec<u32>,
    pub sq_gen: u32,
    /// The drawn river each cell holds (-1: none).
    pub river_of_cell: Vec<i32>,
    _p: PhantomData<&'a ()>,
}

/// `groundCostOf(p)`: cost on the ground of open line along a piece, m of level line (Infinity
/// where too steep to climb in the open).
pub fn ground_cost_of(p: &GroundProfile) -> f64 {
    let r = &RAILWAY_ENGINEERING_RULES;
    if p.sustained_grade > r.ruling_gradient {
        f64::INFINITY
    } else {
        p.length_meters * elevation_penalty_of(p.highest_meters) * stage1_grade_penalty(p.sustained_grade, r.steep_grade_onset)
            + p.climb_meters * r.climb_cost_meters_per_meter
    }
}

/// `callLimit(x)` of pullTight / squareWatch.
pub fn call_limit(water_port_ids: &fmg_js::JsSet<u32>, x: &Settlement) -> f64 {
    if x.administrative_tier == AdministrativeTier::Capital
        || (x.population >= RULES.major_population
            && (x.administrative_tier == AdministrativeTier::Provincial || water_port_ids.contains(&x.id)))
    {
        RULES.major_call_km
    } else {
        RULES.call_plan_km
    }
}

/// What `fits` of pullTight reads about the stretch being pulled.
struct PullStretch<'s, 'a> {
    seg: &'s [u32],
    n: usize,
    own: &'s FxHashSet<u32>,
    land: i32,
    watch: &'s [&'a Settlement],
    into_start: i32,
    /// `si + 1 < segs.length ? segs[si + 1][1] : -1`
    next_first: i32,
    /// `si + 1 < segs.length ? segs[si + 1][last] : -1`
    next_after: i32,
}

fn note_not_straight(report: &mut Option<JsObject<String>>, sa: u32, sb: u32, why: &str) {
    let key = format!("{}:{}", sa.min(sb), sa.max(sb));
    report.get_or_insert_with(JsObject::new).insert(&key, why.to_string());
}

impl<'a> Plan<'a> {
    /// `planStraighten(...)`: the square search's scratch and the rivers' cells.
    pub fn plan_straighten(&mut self) {
        let state = self.args.state;
        let mesh = &state.mesh;
        let total = mesh.cell_neighbor_ids.len();
        let mut river_of_cell = vec![-1i32; mesh.cell_count as usize];
        for rv in &state.rivers {
            let c = &rv.coordinates;
            let mut hint = 0usize;
            let mut k = 0;
            while k + 1 < c.len() {
                hint = find_nearest_cell(mesh, c[k] as f64, c[k + 1] as f64, hint as f64);
                river_of_cell[hint] = rv.id as i32;
                k += 2;
            }
        }
        self.straighten = PlanStraighten {
            sq_g: vec![0.0; total],
            sq_prev: vec![0; total],
            sq_stamp: vec![0; total],
            sq_gen: 0,
            river_of_cell,
            _p: PhantomData,
        };
    }

    /// `pieceOk(cellsP, own, land, g)`.
    pub fn piece_ok(&mut self, cells_p: &[u32], own: &FxHashSet<u32>, land: i32, g: &mut PlanarRailGraphState<'a>) -> bool {
        let mesh = &self.args.state.mesh;
        for k in 1..cells_p.len() {
            let u = cells_p[k - 1];
            let v = cells_p[k];
            let he = self.world.half_edge_of(u, v);
            if he < 0 {
                return false;
            }
            let he = he as u32;
            if self.world.land_comp[v as usize] != land || self.world.he_metrics.ensure(he) != 1 {
                return false;
            }
            if self.world.he_metrics.steep[he as usize] == 1 {
                return false;
            }
            if g.would_cross_existing(he, u, v) {
                return false;
            }
            if k < cells_p.len() - 1 {
                if self.world.settlement_cells.contains(&v) {
                    return false;
                }
                if g.nodes.contains(&v) {
                    return false;
                }
                if own.contains(&v) {
                    return false;
                }
                // No track within two cells of other track away from stations, and none next to a
                // settlement that is not a station.
                if g.rail_ring_dist[v as usize] <= 2 && g.station_ring[v as usize] != 1 {
                    return false;
                }
                let s = mesh.cell_neighbor_offsets[v as usize] as usize;
                let e = mesh.cell_neighbor_offsets[v as usize + 1] as usize;
                for he2 in s..e {
                    let nb = mesh.cell_neighbor_ids[he2];
                    if self.world.settlement_cells.contains(&nb) && !self.through_running.station_cells_all.contains(&nb) {
                        return false;
                    }
                }
            }
        }
        true
    }

    /// `pieceWhy(...)`: which track rule a straight piece breaks first, for reports.
    pub fn piece_why(&mut self, cells_p: &[u32], own: &FxHashSet<u32>, land: i32, g: &mut PlanarRailGraphState<'a>) -> String {
        for k in 1..cells_p.len() {
            let u = cells_p[k - 1];
            let v = cells_p[k];
            let he = self.world.half_edge_of(u, v);
            let name = match self.world.settlement_by_cell.get(&v) {
                Some(s) => s.name.clone(),
                None => format!("cell {v}"),
            };
            if he < 0 {
                return "a gap".to_string();
            }
            let he = he as u32;
            if self.world.land_comp[v as usize] != land || self.world.he_metrics.ensure(he) != 1 {
                return format!("off dry land at {name}");
            }
            if self.world.he_metrics.steep[he as usize] == 1 {
                return format!("too steep at {name}");
            }
            if g.would_cross_existing(he, u, v) {
                return format!("crosses track at {name}");
            }
            if k < cells_p.len() - 1 {
                if self.world.settlement_cells.contains(&v) {
                    return format!("through {name}");
                }
                if g.nodes.contains(&v) {
                    return format!("onto other track at {name}");
                }
                if own.contains(&v) {
                    return "over itself".to_string();
                }
                if g.rail_ring_dist[v as usize] <= 2 && g.station_ring[v as usize] != 1 {
                    return format!("beside other track at {name}");
                }
            }
        }
        "next to a town".to_string()
    }

    /// `leavesStation(st, nb, prev, g)`: whether a step from station cell `st` to `nb` may leave it.
    pub fn leaves_station(&self, st: u32, nb: u32, prev: i32, g: &PlanarRailGraphState<'a>) -> bool {
        let tracks = g.node_neighbors.get(&st);
        if let Some(tracks) = tracks {
            if tracks.contains(&nb) {
                return false;
            }
            let d = self.dir_of(st, nb);
            for &t in tracks.iter() {
                if dot(d, self.dir_of(st, t)) > *COS_OWN_CELL {
                    return false;
                }
            }
        }
        if prev >= 0 {
            return dot(self.dir_of(prev as u32, st), self.dir_of(st, nb)) >= *COS_MAX_STATION;
        }
        if let Some(tracks) = tracks {
            if !tracks.is_empty() {
                return self.admit_in(g, st, nb) != REFUSED;
            }
        }
        true
    }

    /// `skipDetours(path, g)`: a line that doubles back at a station to call at a place on no other
    /// line runs straight past instead, where a straight piece keeps every rule.
    pub fn skip_detours(&mut self, path: &[u32], g: &mut PlanarRailGraphState<'a>) -> Vec<u32> {
        let mut cur: Vec<u32> = path.to_vec();
        let land = self.world.land_comp[cur[0] as usize];
        for _guard in 0..16 {
            let segs = self.world.split_at_stations(&cur);
            let mut changed = false;
            let mut i = 0;
            while i + 1 < segs.len() && !changed {
                let ii = i;
                i += 1;
                let sa = &segs[ii];
                let a = sa[0];
                let b = sa[sa.len() - 1];
                let sc = &segs[ii + 1];
                let c = sc[sc.len() - 1];
                if dot(self.dir_of(a, b), self.dir_of(b, c)) >= 0.0 {
                    continue;
                }
                if g.nodes.contains(&b) {
                    let mut mine: FxHashSet<u32> = cur.iter().copied().collect();
                    mine.remove(&b);
                    let mut seen: FxHashSet<u32> = FxHashSet::default();
                    seen.insert(b);
                    let mut stack = vec![b];
                    let mut reaches = false;
                    while !stack.is_empty() && !reaches {
                        let u = stack.pop().unwrap();
                        if let Some(nbs) = g.node_neighbors.get(&u) {
                            for &w in nbs.iter() {
                                if mine.contains(&w) {
                                    reaches = true;
                                }
                                if seen.insert(w) {
                                    stack.push(w);
                                }
                            }
                        }
                    }
                    if !reaches {
                        continue;
                    }
                }
                let Some(r) = self.raster_line(a, c, 0) else { continue };
                let mut before: Vec<u32> = Vec::new();
                for (k, sg) in segs[..ii].iter().enumerate() {
                    before.extend_from_slice(if k == 0 { &sg[..] } else { &sg[1..] });
                }
                let mut after: Vec<u32> = Vec::new();
                for sg in &segs[ii + 2..] {
                    after.extend_from_slice(&sg[1..]);
                }
                let mut own: FxHashSet<u32> = before.iter().chain(after.iter()).copied().collect();
                own.remove(&a);
                own.remove(&c);
                if !self.piece_ok(&r, &own, land, g) {
                    continue;
                }
                let into_a = if before.len() >= 2 { before[before.len() - 2] as i32 } else { -1 };
                let out_c = if !after.is_empty() { after[0] as i32 } else { -1 };
                if !self.leaves_station(a, r[1], into_a, g) {
                    continue;
                }
                if !self.leaves_station(c, r[r.len() - 2], out_c, g) {
                    continue;
                }
                let mut next: Vec<u32> = if before.is_empty() { vec![a] } else { before.clone() };
                next.extend_from_slice(&r[1..]);
                next.extend_from_slice(&after);
                if !all_distinct(&next) {
                    continue;
                }
                cur = next;
                changed = true;
            }
            if !changed {
                break;
            }
        }
        cur
    }

    /// `straightGroundCost(a, b)`: the ground price of the straight line between two cells (kept in `memo.straightCost`).
    pub fn straight_ground_cost(&mut self, a: u32, b: u32) -> f64 {
        let key = a as u64 * self.args.state.mesh.cell_count as u64 + b as u64;
        if let Some(&cost) = self.args.memo.straight_cost.get(&key) {
            return cost;
        }
        let [la, aa] = self.lon_lat_of(a);
        let [lb, ab] = self.lon_lat_of(b);
        let cost = ground_cost_of(&ground_profile_of_piece(self.args.ground, self.args.state, la, aa, lb, ab, &GROUND_PROFILE_OPTS));
        self.args.memo.straight_cost.insert(key, cost);
        cost
    }

    /// `wayGroundCost(seg, i, j)`: the same price for the way through `seg` from index i to j.
    pub fn way_ground_cost(&mut self, seg: &[u32], i: usize, j: usize) -> f64 {
        let state = self.args.state;
        let mut sum = 0.0;
        for k in i..j {
            let u = seg[k];
            let v = seg[k + 1];
            if !is_dry_land_cell(state, u) || !is_dry_land_cell(state, v) {
                // A bridge: its span priced as the planner prices bridges.
                sum += self.cell_meters(u, v) * RAILWAY_ENGINEERING_RULES.bridge_cost_factor;
                continue;
            }
            let he = self.world.half_edge_of(u, v);
            sum += if he >= 0 {
                ground_cost_of(&self.world.he_metrics.half_edge_profile(he as u32, u, v))
            } else {
                self.straight_ground_cost(u, v)
            };
        }
        sum
    }

    /// Calling places near `seg` it does not pass already (pullTight's and squareWatch's `watch`).
    pub(crate) fn watch_of(&self, seg: &[u32], land: i32, reach_km: f64) -> Vec<&'a Settlement> {
        let wp = self.args.water_port_ids;
        let Some(list) = self.calls.settlements_on_land.get(&land) else { return Vec::new() };
        let first = self.world.settlement_by_cell[&seg[0]];
        list.iter()
            .copied()
            .filter(|&x| {
                is_calling_place(x)
                    && !self.through_running.station_cells_all.contains(&x.cell_id)
                    && self.world.dist(x, first) / 1000.0 < reach_km
                    && self.km_to_path(x.lon, x.lat, seg) >= call_limit(wp, x)
            })
            .collect()
    }

    /// pullTight's `fits(r, i, j, pulledSoFar)`.
    fn pull_fits(&mut self, ps: &PullStretch<'_, 'a>, r: &[u32], i: usize, j: usize, pulled_so_far: &[u32], g: &mut PlanarRailGraphState<'a>) -> bool {
        let seg = ps.seg;
        let n = ps.n;
        for k in i..j {
            if g.edges.contains(&edge_key(seg[k], seg[k + 1])) {
                return false;
            }
        }
        if !(self.straight_ground_cost(seg[i], seg[j]) <= self.way_ground_cost(seg, i, j)) {
            return false;
        }
        let mut own2: FxHashSet<u32> = ps.own.clone();
        own2.extend(pulled_so_far.iter().copied());
        if !self.piece_ok(r, &own2, ps.land, g) {
            return false;
        }
        let wp = self.args.water_port_ids;
        if ps.watch.iter().any(|x| self.km_to_path(x.lon, x.lat, r) < call_limit(wp, x)) {
            return false;
        }
        if i == 0 && !self.leaves_station(seg[0], r[1], ps.into_start, g) {
            return false;
        }
        if j == n && !self.leaves_station(seg[n], r[r.len() - 2], ps.next_first, g) {
            return false;
        }
        if j == n
            && ps.next_after >= 0
            && dot(self.dir_of(r[r.len() - 2], seg[n]), self.dir_of(seg[n], ps.next_after as u32)) < *COS_MAX_STATION
        {
            return false;
        }
        true
    }

    /// `pullTight(path, g)`: each stretch pulled tight into straight runs of cells where the straight
    /// line is open ground and no dearer.
    pub fn pull_tight(&mut self, path: &[u32], g: &mut PlanarRailGraphState<'a>) -> Vec<u32> {
        let land = self.world.land_comp[path[0] as usize];
        let mut out: Vec<u32> = vec![path[0]];
        let segs = self.world.split_at_stations(path);
        for si in 0..segs.len() {
            let seg = &segs[si];
            let n = seg.len() - 1;
            if n < 2 {
                out.extend_from_slice(&seg[1..]);
                continue;
            }
            let mut own: FxHashSet<u32> = out.iter().chain(path.iter()).copied().collect();
            for c in seg {
                own.remove(c);
            }
            let into_start = if out.len() >= 2 { out[out.len() - 2] as i32 } else { -1 };
            let next_after = if si + 1 < segs.len() { segs[si + 1][segs[si + 1].len() - 1] as i32 } else { -1 };
            let next_first = if si + 1 < segs.len() { segs[si + 1][1] as i32 } else { -1 };
            let reach_km = self.cell_meters(seg[0], seg[n]) / 1000.0 + RULES.major_call_km + self.calls.cell_km;
            let watch = self.watch_of(seg, land, reach_km);
            let ps = PullStretch { seg, n, own: &own, land, watch: &watch, into_start, next_first, next_after };
            let mut pulled: Vec<u32> = vec![seg[0]];
            let mut i = 0usize;
            while i < n {
                let mut found: Option<Vec<u32>> = None;
                let mut j = n;
                while j > i + 1 {
                    if let Some(r) = self.raster_line(seg[i], seg[j], 0) {
                        let so_far = &pulled[..pulled.len() - 1];
                        let so_far = so_far.to_vec();
                        if self.pull_fits(&ps, &r, i, j, &so_far, g) {
                            found = Some(r);
                            break;
                        }
                    }
                    j -= 1;
                }
                if i == 0 && j == n && found.is_some() && self.report.report.not_straight.is_some() {
                    let sa = self.world.settlement_by_cell[&seg[0]].id;
                    let sb = self.world.settlement_by_cell[&seg[n]].id;
                    let key = format!("{}:{}", sa.min(sb), sa.max(sb));
                    self.report.report.not_straight.as_mut().unwrap().remove(&key);
                }
                if i == 0 && j != n {
                    // Not straight end to end: the rule that held the straight line back, for the report.
                    let r = self.raster_line(seg[0], seg[n], 0);
                    let own0: FxHashSet<u32> = own.clone();
                    let why: String = match r {
                        None => "no straight run of cells".to_string(),
                        Some(r) => {
                            if (0..n).any(|k| g.edges.contains(&edge_key(seg[k], seg[k + 1]))) {
                                "runs on another line's track".to_string()
                            } else if !(self.straight_ground_cost(seg[0], seg[n]) <= self.way_ground_cost(seg, 0, n)) {
                                "dearer on the ground".to_string()
                            } else if !self.piece_ok(&r, &own0, land, g) {
                                self.piece_why(&r, &own0, land, g)
                            } else if {
                                let wp = self.args.water_port_ids;
                                watch.iter().any(|x| self.km_to_path(x.lon, x.lat, &r) < call_limit(wp, x))
                            } {
                                "would pass a town without calling".to_string()
                            } else if !self.leaves_station(seg[0], r[1], into_start, g)
                                || !self.leaves_station(seg[n], r[r.len() - 2], next_first, g)
                            {
                                "leaves a station off its axis".to_string()
                            } else {
                                "turns too far into the next stretch".to_string()
                            }
                        }
                    };
                    let sa = self.world.settlement_by_cell[&seg[0]].id;
                    let sb = self.world.settlement_by_cell[&seg[n]].id;
                    note_not_straight(&mut self.report.report.not_straight, sa, sb, &why);
                }
                match found {
                    None => {
                        pulled.push(seg[i + 1]);
                        i += 1;
                    }
                    Some(f) => {
                        pulled.extend_from_slice(&f[1..]);
                        i = j;
                    }
                }
            }
            if all_distinct(&pulled) {
                out.extend_from_slice(&pulled[1..]);
            } else {
                out.extend_from_slice(&seg[1..]);
            }
        }
        if all_distinct(&out) {
            out
        } else {
            path.to_vec()
        }
    }

    /// `riverCost(p, i, j)`: river cells of `p` between its ends, as their cost.
    pub fn river_cost(&self, p: &[u32], i: usize, j: usize) -> f64 {
        let mut m = 0.0;
        let lo = std::cmp::max(1, i + 1);
        let hi = std::cmp::min(p.len().saturating_sub(1), j);
        let mut k = lo;
        while k < hi {
            if self.straighten.river_of_cell[p[k] as usize] >= 0 {
                m += RIVER_CELL_COST_M;
            }
            k += 1;
        }
        m
    }

    /// `hugsRiver(seg)`: two or more of its inner cells are the same river's.
    pub fn hugs_river(&self, seg: &[u32]) -> bool {
        let mut seen: FxHashMap<i32, u32> = FxHashMap::default();
        let mut k = 1;
        while k + 1 < seg.len() {
            let r = self.straighten.river_of_cell[seg[k] as usize];
            k += 1;
            if r < 0 {
                continue;
            }
            let n = seen.get(&r).copied().unwrap_or(0) + 1;
            if n >= 2 {
                return true;
            }
            seen.insert(r, n);
        }
        false
    }
}

/// `new Set(xs).size === xs.length`.
pub(crate) fn all_distinct(xs: &[u32]) -> bool {
    let mut s: FxHashSet<u32> = FxHashSet::default();
    xs.iter().all(|&x| s.insert(x))
}
