//! Lines laid again where a better way opened once the network stood: where two lines meet at a
//! station in a turn no train runs on through, one is cut back and a straight line laid on.

use std::f64::consts::PI;

use rustc_hash::{FxHashMap, FxHashSet};

use crate::core::Settlement;
use crate::gen::rail::graph::PlanarRailGraphState;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_calls::sort_by_then_id;
use crate::gen::rail::plan_route_line::{CrossingTangent, RouteLineOpts};
use crate::gen::rail::report::{RailLineKind, SkippedLine};
use crate::gen::rail::rules::{COS_MAX_STATION, RAIL_PLAN_RULES};
use crate::gen::rail::services_rules::THROUGH_RUNNING_MAX_TURN_DEG;
use crate::math::dot;

/// The relay stage's state.
#[derive(Default)]
pub struct PlanRelay {
    /// Branches laid again (by `LinePath::uid`, filled by planTidy): they keep the station they were laid to.
    pub reattached: FxHashSet<u32>,
}

/// A sharp meeting at station `j`: line `line_p` ends there from `a_cell`; line `other` leaves it for `c_cell`.
struct Meeting {
    j: u32,
    line_p: usize,
    a_cell: u32,
    other: usize,
    c_cell: u32,
}

/// One of the straight ways tried: through `stops`, on from `before` through `start`.
struct Try {
    start: u32,
    before: u32,
    stops: Vec<u32>,
}

/// Whether `full` runs over a cell twice.
fn has_dup(full: &[u32]) -> bool {
    let mut seen: FxHashSet<u32> = FxHashSet::default();
    full.iter().any(|&c| !seen.insert(c))
}

/// The cells of `pieces` joined, from `first`.
fn joined(first: u32, pieces: &[Vec<u32>]) -> Vec<u32> {
    let mut full = vec![first];
    for r in pieces {
        full.extend_from_slice(&r[1..]);
    }
    full
}

