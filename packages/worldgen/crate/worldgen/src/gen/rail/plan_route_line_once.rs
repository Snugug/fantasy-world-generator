//! One routing of a line through its calls: leg by leg, dropping a call a leg cannot reach,
//! searching a winding stretch again within its ellipse, and taking in the places passed.

use std::ops::ControlFlow;
use std::rc::Rc;

use rustc_hash::{FxHashMap, FxHashSet};

use super::plan_route_line::{RouteLineOpts, RouteLineResult};
use crate::core::Settlement;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_calls::CallNeed;
use crate::gen::rail::plan_legs::LegQuery;
use crate::gen::rail::plan_memo::Mask;
use crate::gen::rail::plan_world::pair_key_of;
use crate::gen::rail::report::SkippedLine;
use std::collections::BTreeSet;

/// What one routing of a line keeps between its tries.
pub(super) struct LineRouting<'a, 'o> {
    /// The calls, in order.
    stops: Vec<&'a Settlement>,
    /// Start/end settlement ids pinned against dropping (replaces a per-call `FxHashSet`).
    first_fixed: u32,
    last_fixed: Option<u32>,
    /// Places the line keeps clear of (dropped calls among them), in order.
    cleared: FxHashSet<u32>,
    dropped: Vec<u32>,
    leg_failures: FxHashMap<u32, u32>,
    /// Legs found winding, by station pair: searched again kept to the ellipse (empty: no longer).
    ellipse: FxHashMap<(u32, u32), Mask>,
    why: String,
    band: Option<Mask>,
    /// The band is a kept corridor: its cut with each ellipse is kept too.
    band_kept: bool,
    opts: &'o RouteLineOpts<'o>,
    pass_by: Option<&'o BTreeSet<u32>>,
    land: i32,
    forbid: Vec<u8>,
}

impl LineRouting<'_, '_> {
    #[inline]
    fn is_fixed(&self, id: u32) -> bool {
        id == self.first_fixed
            || self.last_fixed == Some(id)
            || self.opts.fixed.is_some_and(|f| f.contains(&id))
    }

    fn passing(&self, id: u32) -> bool {
        self.pass_by.is_some_and(|pb| pb.contains(&id))
    }

    fn failed(&self, why: String) -> ControlFlow<RouteLineResult> {
        ControlFlow::Break(RouteLineResult { path: None, why })
    }
}

impl<'a> Plan<'a> {
    /// One routing of a line through `stops_in` (passing by `pass_by`): the result, and the places
    /// dropped and kept clear of, in order.
    pub fn route_line_once(&mut self, stops_in: &[&'a Settlement], band: Option<Mask>, opts: &RouteLineOpts<'_>, pass_by: Option<&BTreeSet<u32>>) -> (RouteLineResult, Vec<u32>) {
        let n_in = stops_in.len();
        let stops: Vec<&'a Settlement> = match pass_by {
            Some(pb) => stops_in.iter().enumerate().filter(|(i, s)| !pb.contains(&s.id) || *i == 0 || *i == n_in - 1).map(|(_, s)| *s).collect(),
            None => stops_in.to_vec(),
        };
        let first_fixed = stops[0].id;
        let last_fixed = opts.end_goals.is_none().then(|| stops[stops.len() - 1].id);
        let band_kept = band.as_ref().is_some_and(|b| self.args.memo.kept_corridors.as_ref().is_some_and(|k| k.contains(&(Rc::as_ptr(b) as usize))));
        let mut sc = std::mem::take(&mut self.route_line.scratch);
        sc.forbid.resize(self.args.state.mesh.cell_count as usize, 0);
        sc.cleared.clear();
        if let Some(clear) = opts.clear {
            for &id in clear {
                if !pass_by.is_some_and(|pb| pb.contains(&id)) {
                    sc.cleared.insert(id);
                }
            }
        }
        sc.leg_failures.clear();
        sc.ellipse.clear();
        let mut r = LineRouting {
            land: self.world.land_comp[stops_in[0].cell_id as usize],
            stops,
            first_fixed,
            last_fixed,
            cleared: sc.cleared,
            dropped: Vec::new(),
            leg_failures: sc.leg_failures,
            ellipse: sc.ellipse,
            why: String::new(),
            band,
            band_kept,
            opts,
            pass_by,
            forbid: sc.forbid,
        };
        let result = self.settle_line(&mut r);
        self.route_line.scratch = super::plan_route_line::RouteLineScratch {
            forbid: r.forbid,
            cleared: r.cleared,
            leg_failures: r.leg_failures,
            ellipse: r.ellipse,
        };
        (result, r.dropped)
    }

    /// Routes the line again until it settles (or fails, or the tries run out).
    fn settle_line(&mut self, r: &mut LineRouting<'a, '_>) -> RouteLineResult {
        for _attempt in 0..14 {
            self.reset_forbid(r);
            let (path, failed_at) = self.route_legs(r);
            let next = match failed_at {
                Some(fa) => self.after_failed_leg(r, fa),
                None => self.after_laid(r, path),
            };
            if let ControlFlow::Break(result) = next {
                return result;
            }
        }
        let why = if r.why.is_empty() { "calls did not settle".to_string() } else { std::mem::take(&mut r.why) };
        RouteLineResult { path: None, why }
    }

