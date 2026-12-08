//! Port of packages/generator/src/rail/plan-relay.ts.
//!
//! Lines laid again where a better way opened once the network stood.

use std::f64::consts::PI;
use std::marker::PhantomData;

use rustc_hash::{FxHashMap, FxHashSet};

use crate::core::Settlement;
use crate::gen::det_math::det_cos;
use crate::gen::rail::graph::PlanarRailGraphState;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_legs::dot;
use crate::gen::rail::plan_route_line::{CrossingTangent, RouteLineOpts};
use crate::gen::rail::plan_world::pair_key_of;
use crate::gen::rail::report::{RailLineKind, SkippedLine};
use crate::gen::rail::rules::{COS_MAX_STATION, RAIL_PLAN_RULES};
use crate::gen::rail::services_rules::THROUGH_RUNNING_MAX_TURN_DEG;

/// `planRelay`'s part: `{ reattached }`.
#[derive(Default)]
pub struct PlanRelay<'a> {
    /// Branches laid again (by `LinePath::uid`, filled by planTidy): they keep the station they were laid to.
    pub reattached: FxHashSet<u32>,
    _p: PhantomData<&'a ()>,
}

/// One of the straight ways tried.
struct Try {
    start: u32,
    before: u32,
    stops: Vec<u32>,
}

