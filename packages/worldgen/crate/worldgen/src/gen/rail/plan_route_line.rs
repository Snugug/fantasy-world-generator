//! A whole line routed through its calls, leg by leg, and laid.

use crate::core::Settlement;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_calls::is_calling_place;
use crate::gen::rail::plan_legs::LegQuery;
use crate::gen::rail::plan_memo::{LegMemoEntry, LegMemoKey, Mask, LEG_MEMO_PER_KEY};
use crate::gen::rail::report::RailLineKind;
use crate::gen::rail::rules::RAIL_PLAN_RULES;
use rustc_hash::{FxHashMap, FxHashSet};
use std::collections::BTreeSet;
use std::rc::Rc;

/// A line laid by the plan. `uid` names the line (sets of lines hold uids).
#[derive(Clone, Debug)]
pub struct LinePath {
    pub uid: u32,
    pub path: Vec<u32>,
    pub kind: RailLineKind,
    pub trunk: bool,
    pub land: i32,
    pub seat: Option<u32>,
    pub origin_ends: Option<(u32, u32)>,
}

/// The way a line's track leaves a station it crosses, toward neighbouring station cell `far`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CrossingTangent {
    pub far: u32,
    pub dir: [f64; 2],
}

/// What `route_line` may be told: other goals for its end, calls it must keep, places to keep clear of.
#[derive(Default, Clone, Copy)]
pub struct RouteLineOpts<'o> {
    /// Other goal cells for the line's end (each once), with an extra cost for ending there.
    pub end_goals: Option<&'o [(u32, f64)]>,
    /// Calls that may not be dropped.
    pub fixed: Option<&'o [u32]>,
    pub clear: Option<&'o [u32]>,
}

/// A routed line's path (None when it could not be laid), and why not.
#[derive(Clone, Debug, Default)]
pub struct RouteLineResult {
    pub path: Option<Vec<u32>>,
    pub why: String,
}

/// Reusable buffers kept across `route_line_once` calls and replan rounds.
#[derive(Default)]
pub struct RouteLineScratch {
    pub(crate) forbid: Vec<u8>,
    pub(crate) cleared: FxHashSet<u32>,
    pub(crate) leg_failures: FxHashMap<u32, u32>,
    pub(crate) ellipse: FxHashMap<(u32, u32), Mask>,
}

/// The lines routed so far.
#[derive(Default)]
pub struct PlanRouteLine {
    /// Stations a line crosses across their axis: the way its track to each neighbouring station (by cell) leaves.
    pub crossing_tangent: FxHashMap<u32, Vec<CrossingTangent>>,
    pub line_paths: Vec<LinePath>,
    pub(crate) next_uid: u32,
    pub(crate) scratch: RouteLineScratch,
}

impl<'a> Plan<'a> {
    /// Adds a line to the lines routed; its uid.
    pub fn push_line_path(&mut self, path: Vec<u32>, kind: RailLineKind, trunk: bool, land: i32, seat: Option<u32>, origin_ends: Option<(u32, u32)>) -> u32 {
        let uid = self.route_line.next_uid;
        self.route_line.next_uid += 1;
        self.route_line.line_paths.push(LinePath { uid, path, kind, trunk, land, seat, origin_ends });
        uid
    }