    /// Forbids what the line keeps clear of, and nothing else.
    fn reset_forbid(&mut self, r: &mut LineRouting<'a, '_>) {
        r.forbid.fill(0);
        self.keep_clear(&mut r.forbid, &r.cleared, r.pass_by);
    }

    /// The line searched leg by leg through its calls: the path, and the call whose leg failed.
    fn route_legs(&mut self, r: &mut LineRouting<'a, '_>) -> (Vec<u32>, Option<usize>) {
        let n = r.stops.len();
        let mut path: Vec<u32> = Vec::with_capacity(32);
        path.push(r.stops[0].cell_id);
        let mut in_dir: Option<[f64; 2]> = None;
        for i in 1..n {
            let last = i == n - 1;
            let own_goal = [(r.stops[i].cell_id, 0.0)];
            let goals: &[(u32, f64)] = match r.opts.end_goals {
                Some(eg) if last => eg,
                _ => &own_goal,
            };
            let single_goal = !(last && r.opts.end_goals.is_some());
            let leg_band = self.leg_band(r, r.stops[i - 1], r.stops[i], single_goal && n > 2);
            let q = LegQuery {
                from: path[path.len() - 1],
                in_dir,
                goals,
                after: (!last).then(|| r.stops[i + 1].cell_id),
                band: leg_band.as_deref().map(|v| v.as_slice()),
                forbid: Some(&r.forbid),
                land: r.land,
            };
            let Some(leg) = self.search_leg(&q) else { return (path, Some(i)) };
            // Track laid so far by this line is off limits to its own later legs.
            for &c in leg.iter() {
                r.forbid[c as usize] = 1;
            }
            path.extend_from_slice(&leg[1..]);
            in_dir = Some(self.world.dir_of(leg[leg.len() - 2], leg[leg.len() - 1]));
        }
        (path, None)
    }

    /// The band a leg from `sa` to `sb` is searched in: the line's band, cut to the leg's
    /// straightening ellipse if it has one, or to a 2.6x local corridor on multi-stop legs so an
    /// individual stretch never wanders across the whole landmass.
    fn leg_band(&mut self, r: &LineRouting<'a, '_>, sa: &Settlement, sb: &Settlement, local_cap: bool) -> Option<Mask> {
        let narrow = match r.ellipse.get(&pair_key_of(sa.id, sb.id)).filter(|e| !e.is_empty()) {
            Some(ell) => ell.clone(),
            None if local_cap => self.corridor_tier(sa, sb, 1),
            None => return r.band.clone(),
        };
        let Some(band) = &r.band else { return Some(narrow) };
        let key = (Rc::as_ptr(&narrow) as usize, Rc::as_ptr(band) as usize);
        if r.band_kept {
            if let Some(had) = self.args.memo.bands_within.as_ref().and_then(|m| m.get(&key)) {
                return Some(had.clone());
            }
        }
        let cut: Mask = Rc::new(narrow.iter().zip(band.iter()).map(|(&e, &b)| u8::from(e == 1 && b == 1)).collect());
        if r.band_kept {
            self.args.memo.bands_within.get_or_insert_with(FxHashMap::default).insert(key, cut.clone());
        }
        Some(cut)
    }

    /// After the leg into call `fa` failed: a wider ellipse for it, or else a call dropped.
    fn after_failed_leg(&mut self, r: &mut LineRouting<'a, '_>, fa: usize) -> ControlFlow<RouteLineResult> {
        let (sa, sb) = (r.stops[fa - 1], r.stops[fa]);
        let pair = pair_key_of(sa.id, sb.id);
        let Some(cur) = r.ellipse.get(&pair).filter(|e| !e.is_empty()).cloned() else { return self.drop_call(r, fa) };
        // The leg cannot be straightened within the 1.3x ellipse: try 1.37x before relaxing to the full band.
        let tried_wide = self.args.memo.ellipse.get(&(sa.id, sb.id, true)).is_some_and(|w| Rc::ptr_eq(w, &cur));
        let next = if tried_wide { Rc::new(Vec::new()) } else { self.kept_ellipse(sa, sb, true) };
        r.ellipse.insert(pair, next);
        ControlFlow::Continue(())
    }

