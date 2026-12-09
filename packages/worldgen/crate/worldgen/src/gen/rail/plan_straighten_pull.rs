//! Rail line pulling & ground/river cost helpers split from `plan_straighten.rs`.

use crate::core::Settlement;
use crate::gen::rail::dry_land::{edge_key, is_dry_land_cell};
use crate::gen::rail::graph::PlanarRailGraphState;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_calls::is_calling_place;
use crate::gen::rail::plan_legs::dot;
use crate::gen::rail::plan_memo::GROUND_PROFILE_OPTS;
use crate::gen::rail::plan_straighten::{call_limit, ground_cost_of, RIVER_CELL_COST_M};
use crate::gen::rail::rules::{COS_MAX_STATION, RAILWAY_ENGINEERING_RULES, RAIL_PLAN_RULES};
use crate::gen::rail_ground::ground_profile_of_piece;
use fmg_js::JsObject;
use rustc_hash::{FxHashMap, FxHashSet};

const RULES: &crate::gen::rail::rules::RailPlanRules = &RAIL_PLAN_RULES;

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