    /// The cheapest leg within the rules; a search an earlier plan made over the same track and ground is read back.
    pub fn search_leg(&mut self, q: &LegQuery<'_>) -> Option<Rc<[u32]>> {
        let key = LegMemoKey::new(q, self.world.rail_graph.start_cos, self.legs.junctions_allowed);
        let Plan { args, legs, world, .. } = self;
        let round = args.memo.round;
        // The newest kept search whose reading of the track still holds (moved to back on hit).
        if let Some(list) = args.memo.legs.get_mut(&key) {
            if let Some(idx) = list.iter().rposition(|e| legs.leg_entry_matches(&world.rail_graph, q, e)) {
                let last = list.len() - 1;
                if idx != last {
                    list.swap(idx, last);
                }
                let e = &mut list[last];
                e.round = round;
                if e.out.is_none() {
                    legs.leg_stats = e.stats.clone();
                }
                return e.out.clone();
            }
        }
        // A plain search (`junctions_allowed == false`) is identical to a junction-enabled search
        // whenever the latter had zero junction starts and zero junction goals available.
        if !legs.junctions_allowed {
            let mut j_key = key.clone();
            j_key.junctions_allowed = true;
            if let Some(list) = args.memo.legs.get_mut(&j_key) {
                if let Some(idx) = list.iter().rposition(|e| !e.used_junctions && legs.leg_entry_matches(&world.rail_graph, q, e)) {
                    let e = &mut list[idx];
                    e.round = round;
                    if e.out.is_none() {
                        legs.leg_stats = e.stats.clone();
                    }
                    return e.out.clone();
                }
            }
        }
        self.legs.touched.clear();
        let mut buckets_buf = std::mem::take(&mut self.legs.buckets_scratch);
        buckets_buf.clear();
        self.world.rail_graph.record_buckets(Some(buckets_buf));
        let (out_vec, used_junctions) = self.search_leg_anew(q);
        let out: Option<Rc<[u32]>> = out_vec.map(Rc::from);
        let buckets_buf = self.world.rail_graph.buckets_read.take().unwrap_or_default();
        self.world.rail_graph.record_buckets(None);
        let buckets: Box<[u32]> = buckets_buf.as_slice().into();
        self.legs.buckets_scratch = buckets_buf;
        let cells: Box<[u32]> = self.legs.touched.as_slice().into();
        let bucket_sig = self.legs.sign_buckets(&self.world.rail_graph, &buckets);
        let split = cells.len().min(16);
        let head_sig = self.legs.sign_cells(&self.world.rail_graph, q, &cells[..split]);
        let tail_sig = if split == cells.len() { (0, 0) } else { self.legs.sign_cells(&self.world.rail_graph, q, &cells[split..]) };
        let stats = if out.is_none() { self.legs.leg_stats.clone() } else { String::new() };
        let entry = LegMemoEntry { cells, buckets, bucket_sig, head_sig, tail_sig, out: out.clone(), stats, round, used_junctions };
        let list = self.args.memo.legs.entry(key).or_default();
        list.push(entry);
        if list.len() > LEG_MEMO_PER_KEY {
            list.remove(0);
        }
        out
    }

    /// The settlements a path passes through (its stations), in order.
    pub fn stops_on(&self, path: &[u32]) -> Vec<&'a Settlement> {
        path.iter().filter_map(|c| self.world.settlement_by_cell.get(c).copied()).collect()
    }

    /// A line through `stops_in` leg by leg as one alignment; where it fails while villages are
    /// passed as a last resort, tried again passing each village it had to keep clear of.
    pub fn route_line(&mut self, stops_in: &[&'a Settlement], band: Option<Mask>, opts: &RouteLineOpts<'_>) -> RouteLineResult {
        let base: Option<BTreeSet<u32>> =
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

    /// Forbids the cells near each place `cleared`, and the cells of the places passed by.
    pub(super) fn keep_clear(&mut self, forbid: &mut [u8], cleared: &FxHashSet<u32>, pass_by: Option<&BTreeSet<u32>>) {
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
        let spatial = crate::gen::road_graph::get_route_spatial_cache(self.args.state);
        let uxyz = &spatial.unit_xyz;
        let ua = super::plan_corridor_mask::unit_vec_deg(a.lon, a.lat);
        let ub = super::plan_corridor_mask::unit_vec_deg(b.lon, b.lat);
        let mut mask = vec![0u8; mesh.cell_count as usize];
        let reach = factor * self.world.dist(a, b);
        // Degrees of latitude beyond which a cell is farther than `reach` metres from either end.
        let lat_clear = (reach / r) * (180.0 / std::f64::consts::PI) * 1.001 + 1e-9;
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
            if super::plan_corridor_mask::within_ellipse_exact(ua, ub, uxyz[c], (a.lon, a.lat), (b.lon, b.lat), (lon, lat), (r, reach)) {
                mask[c] = 1;
            }
        }
        mask[a.cell_id as usize] = 1;
        mask[b.cell_id as usize] = 1;
        mask
    }

    /// The ellipse of `a`–`b` (1.3 times their distance, or 1.37 when `wide`), kept in the memo.
    pub(super) fn kept_ellipse(&mut self, a: &Settlement, b: &Settlement, wide: bool) -> Mask {
        let key = (a.id, b.id, wide);
        if let Some(m) = self.args.memo.ellipse.get(&key) {
            return m.clone();
        }
        let m: Mask = Rc::new(self.ellipse_mask(a, b, if wide { 1.37 } else { 1.3 }));
        self.args.memo.ellipse.insert(key, m.clone());
        m
    }
}
