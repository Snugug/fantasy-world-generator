//! Port of packages/generator/src/rail/plan-route-line.ts.
//!
//! A whole line routed through its calls, leg by leg, and laid.

use crate::core::Settlement;
use crate::gen::det_geo::haversine_meters;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_calls::is_calling_place;
use crate::gen::rail::plan_legs::LegQuery;
use crate::gen::rail::plan_memo::{LegMemoEntry, Mask, LEG_MEMO_PER_KEY};
use crate::gen::rail::report::RailLineKind;
use crate::gen::rail::rules::{RAIL_PLAN_RULES, STATION_START_COS_TIERS};
use fmg_js::{JsMap, JsSet};

/// An entry of `linePaths`. `uid` stands for the object's identity (sets of lines hold uids).
#[derive(Clone, Debug)]
pub struct LinePath {
    pub uid: u32,
    pub path: Vec<u32>,
    pub kind: RailLineKind,
    pub trunk: bool,
    pub land: i32,
    pub seat: Option<u32>,
    pub origin_ends: Option<String>,
}

/// An entry of `crossingTangent`'s lists.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CrossingTangent {
    pub far: u32,
    pub dir: [f64; 2],
}

/// `opts` of `routeLine`.
#[derive(Default, Clone, Copy)]
pub struct RouteLineOpts<'o> {
    pub end_goals: Option<&'o JsMap<u32, f64>>,
    pub fixed: Option<&'o JsSet<u32>>,
    pub clear: Option<&'o [u32]>,
}

/// `{ path, why }` of `routeLine` (`path: null` when the line could not be laid).
#[derive(Clone, Debug, Default)]
pub struct RouteLineResult {
    pub path: Option<Vec<u32>>,
    pub why: String,
}

/// `planRouteLine`'s part.
#[derive(Default)]
pub struct PlanRouteLine {
    /// Stations a line crosses across their axis: the way its track to each neighbouring station (by cell) leaves.
    pub crossing_tangent: JsMap<u32, Vec<CrossingTangent>>,
    pub line_paths: Vec<LinePath>,
    pub(crate) next_uid: u32,
    pub(crate) forbid_scratch: Vec<u8>,
}

/// `ellipseLatClear(reach)`: degrees of latitude beyond which a cell is farther than `reach` metres from a place.
#[inline]
pub fn ellipse_lat_clear(reach: f64, r: f64) -> f64 {
    (reach / r) * (180.0 / std::f64::consts::PI) * 1.001 + 1e-9
}

impl<'a> Plan<'a> {
    /// `planRouteLine(args, reportPart, worldPart, economyPart, callsPart, legsPart, legSearchPart)`.
    pub fn plan_route_line(&mut self) {
        // New track may carry on from a station's track at up to the open-country limit, at a cost.
        self.world.rail_graph.start_cos = STATION_START_COS_TIERS[1];
        self.route_line = PlanRouteLine::default();
    }

    /// `linePaths.push({ path, kind, trunk, land, seat?, originEnds? })`; the new line's uid.
    pub fn push_line_path(&mut self, path: Vec<u32>, kind: RailLineKind, trunk: bool, land: i32, seat: Option<u32>, origin_ends: Option<String>) -> u32 {
        let uid = self.route_line.next_uid;
        self.route_line.next_uid += 1;
        self.route_line.line_paths.push(LinePath { uid, path, kind, trunk, land, seat, origin_ends });
        uid
    }

    /// `searchLeg(q)`: cheapest leg within the rules; a search an earlier plan made over the same track and ground is read back.
    pub fn search_leg(&mut self, q: &LegQuery<'_>) -> Option<Vec<u32>> {
        let norm_bits = |x: f64| if x == 0.0 { 0.0_f64.to_bits() } else { x.to_bits() };
        let goals_key = if q.goals.len() == 1 {
            let (&c, &e) = q.goals.iter().next().unwrap();
            super::plan_memo::GoalsKey::One(c, norm_bits(e))
        } else {
            super::plan_memo::GoalsKey::Many(q.goals.iter().map(|(&c, &e)| (c, norm_bits(e))).collect())
        };
        let key = super::plan_memo::LegMemoKey {
            from: q.from,
            after: q.after,
            land: q.land,
            max_states_bits: norm_bits(q.max_states.unwrap_or(0.0)),
            start_cos_bits: norm_bits(self.world.rail_graph.start_cos),
            junctions_allowed: self.legs.junctions_allowed,
            in_dir_bits: q.in_dir.map(|d| [norm_bits(d[0]), norm_bits(d[1])]),
            goals: goals_key,
        };
        {
            let Plan { args, legs, world, .. } = self;
            let memo = &mut args.memo;
            let round = memo.round;
            if let Some(list) = memo.legs.get_mut(&key) {
                for i in (0..list.len()).rev() {
                    let e = &mut list[i];
                    legs.sign_leg(&world.rail_graph, q, &e.cells, &e.buckets);
                    if legs.leg_sig_a != e.sig_a || legs.leg_sig_b != e.sig_b {
                        continue;
                    }
                    e.round = round;
                    if e.out.is_none() {
                        legs.leg_stats = e.stats.clone();
                    }
                    return e.out.clone();
                }
            }
        }
        self.legs.leg_touched = Vec::new();
        self.world.rail_graph.record_buckets(Some(Vec::new()));
        let out = self.search_leg_anew(q);
        let buckets = self.world.rail_graph.buckets_read.take().unwrap_or_default();
        self.world.rail_graph.record_buckets(None);
        let cells = std::mem::take(&mut self.legs.leg_touched);
        let mut entry = LegMemoEntry {
            cells,
            buckets,
            sig_a: 0,
            sig_b: 0,
            out: out.clone(),
            stats: if out.is_none() { self.legs.leg_stats.clone() } else { String::new() },
            round: self.args.memo.round,
        };
        self.legs.sign_leg(&self.world.rail_graph, q, &entry.cells, &entry.buckets);
        entry.sig_a = self.legs.leg_sig_a;
        entry.sig_b = self.legs.leg_sig_b;
        let list = self.args.memo.legs.entry(key).or_default();
        list.push(entry);
        if list.len() > LEG_MEMO_PER_KEY {
            list.remove(0);
        }
        out
    }