impl<'a> Plan<'a> {
    /// `graphWithout(skip, cutPath)`: the network with line `skip` replaced by `cut_path`.
    fn graph_without(&self, skip: usize, cut_path: Option<&[u32]>) -> PlanarRailGraphState<'a> {
        let mut g = self.new_rail_graph();
        for r in self.args.existing_pinned_rail_routes {
            g.add_path(&r.cell_path);
        }
        for (k, l) in self.route_line.line_paths.iter().enumerate() {
            let path: Option<&[u32]> = if k == skip { cut_path } else { Some(&l.path) };
            let Some(path) = path else { continue };
            if path.len() < 2 {
                continue;
            }
            for &c in path {
                if self.world.settlement_cells.contains(&c) {
                    g.mark_station(c);
                }
            }
            g.add_path(path);
        }
        let now = &self.world.rail_graph;
        for (&cell, &axis) in &now.station_axis {
            g.station_axis.insert(cell, axis);
        }
        for &cell in &now.head_on {
            g.head_on.insert(cell);
        }
        g.start_cos = now.start_cos;
        g
    }

    fn stations_of_path(&self, path: &[u32]) -> Vec<u32> {
        path.iter().copied().filter(|c| self.world.settlement_cells.contains(c)).collect()
    }

    /// `aheadOf(from, dir, skip)`: the nearest station straight ahead of `from` heading `dir`, other than `skip`.
    fn ahead_of(&self, land: i32, cone_cos: f64, from: u32, dir: [f64; 2], skip: &[u32]) -> Option<u32> {
        let sf = self.world.settlement_by_cell[&from];
        let mut list: Vec<&'a Settlement> = self
            .on_land_stations(land)
            .into_iter()
            .filter(|t| {
                !skip.contains(&t.cell_id)
                    && t.cell_id != from
                    && self.world.dist(sf, t) < RAIL_PLAN_RULES.far_km * 1000.0
                    && dot(dir, self.dir_of(from, t.cell_id)) >= cone_cos
            })
            .collect();
        fmg_js::sort::sort_by(&mut list, |x, y| {
            let d = self.world.dist(sf, x) - self.world.dist(sf, y);
            if fmg_js::truthy(d) {
                d
            } else {
                x.id as f64 - y.id as f64
            }
        });
        list.first().map(|t| t.cell_id)
    }

    /// `planRelay(...)`.
    pub fn plan_relay(&mut self) {
        let rules = &RAIL_PLAN_RULES;
        let state = self.args.state;
        let mesh = &state.mesh;
        // ---- Straight through a sharp meeting.
        {
            let mut ends_at: FxHashMap<u32, Vec<(usize, u32)>> = FxHashMap::default();
            for li in 0..self.route_line.line_paths.len() {
                let st = self.stations_of_path(&self.route_line.line_paths[li].path);
                if st.len() < 2 {
                    continue;
                }
                ends_at.entry(st[0]).or_default().push((li, st[1]));
                ends_at.entry(st[st.len() - 1]).or_default().push((li, st[st.len() - 2]));
            }
            let cone_cos = det_cos((rules.stop_short_cone_deg * PI) / 180.0);
            let turn_cos = *COS_MAX_STATION;
            let mut js: Vec<u32> = ends_at.keys().copied().collect();
            fmg_js::sort::v8_sort_copy(&mut js, |x, y| x as f64 - y as f64);
            for j in js {
                let list = ends_at[&j].clone();
                // A capital or other major place is where lines meet and passengers change: its legs stay.
                if self.is_interchange_cell(j) {
                    continue;
                }
                let mut done = false;
                let mut p = 0;
                while p < list.len() && !done {
                    let mut q = 0;
                    while q < list.len() && !done {
                        let (pi, qi) = (p, q);
                        q += 1;
                        if pi == qi || list[pi].0 == list[qi].0 {
                            continue;
                        }
                        let line_p = list[pi].0;
                        if self.gaps.home_lines.contains(&self.route_line.line_paths[line_p].uid) {
                            continue;
                        }
                        let a_cell = list[pi].1;
                        let c_cell = list[qi].1;
                        // A turn no train carries on through (over the through-running limit).
                        if a_cell == c_cell
                            || dot(self.dir_of(a_cell, j), self.dir_of(j, c_cell)) >= det_cos((THROUGH_RUNNING_MAX_TURN_DEG * PI) / 180.0)
                        {
                            continue;
                        }
                        // The leg A–J is the end of line p: taken up, line p ends at A, which it runs on through.
                        let line_path = self.route_line.line_paths[line_p].path.clone();
                        let st = self.stations_of_path(&line_path);
                        if st.len() < 3 {
                            continue;
                        }
                        let at_start = st[0] == j;
                        let i_a = line_path.iter().position(|&c| c == a_cell).map_or(-1, |i| i as i64);
                        let cut: Vec<u32> = if at_start {
                            line_path[i_a.max(0) as usize..].to_vec()
                        } else {
                            line_path[..(i_a + 1) as usize].to_vec()
                        };
                        let before_a = if at_start { cut[1] } else { cut[cut.len() - 2] };
                        let mut g = self.graph_without(line_p, Some(&cut));
                        let land = self.world.land_comp[a_cell as usize];
                        // Two straight ways.
                        let mut tries: Vec<Try> = Vec::new();
                        if dot(self.dir_of(a_cell, j), self.dir_of(j, c_cell)) < 0.0 {
                            let beyond = self.ahead_of(land, cone_cos, c_cell, self.dir_of(a_cell, c_cell), &[j, a_cell]);
                            if let Some(beyond) = beyond {
                                tries.push(Try { start: a_cell, before: before_a, stops: vec![a_cell, c_cell, beyond] });
                            }
                            tries.push(Try { start: a_cell, before: before_a, stops: vec![a_cell, c_cell] });
                        }
                        {
                            // Cutting line p back to A leaves A as a line end if the replacement starts at j instead of A.
                            let a_ok_as_end = self.is_line_end(self.world.settlement_by_cell[&a_cell])
                                || g.node_neighbors.get(&a_cell).map_or(0, |n| n.len()) >= 2;
                            let lq = &self.route_line.line_paths[list[qi].0].path;
                            let ij = lq.iter().position(|&c| c == j).map_or(-1, |i| i as i64);
                            let before_j = lq[if ij == 0 { 1 } else { (ij - 1) as usize }];
                            let t1 = if a_ok_as_end { self.ahead_of(land, cone_cos, j, self.dir_of(c_cell, j), &[a_cell, c_cell]) } else { None };
                            if let Some(t1) = t1 {
                                let t2 = self.ahead_of(land, cone_cos, t1, self.dir_of(j, t1), &[a_cell, c_cell, j]);
                                if let Some(t2) = t2 {
                                    tries.push(Try { start: j, before: before_j, stops: vec![j, t1, t2] });
                                }
                                tries.push(Try { start: j, before: before_j, stops: vec![j, t1] });
                            }
                        }
                        for tr in tries {
                            let (start, before) = (tr.start, tr.before);
                            let mut stops = tr.stops.clone();
                            let mut path: Option<Vec<u32>> = None;
                            let mut last_why = "no straight run".to_string();
                            let mut guard = 0;
                            while guard < 8 && path.is_none() {
                                guard += 1;
                                let mut pieces: Vec<Vec<u32>> = Vec::new();
                                let mut blocked: Option<u32> = None;
                                let mut failed = false;
                                let mut k = 0;
                                while k + 1 < stops.len() && !failed && blocked.is_none() {
                                    let Some(r) = self.raster_line(stops[k], stops[k + 1], 0.0) else {
                                        failed = true;
                                        break;
                                    };
                                    // A town the straight run passes through or beside becomes a call.
                                    let mut i = 1;
                                    while i + 1 < r.len() && blocked.is_none() {
                                        let ri = r[i];
                                        let all = &self.through_running.station_cells_all;
                                        if self.world.settlement_cells.contains(&ri) && !all.contains(&ri) {
                                            blocked = Some(ri);
                                        }
                                        let mut he = mesh.cell_neighbor_offsets[ri as usize];
                                        while he < mesh.cell_neighbor_offsets[ri as usize + 1] && blocked.is_none() {
                                            let nb = mesh.cell_neighbor_ids[he as usize];
                                            if self.world.settlement_cells.contains(&nb) && !all.contains(&nb) && !stops.contains(&nb) {
                                                blocked = Some(nb);
                                            }
                                            he += 1;
                                        }
                                        i += 1;
                                    }
                                    pieces.push(r);
                                    k += 1;
                                }
                                if failed {
                                    break;
                                }
                                if let Some(b) = blocked {
                                    // Insert the town between the stops either side of it, by distance along A→end.
                                    let last = stops[stops.len() - 1];
                                    let along = |c: u32| dot(self.dir_of(start, c), self.dir_of(start, last)) * self.cell_meters(start, c);
                                    let ab = along(b);
                                    let at = stops.iter().enumerate().position(|(k, &x)| k > 0 && along(x) > ab);
                                    let idx = at.unwrap_or(stops.len() - 1);
                                    stops.insert(idx, b);
                                    continue;
                                }
                                let mut full = vec![stops[0]];
                                for r in &pieces {
                                    full.extend_from_slice(&r[1..]);
                                }
                                if has_dup(&full) {
                                    break;
                                }
                                let own: FxHashSet<u32> = FxHashSet::default();
                                let mut why = String::new();
                                // The line's calls are its stations (a town beside it is a call, not an obstacle).
                                let added: Vec<u32> =
                                    stops.iter().copied().filter(|c| !self.through_running.station_cells_all.contains(c)).collect();
                                for &c in &added {
                                    self.through_running.station_cells_all.insert(c);
                                }
                                for k in 0..pieces.len() {
                                    if !why.is_empty() {
                                        continue;
                                    }
                                    // (`pieceOk` only reads `own`: it stays empty, and `own0` with it.)
                                    let own0 = own.clone();
                                    let r = pieces[k].clone();
                                    if self.piece_ok(&r, &own, land, &mut g) {
                                        continue;
                                    }
                                    // The straight cells collide: the planner's own route for the piece, held to the same rules.
                                    let a = self.world.settlement_by_cell[&stops[k]];
                                    let b = self.world.settlement_by_cell[&stops[k + 1]];
                                    // Reshaping lines already laid: the piece is new track of its own, not a junction.
                                    self.legs.junctions_allowed = false;
                                    let band = self.gap_corridor(a, b);
                                    let mut alt = self.route_line(&[a, b], Some(band), &RouteLineOpts::default()).path;
                                    if alt.is_none() {
                                        alt = self.route_line(&[a, b], None, &RouteLineOpts::default()).path;
                                    }
                                    self.legs.junctions_allowed = true;
                                    if let Some(alt) = alt {
                                        if self.piece_ok(&alt, &own, land, &mut g) {
                                            pieces[k] = alt;
                                            continue;
                                        }
                                    }
                                    self.piece_ok(&r, &own, land, &mut g);
                                    why = format!("piece {}–{}: {}", a.name, b.name, self.piece_why(&r, &own0, land, &mut g));
                                }
                                if why.is_empty() {
                                    full.truncate(1);
                                    for r in &pieces {
                                        full.extend_from_slice(&r[1..]);
                                    }
                                    if has_dup(&full) {
                                        why = "runs over itself".to_string();
                                    }
                                }
                                // Straight on from line p through A, and straight through every call and crossing.
                                let st2 = self.stations_of_path(&full);
                                let via = |c: u32| full.iter().position(|&x| x == c).unwrap();
                                if why.is_empty() && dot(self.dir_of(before, start), self.dir_of(start, full[1])) < turn_cos {
                                    why = format!("turns at {}", self.world.settlement_by_cell[&start].name);
                                }
                                let mut k = 1;
                                while why.is_empty() && k + 1 < st2.len() {
                                    let c = st2[k];
                                    let vc = via(c);
                                    if dot(self.dir_of(full[vc - 1], c), self.dir_of(c, full[vc + 1])) < turn_cos {
                                        why = format!("turns at {}", self.world.settlement_by_cell[&c].name);
                                    }
                                    k += 1;
                                }
                                if why.is_empty() {
                                    path = Some(full);
                                } else {
                                    for c in &added {
                                        self.through_running.station_cells_all.remove(c);
                                    }
                                    last_why = why;
                                    break;
                                }
                            }
                            let Some(path) = path else {
                                let names: Vec<&str> = stops.iter().map(|c| self.world.settlement_by_cell[c].name.as_str()).collect();
                                self.report.report.skipped.push(SkippedLine {
                                    target_id: self.world.settlement_by_cell[&c_cell].id,
                                    why: format!("straight through {}: {}: {}", self.world.settlement_by_cell[&j].name, names.join("–"), last_why),
                                    score: 0.0,
                                });
                                continue;
                            };
                            let st3 = self.stations_of_path(&path);
                            if st3.len() >= 2 {
                                let k = pair_key_of(self.world.settlement_by_cell[&st3[0]].id, self.world.settlement_by_cell[&st3[st3.len() - 1]].id);
                                if self.args.crowding_lines.contains(&k) {
                                    continue;
                                }
                            }
                            self.route_line.line_paths[line_p].path = cut.clone();
                            for &c in &path {
                                if self.world.settlement_cells.contains(&c) {
                                    self.through_running.station_cells_all.insert(c);
                                }
                            }
                            self.push_line_path(path, RailLineKind::Main, false, land, None, None);
                            // A station the line crosses: its tracks leave along the line, not the station's axis.
                            for k in 1..st3.len().saturating_sub(1) {
                                let c = st3[k];
                                let d1 = self.dir_of(c, st3[k + 1]);
                                let d0 = self.dir_of(c, st3[k - 1]);
                                let e = self.route_line.crossing_tangent.entry(c).or_default();
                                e.push(CrossingTangent { far: st3[k + 1], dir: d1 });
                                e.push(CrossingTangent { far: st3[k - 1], dir: d0 });
                            }
                            done = true;
                            break;
                        }
                    }
                    p += 1;
                }
            }
        }
        self.relay = PlanRelay::default();
    }
}

/// `new Set(full).size !== full.length`.
fn has_dup(full: &[u32]) -> bool {
    let mut seen: FxHashSet<u32> = FxHashSet::default();
    full.iter().any(|&c| !seen.insert(c))
}
