//! Port of packages/generator/src/rail/plan-route-line.ts.
//!
//! A whole line routed through its calls, leg by leg, and laid.

use std::rc::Rc;

use rustc_hash::{FxHashMap, FxHashSet};

use crate::core::Settlement;
use crate::gen::det_geo::haversine_meters;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_calls::is_calling_place;
use crate::gen::rail::plan_legs::LegQuery;
use crate::gen::rail::plan_memo::{LegMemoEntry, Mask, LEG_MEMO_PER_KEY};
use crate::gen::rail::plan_world::pair_key_of;
use crate::gen::rail::report::{RailLineKind, SkippedLine};
use crate::gen::rail::rules::{RAIL_PLAN_RULES, STATION_START_COS_TIERS};
use fmg_js::num::number_to_string;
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
        let mut key = format!(
            "{}|{}|{}|{}|{}|{}|",
            q.from,
            q.after,
            q.land,
            number_to_string(q.max_states.unwrap_or(0.0)),
            number_to_string(self.world.rail_graph.start_cos),
            if self.legs.junctions_allowed { 1 } else { 0 },
        );
        if let Some(d) = q.in_dir {
            key.push_str(&number_to_string(d[0]));
            key.push(',');
            key.push_str(&number_to_string(d[1]));
        }
        for (&cell, &extra) in q.goals.iter() {
            key.push('|');
            key.push_str(&cell.to_string());
            key.push(':');
            key.push_str(&number_to_string(extra));
        }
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
                    legs.leg_stats = e.stats.clone();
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
            stats: self.legs.leg_stats.clone(),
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
    fn keep_clear(&mut self, forbid: &mut [u8], cleared: &JsSet<u32>, pass_by: Option<&JsSet<u32>>) {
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
    fn ellipse_mask(&self, a: &Settlement, b: &Settlement, factor: f64) -> Vec<u8> {
        let mesh = &self.args.state.mesh;
        let r = self.world.r;
        let mut mask = vec![0u8; mesh.cell_count as usize];
        let reach = factor * self.world.dist(a, b);
        let lat_clear = ellipse_lat_clear(reach, r);
        for c in 0..mesh.cell_count as usize {
            let lon = mesh.cell_lon[c] as f64;
            let lat = mesh.cell_lat[c] as f64;
            if (lat - a.lat).abs() > lat_clear || (lat - b.lat).abs() > lat_clear {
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

    /// `routeLineOnce(stopsIn, band, opts, passBy)`: the result, and the places dropped and kept clear of, in order.
    pub fn route_line_once(
        &mut self,
        stops_in: &[&'a Settlement],
        band: Option<Mask>,
        opts: &RouteLineOpts<'_>,
        pass_by: Option<&JsSet<u32>>,
    ) -> (RouteLineResult, Vec<u32>) {
        let cell_count = self.args.state.mesh.cell_count as usize;
        let land = self.world.land_comp[stops_in[0].cell_id as usize];
        let n_in = stops_in.len();
        let mut stops: Vec<&'a Settlement> = match pass_by {
            Some(pb) => stops_in.iter().enumerate().filter(|(i, s)| !pb.contains(&s.id) || *i == 0 || *i == n_in - 1).map(|(_, s)| *s).collect(),
            None => stops_in.to_vec(),
        };
        let mut fixed: FxHashSet<u32> = opts.fixed.map(|f| f.iter().copied().collect()).unwrap_or_default();
        fixed.insert(stops[0].id);
        if opts.end_goals.is_none() {
            fixed.insert(stops[stops.len() - 1].id);
        }
        let mut forbid = vec![0u8; cell_count];
        let mut cleared: JsSet<u32> =
            opts.clear.unwrap_or(&[]).iter().copied().filter(|id| !pass_by.is_some_and(|pb| pb.contains(id))).collect();
        let mut dropped_order: Vec<u32> = Vec::new();
        self.keep_clear(&mut forbid, &cleared, pass_by);
        let mut leg_failures: FxHashMap<u32, u32> = FxHashMap::default();
        // Legs found winding, by station pair: searched again kept to the ellipse.
        let mut ellipse: FxHashMap<(u32, u32), Mask> = FxHashMap::default();
        let mut why = String::new();
        let band_ptr = band.as_ref().map(|b| Rc::as_ptr(b) as usize);
        let band_kept = band_ptr.is_some_and(|p| self.args.memo.kept_corridors.as_ref().is_some_and(|k| k.contains(&p)));
        for _attempt in 0..14 {
            let mut path: Vec<u32> = vec![stops[0].cell_id];
            let mut in_dir: Option<[f64; 2]> = None;
            let mut failed_at: i64 = -1;
            for i in 1..stops.len() {
                let last = i == stops.len() - 1;
                let own_goals: JsMap<u32, f64>;
                let goals: &JsMap<u32, f64> = match opts.end_goals {
                    Some(eg) if last => eg,
                    _ => {
                        let mut m = JsMap::default();
                        m.insert(stops[i].cell_id, 0.0);
                        own_goals = m;
                        &own_goals
                    }
                };
                let ell = ellipse.get(&pair_key_of(stops[i - 1].id, stops[i].id)).cloned();
                let mut leg_band: Option<Mask> = band.clone();
                if let Some(ell) = ell.filter(|e| !e.is_empty()) {
                    // The ellipse's cells that are in the band too.
                    let had: Option<Mask> = match &band {
                        None => Some(ell.clone()),
                        Some(b) if band_kept => self
                            .args
                            .memo
                            .bands_within
                            .as_ref()
                            .and_then(|m| m.get(&(Rc::as_ptr(&ell) as usize, Rc::as_ptr(b) as usize)))
                            .cloned(),
                        Some(_) => None,
                    };
                    if let Some(had) = had {
                        leg_band = Some(had);
                    } else {
                        let b = band.as_ref().unwrap();
                        let mut lb = vec![0u8; cell_count];
                        for c in 0..cell_count {
                            lb[c] = if ell[c] == 1 && b[c] == 1 { 1 } else { 0 };
                        }
                        let lb: Mask = Rc::new(lb);
                        if band_kept {
                            self.args
                                .memo
                                .bands_within
                                .get_or_insert_with(FxHashMap::default)
                                .insert((Rc::as_ptr(&ell) as usize, Rc::as_ptr(b) as usize), lb.clone());
                        }
                        leg_band = Some(lb);
                    }
                }
                let leg = {
                    let q = LegQuery {
                        from: path[path.len() - 1],
                        in_dir,
                        goals,
                        after: if last { -1 } else { stops[i + 1].cell_id as i32 },
                        band: leg_band.as_deref().map(|v| v.as_slice()),
                        forbid: Some(&forbid),
                        land,
                        max_states: None,
                    };
                    self.search_leg(&q)
                };
                let Some(leg) = leg else {
                    failed_at = i as i64;
                    break;
                };
                // Track laid so far by this line is off limits to its own later legs.
                for &c in &leg {
                    forbid[c as usize] = 1;
                }
                path.extend_from_slice(&leg[1..]);
                in_dir = Some(self.dir_of(leg[leg.len() - 2], leg[leg.len() - 1]));
            }
            if failed_at >= 0 {
                let fa = failed_at as usize;
                let pair_k = pair_key_of(stops[fa - 1].id, stops[fa].id);
                if ellipse.get(&pair_k).is_some_and(|e| !e.is_empty()) {
                    // The leg cannot be straightened within the 1.3x ellipse: try 1.37x before relaxing to full band.
                    let cur_ell = ellipse[&pair_k].clone();
                    let sa = stops[fa - 1];
                    let sb = stops[fa];
                    let wide_key = format!("{}>{}:w", sa.id, sb.id);
                    let same = self.args.memo.ellipse.get(&wide_key).is_some_and(|w| Rc::ptr_eq(w, &cur_ell));
                    if !same {
                        let wide = match self.args.memo.ellipse.get(&wide_key) {
                            Some(w) => w.clone(),
                            None => {
                                let w: Mask = Rc::new(self.ellipse_mask(sa, sb, 1.37));
                                self.args.memo.ellipse.insert(wide_key, w.clone());
                                w
                            }
                        };
                        ellipse.insert(pair_k, wide);
                    } else {
                        ellipse.insert(pair_k, Rc::new(Vec::new()));
                    }
                    forbid.fill(0);
                    self.keep_clear(&mut forbid, &cleared, pass_by);
                    continue;
                }
                // Drop the call nearest the failure that is not fixed; with none left the line fails.
                let n = stops.len();
                let mut pair: Vec<&'a Settlement> = [fa, fa - 1]
                    .into_iter()
                    .filter(|&i| !(opts.end_goals.is_some() && i == n - 1))
                    .map(|i| stops[i])
                    .filter(|s| !fixed.contains(&s.id))
                    .collect();
                for s in &pair {
                    *leg_failures.entry(s.id).or_insert(0) += 1;
                }
                let max_pop = pair.iter().map(|p| p.population).fold(f64::NEG_INFINITY, fmg_js::max);
                let found = pair.iter().copied().find(|s| leg_failures[&s.id] >= 2 && pair.len() > 1 && s.population >= max_pop);
                let victim = match found {
                    Some(v) => Some(v),
                    None => {
                        fmg_js::sort::sort_by(&mut pair, |x, y| {
                            let d = x.population - y.population;
                            if fmg_js::truthy(d) {
                                d
                            } else {
                                x.id as f64 - y.id as f64
                            }
                        });
                        pair.first().copied()
                    }
                };
                let Some(victim) = victim else {
                    let why_out = if !why.is_empty() {
                        why
                    } else {
                        format!("no leg {}–{} ({})", stops[fa - 1].name, stops[fa].name, self.legs.leg_stats)
                    };
                    return (RouteLineResult { path: None, why: why_out }, dropped_order);
                };
                why = format!("could not call at {}", victim.name);
                self.report.report.skipped.push(SkippedLine {
                    target_id: victim.id,
                    why: format!(
                        "call dropped by {}–{}: no leg {}–{} ({})",
                        stops[0].name,
                        stops[n - 1].name,
                        stops[fa - 1].name,
                        stops[fa].name,
                        self.legs.leg_stats
                    ),
                    score: 0.0,
                });
                stops.retain(|s| !std::ptr::eq(*s, victim));
                cleared.insert(victim.id);
                dropped_order.push(victim.id);
                forbid.fill(0);
                self.keep_clear(&mut forbid, &cleared, pass_by);
                continue;
            }
            if path.len() < 2 {
                return (RouteLineResult { path: None, why: "no line".to_string() }, dropped_order);
            }
            let all_passed = self.places_passed(&path, None);
            // A settlement previously dropped as a call must stay clear of the line.
            if let Some(brushed) = all_passed.iter().find(|n| cleared.contains(&n.s.id) && !pass_by.is_some_and(|pb| pb.contains(&n.s.id))) {
                return (RouteLineResult { path: None, why: format!("could not keep clear of {}", brushed.s.name) }, dropped_order);
            }
            let passed: Vec<_> =
                all_passed.into_iter().filter(|n| !cleared.contains(&n.s.id) && !pass_by.is_some_and(|pb| pb.contains(&n.s.id))).collect();
            if passed.is_empty() {
                // No stretch between two stations winds: a winding one is searched again within its ellipse.
                let mut winding = false;
                for (lo, hi) in self.world.split_ranges_at_stations(&path) {
                    let seg = &path[lo..=hi];
                    let a = self.world.settlement_by_cell[&seg[0]];
                    let b = self.world.settlement_by_cell[&seg[seg.len() - 1]];
                    if self.path_meters(seg) <= 1.33 * self.world.dist(a, b) {
                        continue;
                    }
                    let key = pair_key_of(a.id, b.id);
                    if ellipse.contains_key(&key) {
                        continue;
                    }
                    let mask_key = format!("{}>{}", a.id, b.id);
                    let mask = match self.args.memo.ellipse.get(&mask_key) {
                        Some(m) => m.clone(),
                        None => {
                            let m: Mask = Rc::new(self.ellipse_mask(a, b, 1.3));
                            self.args.memo.ellipse.insert(mask_key, m.clone());
                            m
                        }
                    };
                    ellipse.insert(key, mask);
                    winding = true;
                }
                if !winding {
                    return (RouteLineResult { path: Some(path), why: String::new() }, dropped_order);
                }
                stops = self.stops_on(&path);
                if opts.end_goals.is_some() {
                    stops.pop();
                    stops.push(self.world.settlement_by_cell[&path[path.len() - 1]]);
                }
                forbid.fill(0);
                self.keep_clear(&mut forbid, &cleared, pass_by);
                continue;
            }
            // Insert each passed place between the stops either side of where it is passed.
            let mut index_of_stop: FxHashMap<u32, usize> = FxHashMap::default();
            for (i, c) in path.iter().enumerate() {
                if let Some(s) = self.world.settlement_by_cell.get(c) {
                    index_of_stop.entry(s.id).or_insert(i);
                }
            }
            let mut seq: Vec<(&'a Settlement, f64)> = self.stops_on(&path).into_iter().map(|s| (s, index_of_stop[&s.id] as f64)).collect();
            for n in &passed {
                seq.push((n.s, n.at as f64 + 0.5));
            }
            fmg_js::sort::sort_by(&mut seq, |p, q| {
                let d = p.1 - q.1;
                if fmg_js::truthy(d) {
                    d
                } else {
                    p.0.id as f64 - q.0.id as f64
                }
            });
            let mut seen: FxHashSet<u32> = FxHashSet::default();
            stops = seq.into_iter().filter(|x| seen.insert(x.0.id)).map(|x| x.0).collect();
            if opts.end_goals.is_some() {
                // The end is wherever the line reached; keep searching to the same goal set.
                stops.pop();
                stops.push(self.world.settlement_by_cell[&path[path.len() - 1]]);
            }
            forbid.fill(0);
            self.keep_clear(&mut forbid, &cleared, pass_by);
        }
        let why_out = if !why.is_empty() { why } else { "calls did not settle".to_string() };
        (RouteLineResult { path: None, why: why_out }, dropped_order)
    }
}
