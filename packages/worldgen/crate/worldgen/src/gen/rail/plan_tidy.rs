//! Tidying the network: dead-end branches that jog moved to a better station, and seats a
//! stretch passes called at (plan_seat_calls.rs).

use rustc_hash::FxHashSet;
use std::collections::BTreeMap;

use crate::core::Settlement;
use crate::gen::rail::dry_land::unit_vec;
use crate::gen::rail::graph::PlanarRailGraphState;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_calls::nearer_first;
use crate::gen::rail::plan_route_line::RouteLineOpts;
use crate::gen::rail::plan_world::pair_key_of;
use crate::gen::rail::replan_state::LateBan;
use crate::gen::rail::report::{MovedBranch, RailLineKind};
use crate::gen::rail::rules::{BRANCH_REATTACH_SHARE, COS_LINE_CARRY_ON, DEG_TO_RAD, RAIL_PLAN_RULES};
use crate::math::dot;

/// A dead-end branch from station `j_cell` out to `t_cell`, the end of line `li`.
struct Jog {
    t_cell: u32,
    j_cell: u32,
    li: usize,
    /// Whether the line runs out to the dead end.
    fwd: bool,
    /// The line, run out to the dead end.
    p0: Vec<u32>,
    /// The line up to J.
    rest: Vec<u32>,
    old_meters: f64,
    kind: RailLineKind,
    seat: Option<u32>,
    land: i32,
}

impl<'a> Plan<'a> {
    /// Moves jogging branches and calls at passed seats, then clears the station cells read while doing so.
    pub fn plan_tidy(&mut self) {
        let pinned: Vec<&'a [u32]> = self.args.existing_pinned_rail_routes.iter().map(|r| &r.cell_path[..]).collect();
        self.move_jogging_branches(&pinned);
        self.call_at_passed_seats(&pinned);
        // Straight track: with the network and its stations laid out, each line is pulled tight
        // against every other line as it stands, keeping every station's layout.
        self.through_running.station_cells_all = Default::default();
    }

    /// Station cells joined by one stretch, from the lines and the pinned routes as they stand: each
    /// station cell's neighbours.
    fn stretches_now(&self) -> BTreeMap<u32, Vec<u32>> {
        let mut nb: BTreeMap<u32, Vec<u32>> = BTreeMap::new();
        let mut join = |a: u32, b: u32| {
            let list = nb.entry(a).or_default();
            if !list.contains(&b) {
                list.push(b);
            }
        };
        let pinned = self.args.existing_pinned_rail_routes.iter().map(|r| &r.cell_path[..]);
        for p in pinned.chain(self.route_line.line_paths.iter().map(|l| &l.path[..])) {
            let st = self.stations_of_path(p);
            for k in 1..st.len() {
                if st[k] != st[k - 1] {
                    join(st[k - 1], st[k]);
                    join(st[k], st[k - 1]);
                }
            }
        }
        nb
    }

    /// The unit bearing from station cell `from` to station cell `to`.
    fn tidy_bearing(&self, from: u32, to: u32) -> [f64; 2] {
        let a = self.world.settlement_by_cell[&from];
        let b = self.world.settlement_by_cell[&to];
        unit_vec((b.lon - a.lon) * f64::cos(a.lat * DEG_TO_RAD), b.lat - a.lat)
    }

    /// Whether a track from `at` towards `to` carries straight on from one of `others` there.
    fn carries_on(&self, at: u32, to: u32, others: &[u32]) -> bool {
        others.iter().any(|&o| o != to && -dot(self.tidy_bearing(at, o), self.tidy_bearing(at, to)) >= *COS_LINE_CARRY_ON)
    }

