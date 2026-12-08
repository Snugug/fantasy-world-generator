//! Port of packages/generator/src/rail/plan-tidy.ts.
//!
//! Dead-end branches moved to a better station, and stretches no line needs taken up.

use std::f64::consts::PI;
use std::marker::PhantomData;

use fmg_js::{JsMap, JsSet};
use rustc_hash::FxHashSet;

use crate::core::Settlement;
use crate::gen::det_math::det_cos;
use crate::gen::rail::dry_land::unit_vec;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_legs::dot;
use crate::gen::rail::plan_route_line::RouteLineOpts;
use crate::gen::rail::plan_world::pair_key_of;
use crate::gen::rail::report::{MovedBranch, RailLineKind, SeatCall};
use crate::gen::rail::rules::{BRANCH_REATTACH_SHARE, COS_LINE_CARRY_ON, DEG_TO_RAD, RAIL_PLAN_RULES, SEAT_CALL_SHARE};
use crate::gen::rail::services_rules::THROUGH_RUNNING_MAX_TURN_DEG;

/// `planTidy`'s part (it returns nothing).
#[derive(Default)]
pub struct PlanTidy<'a> {
    _p: PhantomData<&'a ()>,
}

/// A seat-call option (`Option` in the TS).
struct SeatOption<'a> {
    li: usize,
    ia: usize,
    ib: usize,
    a: &'a Settlement,
    b: &'a Settlement,
    extra: f64,
    beside: bool,
}

impl<'a> Plan<'a> {
    /// `stretchesNow()`: station cells joined by one stretch, from the lines and the pinned routes as they stand.
    fn stretches_now(&self) -> JsMap<u32, JsSet<u32>> {
        let mut nb: JsMap<u32, JsSet<u32>> = JsMap::default();
        let mut add = |p: &[u32]| {
            let st: Vec<u32> = p.iter().copied().filter(|c| self.world.settlement_cells.contains(c)).collect();
            for k in 1..st.len() {
                if st[k] == st[k - 1] {
                    continue;
                }
                nb.entry(st[k - 1]).or_default().insert(st[k]);
                nb.entry(st[k]).or_default().insert(st[k - 1]);
            }
        };
        for r in self.args.existing_pinned_rail_routes {
            add(&r.cell_path);
        }
        for l in &self.route_line.line_paths {
            add(&l.path);
        }
        nb
    }

    /// `bearing(from, to)` of the branches that jog.
    fn tidy_bearing(&self, from: u32, to: u32) -> [f64; 2] {
        let a = self.world.settlement_by_cell[&from];
        let b = self.world.settlement_by_cell[&to];
        unit_vec((b.lon - a.lon) * det_cos(a.lat * DEG_TO_RAD), b.lat - a.lat)
    }

    /// `carriesOn(at, to, others)`: whether a track from `at` towards `to` carries straight on from one of `others` there.
    fn carries_on(&self, at: u32, to: u32, others: &JsSet<u32>) -> bool {
        for &o in others {
            if o != to && -dot(self.tidy_bearing(at, o), self.tidy_bearing(at, to)) >= *COS_LINE_CARRY_ON {
                return true;
            }
        }
        false
    }

    /// Copies the station layouts of `railGraph.now` into `g` (axes, pinned tangents, head-on termini, start cos).
    fn copy_layouts_into(&self, g: &mut crate::gen::rail::graph::PlanarRailGraphState<'a>, skip_axis: &[u32]) {
        let now = &self.world.rail_graph;
        for (&cell, &axis) in &now.station_axis {
            if !skip_axis.contains(&cell) {
                g.station_axis.insert(cell, axis);
            }
        }
        for (&cell, &t) in &now.pinned_tangent {
            g.pinned_tangent.insert(cell, t);
        }
        for &cell in &now.head_on {
            g.head_on.insert(cell);
        }
        g.start_cos = now.start_cos;
    }