impl<'a> Plan<'a> {
    /// The network with line `skip` replaced by `cut_path`, with the station layouts as they stand.
    fn graph_without(&self, skip: usize, cut_path: &[u32]) -> PlanarRailGraphState<'a> {
        let mut g = self.new_rail_graph();
        for r in self.args.existing_pinned_rail_routes {
            g.add_path(&r.cell_path);
        }
        for (k, l) in self.route_line.line_paths.iter().enumerate() {
            let path: &[u32] = if k == skip { cut_path } else { &l.path };
            if path.len() >= 2 {
                self.add_line_to(&mut g, path);
            }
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

    /// The nearest station straight ahead of `from` heading `dir` (within `cone_cos`), other than `skip`.
    fn ahead_of(&self, land: i32, cone_cos: f64, from: u32, dir: [f64; 2], skip: &[u32]) -> Option<u32> {
        let sf = self.world.settlement_by_cell[&from];
        let mut list: Vec<&'a Settlement> = self
            .on_land_stations(land)
            .into_iter()
            .filter(|t| {
                !skip.contains(&t.cell_id)
                    && t.cell_id != from
                    && self.world.dist(sf, t) < RAIL_PLAN_RULES.far_km * 1000.0
                    && dot(dir, self.world.dir_of(from, t.cell_id)) >= cone_cos
            })
            .collect();
        sort_by_then_id(&mut list, |x| self.world.dist(sf, x));
        list.first().map(|t| t.cell_id)
    }

    /// Straight through each sharp meeting at a station that is no interchange.
    pub fn plan_relay(&mut self) {
        let mut ends_at: FxHashMap<u32, Vec<(usize, u32)>> = FxHashMap::default();
        for li in 0..self.route_line.line_paths.len() {
            let st = self.stations_of_path(&self.route_line.line_paths[li].path);
            if st.len() >= 2 {
                ends_at.entry(st[0]).or_default().push((li, st[1]));
                ends_at.entry(st[st.len() - 1]).or_default().push((li, st[st.len() - 2]));
            }
        }
        let mut js: Vec<u32> = ends_at.keys().copied().collect();
        js.sort_unstable();
        for j in js {
            // A capital or other major place is where lines meet and passengers change: its legs stay.
            if !self.is_interchange_cell(j) {
                self.straighten_meetings_at(j, &ends_at[&j]);
            }
        }
        self.relay = PlanRelay::default();
    }

    /// Tries each pair of line ends at `j` (line, station beside `j`) until one is straightened.
    fn straighten_meetings_at(&mut self, j: u32, list: &[(usize, u32)]) {
        for (p, &(line_p, a_cell)) in list.iter().enumerate() {
            for (q, &(other, c_cell)) in list.iter().enumerate() {
                if p != q && line_p != other && self.straighten_meeting(&Meeting { j, line_p, a_cell, other, c_cell }) {
                    return;
                }
            }
        }
    }

    /// Where the meeting turns more than a train carries on through: line p cut back to A, and a
    /// straight line laid on through A or J, if one keeps the rules.
    fn straighten_meeting(&mut self, m: &Meeting) -> bool {
        let (j, a_cell, c_cell) = (m.j, m.a_cell, m.c_cell);
        if self.gaps.home_lines.contains(&self.route_line.line_paths[m.line_p].uid) {
            return false;
        }
        // A turn no train carries on through (over the through-running limit).
        if a_cell == c_cell || dot(self.world.dir_of(a_cell, j), self.world.dir_of(j, c_cell)) >= f64::cos((THROUGH_RUNNING_MAX_TURN_DEG * PI) / 180.0) {
            return false;
        }
        // The leg A–J is the end of line p: taken up, line p ends at A, which it runs on through.
        let line_path = &self.route_line.line_paths[m.line_p].path;
        let st = self.stations_of_path(line_path);
        if st.len() < 3 {
            return false;
        }
        let at_start = st[0] == j;
        let i_a = line_path.iter().position(|&c| c == a_cell);
        let cut: Vec<u32> = if at_start { line_path[i_a.unwrap_or(0)..].to_vec() } else { line_path[..i_a.map_or(0, |i| i + 1)].to_vec() };
        let before_a = if at_start { cut[1] } else { cut[cut.len() - 2] };
        let mut g = self.graph_without(m.line_p, &cut);
        let land = self.world.land_comp[a_cell as usize];
        for tr in self.relay_tries(m, before_a, &g, land) {
            let Some(path) = self.straight_way(m, &tr, &mut g, land) else { continue };
            if self.ends_crowding(&path) {
                continue;
            }
            self.lay_relay(m.line_p, cut, path, land);
            return true;
        }
        false
    }

    /// The straight ways tried: on from A past C (and the station beyond), or on from J ahead.
    fn relay_tries(&self, m: &Meeting, before_a: u32, g: &PlanarRailGraphState<'a>, land: i32) -> Vec<Try> {
        let (j, a_cell, c_cell) = (m.j, m.a_cell, m.c_cell);
        let cone_cos = f64::cos((RAIL_PLAN_RULES.stop_short_cone_deg * PI) / 180.0);
        let mut tries: Vec<Try> = Vec::new();
        if dot(self.world.dir_of(a_cell, j), self.world.dir_of(j, c_cell)) < 0.0 {
            if let Some(beyond) = self.ahead_of(land, cone_cos, c_cell, self.world.dir_of(a_cell, c_cell), &[j, a_cell]) {
                tries.push(Try { start: a_cell, before: before_a, stops: vec![a_cell, c_cell, beyond] });
            }
            tries.push(Try { start: a_cell, before: before_a, stops: vec![a_cell, c_cell] });
        }
        // Cutting line p back to A leaves A as a line end if the replacement starts at j instead of A.
        let a_ok_as_end =
            self.is_line_end(self.world.settlement_by_cell[&a_cell]) || g.node_neighbors.get(&a_cell).map_or(0, |n| n.len()) >= 2;
        let lq = &self.route_line.line_paths[m.other].path;
        let ij = lq.iter().position(|&c| c == j).expect("the other line runs through j");
        let before_j = lq[if ij == 0 { 1 } else { ij - 1 }];
        let t1 = if a_ok_as_end { self.ahead_of(land, cone_cos, j, self.world.dir_of(c_cell, j), &[a_cell, c_cell]) } else { None };
        if let Some(t1) = t1 {
            if let Some(t2) = self.ahead_of(land, cone_cos, t1, self.world.dir_of(j, t1), &[a_cell, c_cell, j]) {
                tries.push(Try { start: j, before: before_j, stops: vec![j, t1, t2] });
            }
            tries.push(Try { start: j, before: before_j, stops: vec![j, t1] });
        }
        tries
    }

    /// The straight line of `tr`, a town it passes made a call, if it keeps the rules; else reported skipped.
    fn straight_way(&mut self, m: &Meeting, tr: &Try, g: &mut PlanarRailGraphState<'a>, land: i32) -> Option<Vec<u32>> {
        let mut stops = tr.stops.clone();
        let mut last_why = "no straight run".to_string();
        for _ in 0..8 {
            let Some((pieces, blocked)) = self.raster_pieces(&stops) else { break };
            if let Some(b) = blocked {
                self.insert_call(&mut stops, tr.start, b);
                continue;
            }
            match self.straight_run(tr, &stops, pieces, g, land) {
                Ok(path) => return Some(path),
                Err(why) => {
                    last_why = why.unwrap_or(last_why);
                    break;
                }
            }
        }
        let names: Vec<&str> = stops.iter().map(|c| self.world.settlement_by_cell[c].name.as_str()).collect();
        let why = format!("straight through {}: {}: {}", self.world.settlement_by_cell[&m.j].name, names.join("–"), last_why);
        self.report.skipped.push(SkippedLine { target_id: self.world.settlement_by_cell[&m.c_cell].id, why, score: 0.0 });
        None
    }

    /// The straight cell lines between consecutive stops, up to the first that passes a town not
    /// yet a station (returned with it); None where one is no chain of cells.
    fn raster_pieces(&mut self, stops: &[u32]) -> Option<(Vec<Vec<u32>>, Option<u32>)> {
        let mut pieces: Vec<Vec<u32>> = Vec::new();
        for k in 0..stops.len().saturating_sub(1) {
            let r = self.raster_line(stops[k], stops[k + 1])?;
            let blocked = self.town_passed(&r, stops);
            pieces.push(r);
            if blocked.is_some() {
                return Some((pieces, blocked));
            }
        }
        Some((pieces, None))
    }

    /// The first town (not yet a station) the straight run `r` passes through or beside.
    fn town_passed(&self, r: &[u32], stops: &[u32]) -> Option<u32> {
        let mesh = &self.args.state.mesh;
        let all = &self.through_running.station_cells_all;
        let is_town = |c: &u32| self.world.settlement_cells.contains(c) && !all.contains(c);
        for &ri in r.iter().take(r.len().saturating_sub(1)).skip(1) {
            if is_town(&ri) {
                return Some(ri);
            }
            let around = &mesh.cell_neighbor_ids[mesh.cell_neighbor_offsets[ri as usize] as usize..mesh.cell_neighbor_offsets[ri as usize + 1] as usize];
            if let Some(&nb) = around.iter().find(|nb| is_town(nb) && !stops.contains(nb)) {
                return Some(nb);
            }
        }
        None
    }

    /// Inserts town `b` between the stops either side of it, by distance along the way from `start`.
    fn insert_call(&self, stops: &mut Vec<u32>, start: u32, b: u32) {
        let last = stops[stops.len() - 1];
        let along = |c: u32| dot(self.world.dir_of(start, c), self.world.dir_of(start, last)) * self.world.cell_meters(start, c);
        let ab = along(b);
        let idx = stops.iter().enumerate().position(|(k, &x)| k > 0 && along(x) > ab).unwrap_or(stops.len() - 1);
        stops.insert(idx, b);
    }

    /// The straight run through `stops` from `pieces`, each piece held to the rules; `Err(None)`
    /// where the straight cells run over themselves, else `Err(why)`.
    fn straight_run(
        &mut self,
        tr: &Try,
        stops: &[u32],
        mut pieces: Vec<Vec<u32>>,
        g: &mut PlanarRailGraphState<'a>,
        land: i32,
    ) -> Result<Vec<u32>, Option<String>> {
        if has_dup(&joined(stops[0], &pieces)) {
            return Err(None);
        }
        // The line's calls are its stations (a town beside it is a call, not an obstacle).
        let added: Vec<u32> = stops.iter().copied().filter(|c| !self.through_running.station_cells_all.contains(c)).collect();
        self.through_running.station_cells_all.extend(added.iter().copied());
        let mut why = self.fit_pieces(stops, &mut pieces, land, g);
        let full = joined(stops[0], &pieces);
        if why.is_empty() && has_dup(&full) {
            why = "runs over itself".to_string();
        }
        if why.is_empty() {
            why = self.turns_why(tr, &full);
        }
        if why.is_empty() {
            return Ok(full);
        }
        for c in &added {
            self.through_running.station_cells_all.remove(c);
        }
        Err(Some(why))
    }

    /// Each piece kept where it holds to the rules, else replaced by the planner's own route for
    /// it; empty when all hold, else why the first that cannot does not.
    fn fit_pieces(&mut self, stops: &[u32], pieces: &mut [Vec<u32>], land: i32, g: &mut PlanarRailGraphState<'a>) -> String {
        // (`pieceOk` only reads `own`: it stays empty.)
        let own: FxHashSet<u32> = FxHashSet::default();
        for k in 0..pieces.len() {
            let r = pieces[k].clone();
            if self.piece_ok(&r, &own, land, g) {
                continue;
            }
            let a = self.world.settlement_by_cell[&stops[k]];
            let b = self.world.settlement_by_cell[&stops[k + 1]];
            // Reshaping lines already laid: the piece is new track of its own, not a junction.
            self.legs.junctions_allowed = false;
            let alt = self.route_line_banded(&[a, b], &RouteLineOpts::default()).path;
            self.legs.junctions_allowed = true;
            if let Some(alt) = alt {
                if self.piece_ok(&alt, &own, land, g) {
                    pieces[k] = alt;
                    continue;
                }
            }
            self.piece_ok(&r, &own, land, g);
            return format!("piece {}–{}: {}", a.name, b.name, self.piece_why(&r, &own, land, g));
        }
        String::new()
    }

    /// Empty when `full` runs straight on from `tr.before` through its start and every call, else where it turns.
    fn turns_why(&self, tr: &Try, full: &[u32]) -> String {
        let turn_cos = *COS_MAX_STATION;
        if dot(self.world.dir_of(tr.before, tr.start), self.world.dir_of(tr.start, full[1])) < turn_cos {
            return format!("turns at {}", self.world.settlement_by_cell[&tr.start].name);
        }
        let st = self.stations_of_path(full);
        for &c in st.iter().take(st.len().saturating_sub(1)).skip(1) {
            let vc = full.iter().position(|&x| x == c).unwrap();
            if dot(self.world.dir_of(full[vc - 1], c), self.world.dir_of(c, full[vc + 1])) < turn_cos {
                return format!("turns at {}", self.world.settlement_by_cell[&c].name);
            }
        }
        String::new()
    }

    /// Line `line_p` cut back to `cut`, and `path` laid as a main line of its own.
    fn lay_relay(&mut self, line_p: usize, cut: Vec<u32>, path: Vec<u32>, land: i32) {
        let st = self.stations_of_path(&path);
        self.route_line.line_paths[line_p].path = cut;
        self.through_running.station_cells_all.extend(st.iter().copied());
        self.push_line_path(path, RailLineKind::Main, false, land, None, None);
        // A station the line crosses: its tracks leave along the line, not the station's axis.
        for k in 1..st.len().saturating_sub(1) {
            let c = st[k];
            let (d1, d0) = (self.world.dir_of(c, st[k + 1]), self.world.dir_of(c, st[k - 1]));
            let e = self.route_line.crossing_tangent.entry(c).or_default();
            e.push(CrossingTangent { far: st[k + 1], dir: d1 });
            e.push(CrossingTangent { far: st[k - 1], dir: d0 });
        }
    }
}