    /// Copies the station layouts of the rail graph into `g` (axes but `skip_axis`, pinned tangents, head-on termini, start cos).
    pub(crate) fn copy_layouts_into(&self, g: &mut PlanarRailGraphState<'a>, skip_axis: &[u32]) {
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

    /// A dead-end stretch hung off a station with two tracks, at an angle that carries straight on
    /// from neither, is laid again from its dead end to a station near it where it does carry
    /// straight on. One branch a round, each at most once.
    fn move_jogging_branches(&mut self, pinned: &[&'a [u32]]) {
        let mut tried: FxHashSet<u32> = FxHashSet::default();
        for _round in 0..64 {
            let nb = self.stretches_now();
            let mut ends = nb.iter().filter(|(_, s)| s.len() == 1).map(|(&t, _)| t);
            if !ends.any(|t| self.move_branch(t, &nb, &mut tried, pinned)) {
                break;
            }
        }
    }

    /// Moves the branch ending at `t_cell`, if it jogs and a better station takes it.
    fn move_branch(&mut self, t_cell: u32, nb: &BTreeMap<u32, Vec<u32>>, tried: &mut FxHashSet<u32>, pinned: &[&'a [u32]]) -> bool {
        let Some(jog) = self.jog_at(t_cell, nb, tried) else { return false };
        // The network without the branch, to route the new one against.
        let mut g = self.new_rail_graph();
        for p in pinned {
            g.add_path(p);
        }
        for (k, l) in self.route_line.line_paths.iter().enumerate() {
            if k != jog.li {
                self.add_line_to(&mut g, &l.path);
            }
        }
        if jog.rest.len() > 1 {
            self.add_line_to(&mut g, &jog.rest);
        }
        self.copy_layouts_into(&mut g, &[jog.j_cell, t_cell]);
        let near = self.reattach_targets(&jog, nb);
        let held = std::mem::replace(&mut self.world.rail_graph, g);
        let found = near.into_iter().find_map(|x| self.reattach_way(&jog, x, nb, pinned));
        let g = std::mem::replace(&mut self.world.rail_graph, held);
        let Some(found) = found else {
            self.spare_graph(g);
            return false;
        };
        self.apply_move(jog, found, g);
        true
    }

    /// The branch ending at `t_cell`, if it jogs off a station that may end a line and was not tried.
    fn jog_at(&self, t_cell: u32, nb: &BTreeMap<u32, Vec<u32>>, tried: &mut FxHashSet<u32>) -> Option<Jog> {
        let j_cell = nb[&t_cell][0];
        let at_j = &nb[&j_cell];
        // Detaching T from a degree-2 station J turns J into a line end: only where J may end a line.
        if at_j.len() != 2 || self.carries_on(j_cell, t_cell, at_j) || !self.is_line_end(self.world.settlement_by_cell[&j_cell]) {
            return None;
        }
        // Each dead end is moved at most once (it never swings back); only a branch one line runs on.
        let lines = &self.route_line.line_paths;
        if !tried.insert(t_cell) || lines.iter().filter(|l| l.path.contains(&t_cell)).count() != 1 {
            return None;
        }
        let li = lines.iter().position(|l| l.path[0] == t_cell || l.path[l.path.len() - 1] == t_cell)?;
        let line = &lines[li];
        let fwd = line.path[line.path.len() - 1] == t_cell;
        let p0: Vec<u32> = if fwd { line.path.clone() } else { line.path.iter().rev().copied().collect() };
        let j_at = p0.iter().rposition(|&c| c == j_cell)?;
        let tail_end = p0.len().saturating_sub(1).max(j_at + 1);
        if p0[j_at + 1..tail_end].iter().any(|c| self.world.settlement_cells.contains(c)) {
            return None;
        }
        let rest: Vec<u32> = p0[..=j_at].to_vec();
        let old_meters = self.world.path_meters(&p0[j_at..]);
        let land = self.world.land_comp[t_cell as usize];
        Some(Jog { t_cell, j_cell, li, fwd, p0, rest, old_meters, kind: line.kind, seat: line.seat, land })
    }

    /// Stations near the dead end, on its land, the branch would carry straight on from, nearest first.
    fn reattach_targets(&self, jog: &Jog, nb: &BTreeMap<u32, Vec<u32>>) -> Vec<&'a Settlement> {
        let t_s = self.world.settlement_by_cell[&jog.t_cell];
        let mut near: Vec<(f64, &'a Settlement)> = Vec::new();
        for (&x, x_nb) in nb {
            if x == jog.t_cell || x == jog.j_cell || self.world.land_comp[x as usize] != jog.land || !self.carries_on(x, jog.t_cell, x_nb) {
                continue;
            }
            // Not to a station a seat's second-pass line or barred main/bulk line was barred from.
            let xs = self.world.settlement_by_cell[&x];
            let banned = &self.args.late_banned;
            if banned.contains(&LateBan::To(t_s.id, xs.id))
                || banned.contains(&LateBan::To(xs.id, t_s.id))
                || self.args.crowding_lines.contains(&pair_key_of(t_s.id, xs.id))
            {
                continue;
            }
            let d = self.world.dist(t_s, xs);
            if d <= BRANCH_REATTACH_SHARE * jog.old_meters {
                near.push((d, xs));
            }
        }
        let tries = RAIL_PLAN_RULES.join_tries as usize;
        if near.len() > tries {
            near.select_nth_unstable_by(tries, nearer_first);
            near.truncate(tries);
        }
        near.sort_unstable_by(nearer_first);
        near.into_iter().map(|(_, x)| x).collect()
    }

    /// The branch laid again from the dead end to `x` (run as the line ran), if it is a branch of
    /// its own that leaves `x` carrying straight on and leaves nothing near far round by rail.
    fn reattach_way(&mut self, jog: &Jog, x: &'a Settlement, nb: &BTreeMap<u32, Vec<u32>>, pinned: &[&'a [u32]]) -> Option<Vec<u32>> {
        let t_s = self.world.settlement_by_cell[&jog.t_cell];
        // It keeps clear of every other station: a branch of its own, not a line through them.
        let clear: Vec<u32> =
            nb.keys().copied().filter(|&c| c != jog.t_cell && c != x.cell_id).map(|c| self.world.settlement_by_cell[&c].id).collect();
        let p = self.route_line_banded(&[t_s, x], &RouteLineOpts { clear: Some(&clear), ..Default::default() }).path?;
        // It calls nowhere on the way, and leaves X carrying straight on.
        if self.world.path_meters(&p) > BRANCH_REATTACH_SHARE * jog.old_meters || p[1..p.len() - 1].iter().any(|c| self.world.settlement_cells.contains(c)) {
            return None;
        }
        let x_cell = p[p.len() - 1];
        let out = self.world.dir_of(x_cell, p[p.len() - 2]);
        let nbs = self.world.rail_graph.node_neighbors.get(&x_cell);
        if !nbs.is_some_and(|nbs| nbs.iter().any(|&o| -dot(self.world.dir_of(x_cell, o), out) >= *COS_LINE_CARRY_ON)) {
            return None;
        }
        // Nothing near the branch's two ends or X left far round by rail that was not before.
        let others: Vec<&[u32]> =
            self.route_line.line_paths.iter().enumerate().filter(|&(k, _)| k != jog.li).map(|(_, l)| l.path.as_slice()).collect();
        let at = [jog.t_cell, jog.j_cell, x_cell];
        let mut before_paths = others.clone();
        before_paths.push(&jog.p0);
        before_paths.extend_from_slice(pinned);
        let before = self.roundabout(&before_paths, &at);
        let mut after_paths = others;
        if jog.rest.len() > 1 {
            after_paths.push(&jog.rest);
        }
        after_paths.push(&p);
        after_paths.extend_from_slice(pinned);
        if self.roundabout(&after_paths, &at).iter().any(|k| !before.contains(k)) {
            return None;
        }
        Some(if jog.fwd { p.into_iter().rev().collect() } else { p })
    }

    /// The line keeps its way to J, and the branch is a line of its own (reported moved).
    fn apply_move(&mut self, jog: Jog, found: Vec<u32>, mut g: PlanarRailGraphState<'a>) {
        let t_cell = jog.t_cell;
        if jog.rest.len() > 1 {
            self.route_line.line_paths[jog.li].path = if jog.fwd { jog.rest } else { jog.rest.into_iter().rev().collect() };
        } else {
            self.route_line.line_paths.remove(jog.li);
        }
        let uid = self.push_line_path(found.clone(), jog.kind, false, jog.land, jog.seat, None);
        self.relay.reattached.insert(uid);
        let to_cell = if found[0] == t_cell { found[found.len() - 1] } else { found[0] };
        let by_cell = &self.world.settlement_by_cell;
        let mb = MovedBranch { end_id: by_cell[&t_cell].id, from_id: by_cell[&jog.j_cell].id, to_id: by_cell[&to_cell].id };
        self.report.moved_branches.get_or_insert_with(Vec::new).push(mb);
        g.add_path(&found);
        g.station_axis.remove(&t_cell);
        for &c in &found {
            if self.world.settlement_cells.contains(&c) {
                g.settle_axis(c);
            }
        }
        self.route_line.crossing_tangent.remove(&jog.j_cell);
        let before = std::mem::replace(&mut self.world.rail_graph, g);
        self.spare_graph(before);
    }
}