    /// `planTidy(...)`.
    pub fn plan_tidy(&mut self) {
        let rules = &RAIL_PLAN_RULES;
        let existing = self.args.existing_pinned_rail_routes;
        let pinned_paths: Vec<Vec<u32>> = existing.iter().map(|r| r.cell_path.to_vec()).collect();
        // ---- Branches that jog: a dead-end stretch hung off a station with two tracks, at an angle
        // that carries straight on from neither, is laid again from its dead end to a station near it
        // where it does carry straight on.
        {
            let mut tried: FxHashSet<u32> = FxHashSet::default();
            for _round in 0..64 {
                let nb = self.stretches_now();
                let mut moved = false;
                let mut ends: Vec<u32> = nb.iter().filter(|(_, s)| s.len() == 1).map(|(&t, _)| t).collect();
                fmg_js::sort::v8_sort_copy(&mut ends, |a, b| a as f64 - b as f64);
                for t_cell in ends {
                    let j_cell = *nb[&t_cell].first().unwrap();
                    let at_j = &nb[&j_cell];
                    if at_j.len() != 2 || self.carries_on(j_cell, t_cell, at_j) {
                        continue;
                    }
                    // Detaching T from a degree-2 station J turns J into a line end: only where J may end a line.
                    if !self.is_line_end(self.world.settlement_by_cell[&j_cell]) {
                        continue;
                    }
                    // Each dead end is moved at most once (it never swings back).
                    if tried.contains(&t_cell) {
                        continue;
                    }
                    tried.insert(t_cell);
                    // Only a branch one line runs on.
                    if self.route_line.line_paths.iter().filter(|l| l.path.contains(&t_cell)).count() != 1 {
                        continue;
                    }
                    let Some(li) = self.route_line.line_paths.iter().position(|l| l.path[0] == t_cell || l.path[l.path.len() - 1] == t_cell) else {
                        continue;
                    };
                    let (line_kind, line_seat) = (self.route_line.line_paths[li].kind, self.route_line.line_paths[li].seat);
                    let line_path = self.route_line.line_paths[li].path.clone();
                    let fwd = line_path[line_path.len() - 1] == t_cell;
                    let p0: Vec<u32> = if fwd { line_path.clone() } else { line_path.iter().rev().copied().collect() };
                    let Some(j_at) = p0.iter().rposition(|&c| c == j_cell) else { continue };
                    let tail_end = p0.len().saturating_sub(1).max(j_at + 1);
                    if p0[j_at + 1..tail_end].iter().any(|c| self.world.settlement_cells.contains(c)) {
                        continue;
                    }
                    let rest: Vec<u32> = p0[..=j_at].to_vec();
                    let old_meters = self.path_meters(&p0[j_at..]);
                    // The network without the branch, to route the new one against.
                    let mut g = self.new_rail_graph();
                    for p in &pinned_paths {
                        g.add_path(p);
                    }
                    let mut others: Vec<Vec<u32>> =
                        self.route_line.line_paths.iter().enumerate().filter(|&(k, _)| k != li).map(|(_, l)| l.path.clone()).collect();
                    if rest.len() > 1 {
                        others.push(rest.clone());
                    }
                    for p in &others {
                        g.add_path(p);
                        for &c in p {
                            if self.world.settlement_cells.contains(&c) {
                                g.mark_station(c);
                            }
                        }
                    }
                    self.copy_layouts_into(&mut g, &[j_cell, t_cell]);
                    let t_s = self.world.settlement_by_cell[&t_cell];
                    let land = self.world.land_comp[t_cell as usize];
                    let mut near: Vec<&'a Settlement> = Vec::new();
                    for (&x, x_nb) in &nb {
                        if x == t_cell || x == j_cell || self.world.land_comp[x as usize] != land || !self.carries_on(x, t_cell, x_nb) {
                            continue;
                        }
                        // Not to a station a seat's second-pass line or barred main/bulk line was barred from.
                        let xs = self.world.settlement_by_cell[&x];
                        if self.args.late_banned.contains(&format!("{}>{}", t_s.id, xs.id))
                            || self.args.late_banned.contains(&format!("{}>{}", xs.id, t_s.id))
                            || self.args.crowding_lines.contains(&pair_key_of(t_s.id, xs.id))
                        {
                            continue;
                        }
                        if self.world.dist(t_s, xs) <= BRANCH_REATTACH_SHARE * old_meters {
                            near.push(xs);
                        }
                    }
                    fmg_js::sort::sort_by(&mut near, |x, y| {
                        let d = self.world.dist(t_s, x) - self.world.dist(t_s, y);
                        if fmg_js::truthy(d) {
                            d
                        } else {
                            x.id as f64 - y.id as f64
                        }
                    });
                    near.truncate(rules.join_tries as usize);
                    let held = std::mem::replace(&mut self.world.rail_graph, g);
                    let mut found: Option<Vec<u32>> = None;
                    for x in near {
                        // It keeps clear of every other station: a branch of its own, not a line through them.
                        let clear: Vec<u32> =
                            nb.keys().copied().filter(|&c| c != t_cell && c != x.cell_id).map(|c| self.world.settlement_by_cell[&c].id).collect();
                        let band = self.gap_corridor(t_s, x);
                        let mut r = self.route_line(&[t_s, x], Some(band), &RouteLineOpts { clear: Some(&clear), ..Default::default() });
                        if r.path.is_none() {
                            r = self.route_line(&[t_s, x], None, &RouteLineOpts { clear: Some(&clear), ..Default::default() });
                        }
                        let Some(p) = r.path else { continue };
                        if self.path_meters(&p) > BRANCH_REATTACH_SHARE * old_meters {
                            continue;
                        }
                        // A branch of its own: it calls nowhere on the way, and leaves X carrying straight on.
                        if p[1..p.len() - 1].iter().any(|c| self.world.settlement_cells.contains(c)) {
                            continue;
                        }
                        let x_cell = p[p.len() - 1];
                        let out = self.dir_of(x_cell, p[p.len() - 2]);
                        let mut straight = false;
                        if let Some(nbs) = self.world.rail_graph.node_neighbors.get(&x_cell) {
                            for &o in nbs {
                                if -dot(self.dir_of(x_cell, o), out) >= *COS_LINE_CARRY_ON {
                                    straight = true;
                                }
                            }
                        }
                        if !straight {
                            continue;
                        }
                        // Nothing near the branch's two ends or X left far round by rail that was not before.
                        let others_now: Vec<&[u32]> =
                            self.route_line.line_paths.iter().enumerate().filter(|&(k, _)| k != li).map(|(_, l)| l.path.as_slice()).collect();
                        let mut before_paths: Vec<&[u32]> = others_now.clone();
                        before_paths.push(&p0);
                        before_paths.extend(pinned_paths.iter().map(|q| q.as_slice()));
                        let before = self.roundabout(&before_paths, &[t_cell, j_cell, x_cell]);
                        let mut after_paths: Vec<&[u32]> = others_now;
                        if rest.len() > 1 {
                            after_paths.push(&rest);
                        }
                        after_paths.push(&p);
                        after_paths.extend(pinned_paths.iter().map(|q| q.as_slice()));
                        let after = self.roundabout(&after_paths, &[t_cell, j_cell, x_cell]);
                        if after.iter().any(|k| !before.contains(k)) {
                            continue;
                        }
                        found = Some(if fwd { p.into_iter().rev().collect() } else { p });
                        break;
                    }
                    let mut g = std::mem::replace(&mut self.world.rail_graph, held);
                    let Some(found) = found else { continue };
                    // Moved: the line keeps its way to J, and the branch is a line of its own.
                    if rest.len() > 1 {
                        self.route_line.line_paths[li].path = if fwd { rest } else { rest.into_iter().rev().collect() };
                    } else {
                        self.route_line.line_paths.remove(li);
                    }
                    let uid = self.push_line_path(found.clone(), line_kind, false, land, line_seat, None);
                    self.relay.reattached.insert(uid);
                    let to_cell = if found[0] == t_cell { found[found.len() - 1] } else { found[0] };
                    let mb = MovedBranch { end_id: t_s.id, from_id: self.world.settlement_by_cell[&j_cell].id, to_id: self.world.settlement_by_cell[&to_cell].id };
                    self.report.report.moved_branches.get_or_insert_with(Vec::new).push(mb);
                    g.add_path(&found);
                    g.station_axis.shift_remove(&t_cell);
                    for &c in &found {
                        if self.world.settlement_cells.contains(&c) {
                            g.settle_axis(c);
                        }
                    }
                    self.route_line.crossing_tangent.shift_remove(&j_cell);
                    self.world.rail_graph = g;
                    moved = true;
                    break;
                }
                if !moved {
                    break;
                }
            }
        }
        // ---- Seats called at by a stretch passing them.
        {
            let carry = -det_cos((THROUGH_RUNNING_MAX_TURN_DEG * PI) / 180.0);
            let mut on_lines: JsSet<u32> = JsSet::default();
            for l in &self.route_line.line_paths {
                for &c in &l.path {
                    if self.world.settlement_cells.contains(&c) {
                        on_lines.insert(c);
                    }
                }
            }
            let mut seats: Vec<&'a Settlement> = self
                .world
                .stationable
                .iter()
                .copied()
                .filter(|x| {
                    !on_lines.contains(&x.cell_id)
                        && !self.args.no_home_seats.contains(&x.id)
                        && (self.args.seats_first.contains(&x.id) || self.branches.major_places.iter().any(|m| std::ptr::eq(*m, *x)))
                        && self.legs.lands.contains(&self.world.land_comp[x.cell_id as usize])
                })
                .collect();
            fmg_js::sort::sort_by(&mut seats, |a, b| {
                let d = b.population - a.population;
                if fmg_js::truthy(d) {
                    d
                } else {
                    a.id as f64 - b.id as f64
                }
            });
            for m in seats {
                let mut options: Vec<SeatOption<'a>> = Vec::new();
                for (li, l) in self.route_line.line_paths.iter().enumerate() {
                    let mut prev: i64 = -1;
                    for k in 0..l.path.len() {
                        if !self.world.settlement_cells.contains(&l.path[k]) {
                            continue;
                        }
                        if prev >= 0 {
                            let a = self.world.settlement_by_cell[&l.path[prev as usize]];
                            let b = self.world.settlement_by_cell[&l.path[k]];
                            let ab = self.world.dist(a, b);
                            let via = self.world.dist(a, m) + self.world.dist(m, b);
                            let (lo, hi) = (a.id.min(b.id), a.id.max(b.id));
                            if self.world.land_comp[a.cell_id as usize] == self.world.land_comp[m.cell_id as usize]
                                && self.world.dist(a, m) <= rules.far_km * 1000.0
                                && self.world.dist(m, b) <= rules.far_km * 1000.0
                                && via <= SEAT_CALL_SHARE * ab
                                && !self.args.late_banned.contains(&format!("{}>{}+{}+beside", m.id, lo, hi))
                            {
                                // Laid again through the seat; where that was barred, a line through the seat beside it.
                                let beside = self.args.late_banned.contains(&format!("{}>{}+{}", m.id, lo, hi));
                                options.push(SeatOption { li, ia: prev as usize, ib: k, a, b, extra: via - ab, beside });
                            }
                        }
                        prev = k as i64;
                    }
                }
                fmg_js::sort::sort_by(&mut options, |x, y| {
                    let d = x.extra - y.extra;
                    if fmg_js::truthy(d) {
                        return d;
                    }
                    let e = x.a.id as f64 - y.a.id as f64;
                    if e != 0.0 {
                        return e;
                    }
                    x.b.id as f64 - y.b.id as f64
                });
                options.truncate(rules.join_tries as usize);
                for o in options {
                    let line_path = self.route_line.line_paths[o.li].path.clone();
                    let before = line_path[..=o.ia].to_vec();
                    let after = line_path[o.ib..].to_vec();
                    let mut g = self.new_rail_graph();
                    for p in &pinned_paths {
                        g.add_path(p);
                    }
                    let mut ps: Vec<Vec<u32>> = Vec::new();
                    if o.beside {
                        ps.extend(self.route_line.line_paths.iter().map(|l| l.path.clone()));
                    } else {
                        ps.extend(self.route_line.line_paths.iter().enumerate().filter(|&(k, _)| k != o.li).map(|(_, l)| l.path.clone()));
                        ps.push(before.clone());
                        ps.push(after.clone());
                    }
                    for p in &ps {
                        if p.len() < 2 {
                            continue;
                        }
                        g.add_path(p);
                        for &c in p {
                            if self.world.settlement_cells.contains(&c) {
                                g.mark_station(c);
                            }
                        }
                    }
                    self.copy_layouts_into(&mut g, &[]);
                    let held = std::mem::replace(&mut self.world.rail_graph, g);
                    let clear: Vec<u32> =
                        on_lines.iter().map(|c| self.world.settlement_by_cell[c].id).filter(|&id| id != o.a.id && id != o.b.id).collect();
                    let mut fixed: JsSet<u32> = JsSet::default();
                    fixed.insert(m.id);
                    let band = self.gap_corridor(o.a, o.b);
                    let mut r = self.route_line(&[o.a, m, o.b], Some(band), &RouteLineOpts { clear: Some(&clear), fixed: Some(&fixed), ..Default::default() });
                    if r.path.is_none() {
                        r = self.route_line(&[o.a, m, o.b], None, &RouteLineOpts { clear: Some(&clear), fixed: Some(&fixed), ..Default::default() });
                    }
                    let mut g = std::mem::replace(&mut self.world.rail_graph, held);
                    let Some(p) = r.path else { continue };
                    let stop_ids: Vec<u32> = self.stops_on(&p).iter().map(|x| x.id).collect();
                    if stop_ids.len() != 3 || stop_ids[1] != m.id {
                        continue;
                    }
                    let stretch_m = self.path_meters(&line_path[o.ia..=o.ib]);
                    if self.path_meters(&p) > SEAT_CALL_SHARE * stretch_m {
                        continue;
                    }
                    // Beside the stretch, the ring it closes is no shorter than any ring may be.
                    if o.beside && self.path_meters(&p) + stretch_m < rules.min_ring_km * 1000.0 {
                        continue;
                    }
                    let im = p.iter().position(|&c| c == m.cell_id).map_or(-1, |i| i as i64);
                    if im <= 0 || im >= p.len() as i64 - 1 {
                        continue;
                    }
                    let im = im as usize;
                    if dot(self.dir_of(m.cell_id, p[im - 1]), self.dir_of(m.cell_id, p[im + 1])) > carry {
                        continue;
                    }
                    let forward: Vec<u32> = if p[0] == o.a.cell_id { p } else { p.into_iter().rev().collect() };
                    if o.beside {
                        self.push_line_path(forward.clone(), RailLineKind::Late, false, self.world.land_comp[m.cell_id as usize], Some(m.id), None);
                    } else {
                        let mut np: Vec<u32> = before[..before.len() - 1].to_vec();
                        np.extend_from_slice(&forward);
                        np.extend_from_slice(&after[1..]);
                        self.route_line.line_paths[o.li].path = np;
                    }
                    g.add_path(&forward);
                    g.mark_station(m.cell_id);
                    g.settle_axis(m.cell_id);
                    self.world.rail_graph = g;
                    self.world.stations.insert(m.id);
                    on_lines.insert(m.cell_id);
                    if !o.beside {
                        self.report.report.seat_calls.get_or_insert_with(Vec::new).push(SeatCall { seat_id: m.id, station_ids: vec![o.a.id, m.id, o.b.id] });
                    }
                    break;
                }
            }
        }
        // ---- Straight track: with the network and its stations laid out, each line is pulled tight
        // against every other line as it stands, keeping every station's layout.
        self.through_running.station_cells_all = Default::default();
    }
}