    /// `stopsOn(path)`: settlements a path passes through (its stations), in order.
    pub fn stops_on(&self, path: &[u32]) -> Vec<&'a Settlement> {
        path.iter().filter_map(|c| self.world.settlement_by_cell.get(c).copied()).collect()
    }

    /// `routeLine(stopsIn, band, opts)`: a line through `stops` leg by leg as one alignment.
    pub fn route_line(&mut self, stops_in: &[&'a Settlement], band: Option<Mask>, opts: &RouteLineOpts<'_>) -> RouteLineResult {
        let base: Option<JsSet<u32>> =
            if self.legs.villages_passed_as_last_resort && !self.legs.villages_to_pass.is_empty() { Some(self.legs.villages_to_pass.clone()) } else { None };
        let (first, cleared) = self.route_line_once(stops_in, band.clone(), opts, base.as_ref());
        if first.path.is_some() || !self.legs.villages_passed_as_last_resort {
            return first;
        }
        let ends: [u32; 2] = [stops_in[0].id, stops_in[stops_in.len() - 1].id];
        let villages: Vec<u32> = cleared
            .iter()
            .copied()
            .filter(|id| !ends.contains(id) && !is_calling_place(self.world.settlement_by_id[id]))
            .take(RAIL_PLAN_RULES.last_resort_pass_tries as usize)
            .collect();
        for id in villages {
            let mut pass_by = self.legs.villages_to_pass.clone();
            pass_by.insert(id);
            let (r, _) = self.route_line_once(stops_in, band.clone(), opts, Some(&pass_by));
            if r.path.is_some() {
                return r;
            }
        }
        first
    }

    /// The forbidden cells of routeLineOnce's `keepClear()`.
    pub(super) fn keep_clear(&mut self, forbid: &mut [u8], cleared: &JsSet<u32>, pass_by: Option<&JsSet<u32>>) {
        for &id in cleared {
            let s = self.world.settlement_by_id[&id];
            for &c in self.clearance_of(s) {
                forbid[c as usize] = 1;
            }
        }
        if let Some(pb) = pass_by {
            for id in pb {
                forbid[self.world.settlement_by_id[id].cell_id as usize] = 1;
            }
        }
    }

    /// The ellipse of cells within `factor` times the straight distance of `a`–`b` (both ends in).
    pub(super) fn ellipse_mask(&self, a: &Settlement, b: &Settlement, factor: f64) -> Vec<u8> {
        let mesh = &self.args.state.mesh;
        let r = self.world.r;
        let mut mask = vec![0u8; mesh.cell_count as usize];
        let reach = factor * self.world.dist(a, b);
        let lat_clear = ellipse_lat_clear(reach, r);
        let max_abs_lat = (a.lat.abs().max(b.lat.abs()) + lat_clear).min(89.0);
        let cos_min = (max_abs_lat * std::f64::consts::PI / 180.0).cos().max(0.1);
        let lon_clear = (lat_clear / cos_min) * 1.05;
        let min_lat = a.lat.min(b.lat) - lat_clear;
        let max_lat = a.lat.max(b.lat) + lat_clear;
        let min_lon = a.lon.min(b.lon) - lon_clear;
        let max_lon = a.lon.max(b.lon) + lon_clear;
        for c in 0..mesh.cell_count as usize {
            let lat = mesh.cell_lat[c] as f64;
            if lat < min_lat || lat > max_lat {
                continue;
            }
            let lon = mesh.cell_lon[c] as f64;
            if lon < min_lon || lon > max_lon {
                continue;
            }
            if haversine_meters(a.lon, a.lat, lon, lat, r) + haversine_meters(lon, lat, b.lon, b.lat, r) <= reach {
                mask[c] = 1;
            }
        }
        mask[a.cell_id as usize] = 1;
        mask[b.cell_id as usize] = 1;
        mask
    }
}