    /// Drops the call nearest the failed leg into call `fa` that is not fixed; with none left the line fails.
    fn drop_call(&mut self, r: &mut LineRouting<'a, '_>, fa: usize) -> ControlFlow<RouteLineResult> {
        let n = r.stops.len();
        let pair: Vec<&'a Settlement> =
            [fa, fa - 1].into_iter().filter(|&i| !(r.opts.end_goals.is_some() && i == n - 1)).map(|i| r.stops[i]).filter(|s| !r.is_fixed(s.id)).collect();
        for s in &pair {
            *r.leg_failures.entry(s.id).or_insert(0) += 1;
        }
        let max_pop = pair.iter().map(|p| p.population).fold(f64::NEG_INFINITY, f64::max);
        let found = pair.iter().copied().find(|s| r.leg_failures[&s.id] >= 2 && pair.len() > 1 && s.population >= max_pop);
        // Else the smaller place (the lower id among equals).
        let victim = found.or_else(|| pair.iter().copied().min_by(|x, y| x.population.total_cmp(&y.population).then(x.id.cmp(&y.id))));
        let (from, to) = (r.stops[fa - 1], r.stops[fa]);
        let Some(victim) = victim else {
            let why = if r.why.is_empty() { format!("no leg {}–{} ({})", from.name, to.name, self.legs.leg_stats) } else { std::mem::take(&mut r.why) };
            return r.failed(why);
        };
        r.why = format!("could not call at {}", victim.name);
        let why = format!("call dropped by {}–{}: no leg {}–{} ({})", r.stops[0].name, r.stops[n - 1].name, from.name, to.name, self.legs.leg_stats);
        self.report.skipped.push(SkippedLine { target_id: victim.id, why, score: 0.0 });
        r.stops.retain(|s| !std::ptr::eq(*s, victim));
        r.cleared.insert(victim.id);
        r.dropped.push(victim.id);
        ControlFlow::Continue(())
    }

    /// After every leg was found: done, unless it brushes a place it must keep clear of, winds, or
    /// passes places it should call at.
    fn after_laid(&mut self, r: &mut LineRouting<'a, '_>, path: Vec<u32>) -> ControlFlow<RouteLineResult> {
        if path.len() < 2 {
            return r.failed("no line".to_string());
        }
        let all_passed = self.places_passed(&path);
        // A settlement previously dropped as a call must stay clear of the line.
        if let Some(brushed) = all_passed.iter().find(|n| r.cleared.contains(&n.s.id) && !r.passing(n.s.id)) {
            return r.failed(format!("could not keep clear of {}", brushed.s.name));
        }
        let passed: Vec<CallNeed<'a>> = all_passed.into_iter().filter(|n| !r.cleared.contains(&n.s.id) && !r.passing(n.s.id)).collect();
        if passed.is_empty() {
            return self.straighten_winding(r, path);
        }
        self.take_in_passed(r, &path, &passed);
        ControlFlow::Continue(())
    }

    /// Every stretch between two stations that winds is searched again within its ellipse; with none, the line is done.
    fn straighten_winding(&mut self, r: &mut LineRouting<'a, '_>, path: Vec<u32>) -> ControlFlow<RouteLineResult> {
        let mut winding = false;
        for (lo, hi) in self.world.split_ranges_at_stations(&path) {
            let (a, b) = (self.world.settlement_by_cell[&path[lo]], self.world.settlement_by_cell[&path[hi]]);
            if self.world.path_meters(&path[lo..=hi]) <= 1.33 * self.world.dist(a, b) || r.ellipse.contains_key(&pair_key_of(a.id, b.id)) {
                continue;
            }
            let mask = self.kept_ellipse(a, b, false);
            r.ellipse.insert(pair_key_of(a.id, b.id), mask);
            winding = true;
        }
        if !winding {
            return ControlFlow::Break(RouteLineResult { path: Some(path), why: String::new() });
        }
        r.stops = self.stops_on(&path);
        self.end_where_reached(r, &path);
        ControlFlow::Continue(())
    }

    /// Inserts each passed place between the stops either side of where it is passed.
    fn take_in_passed(&mut self, r: &mut LineRouting<'a, '_>, path: &[u32], passed: &[CallNeed<'a>]) {
        let mut index_of_stop: FxHashMap<u32, usize> = FxHashMap::default();
        for (i, c) in path.iter().enumerate() {
            if let Some(s) = self.world.settlement_by_cell.get(c) {
                index_of_stop.entry(s.id).or_insert(i);
            }
        }
        let mut seq: Vec<(&'a Settlement, f64)> = self.stops_on(path).into_iter().map(|s| (s, index_of_stop[&s.id] as f64)).collect();
        seq.extend(passed.iter().map(|n| (n.s, n.at as f64 + 0.5)));
        seq.sort_unstable_by(|p, q| p.1.total_cmp(&q.1).then(p.0.id.cmp(&q.0.id)));
        let mut seen: FxHashSet<u32> = FxHashSet::default();
        r.stops = seq.into_iter().filter(|x| seen.insert(x.0.id)).map(|x| x.0).collect();
        self.end_where_reached(r, path);
    }

    /// With other goals for its end, the line ends wherever it reached: the same goals are searched for again.
    fn end_where_reached(&self, r: &mut LineRouting<'a, '_>, path: &[u32]) {
        if r.opts.end_goals.is_some() {
            r.stops.pop();
            r.stops.push(self.world.settlement_by_cell[&path[path.len() - 1]]);
        }
    }
}
