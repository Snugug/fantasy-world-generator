//! Links laid across gaps: a seat's own line home to its capital where the way by rail is far
//! round, and line ends run on to the station they point at.

use std::f64::consts::PI;

use rustc_hash::{FxHashMap, FxHashSet};

use crate::core::Settlement;
use crate::gen::min_heap::MinHeap;
use crate::gen::rail::dry_land::edge_key;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_calls::{is_seat, larger_first, nearer_first};
use crate::gen::rail::plan_roundabout::JourneyFault;
use crate::gen::rail::plan_route_line::RouteLineOpts;
use crate::gen::rail::plan_through_running::Faults;
use crate::gen::rail::plan_world::pair_key_of;
use crate::gen::rail::replan_state::LateBan;
use crate::gen::rail::report::{RailLineKind, RunOn, SkippedLine};
use crate::gen::rail::rules::{HOME_DETOUR, RAIL_PLAN_RULES};
use crate::gen::rail::services_rules::THROUGH_RUNNING_MAX_TURN_DEG;
use crate::math::dot;

/// The faults of the network as it stands, before a line is tried on it: by the drawn stretches,
/// and by the planner's reading of station sides (each read when first needed).
#[derive(Default)]
struct NetworkFaults {
    roundabout: Option<FxHashSet<JourneyFault>>,
    far: Option<Faults>,
}

/// The gap stage's state.
#[derive(Default)]
pub struct PlanGaps {
    /// Home lines laid here (by `LinePath::uid`): not taken up as the end of a sharp meeting.
    pub home_lines: FxHashSet<u32>,
}

impl<'a> Plan<'a> {
    /// Lays the home lines, then runs line ends on.
    pub fn plan_gaps(&mut self) {
        self.gaps.home_lines = self.lay_home_lines();
        self.run_on_line_ends();
    }

    /// A seat's rail journey to its capital is at most HOME_DETOUR times the straight line; where it
    /// is more, a line is laid from the seat to a station joined to the capital that shortens that
    /// journey most. Returns the lines laid.
    fn lay_home_lines(&mut self) -> FxHashSet<u32> {
        let mut home_lines: FxHashSet<u32> = FxHashSet::default();
        let mut caps: Vec<&'a Settlement> = self.world.capitals.clone();
        caps.sort_unstable_by_key(|c| c.id);
        for cap in caps {
            if !self.world.stations.contains(&cap.id) {
                continue;
            }
            let mut from_cap: Option<FxHashMap<u32, f64>> = None;
            for seat in self.home_seats(cap) {
                if self.args.no_home_seats.contains(&seat.id) {
                    continue;
                }
                let by = from_cap.get_or_insert_with(|| self.home_rail_from(cap.id));
                let straight = self.world.dist(seat, cap);
                if *by.get(&seat.id).unwrap_or(&f64::INFINITY) <= HOME_DETOUR * straight {
                    continue;
                }
                let by_ref = from_cap.as_ref().unwrap();
                if let Some(path) = self.home_line_with(cap, seat, by_ref) {
                    self.lay_line(path, RailLineKind::Home, Some(seat.id));
                    home_lines.insert(self.route_line.line_paths[self.route_line.line_paths.len() - 1].uid);
                    from_cap = None;
                }
            }
        }
        home_lines
    }

    /// The seats of `cap`'s polity on its landmass that have a station, largest first.
    fn home_seats(&self, cap: &'a Settlement) -> Vec<&'a Settlement> {
        let land = self.world.land_comp[cap.cell_id as usize];
        let mut seats: Vec<&'a Settlement> = self
            .world
            .stationable
            .iter()
            .copied()
            .filter(|x| {
                !std::ptr::eq(*x, cap)
                    && x.polity_id == cap.polity_id
                    && is_seat(x)
                    && self.world.stations.contains(&x.id)
                    && self.world.land_comp[x.cell_id as usize] == land
            })
            .collect();
        seats.sort_unstable_by(larger_first);
        seats
    }

    /// Metres by rail from `from` to every station joined to it.
    fn home_rail_from(&self, from: u32) -> FxHashMap<u32, f64> {
        let mut by: FxHashMap<u32, f64> = FxHashMap::default();
        by.insert(from, 0.0);
        let mut heap = MinHeap::new();
        heap.push(from, 0.0);
        while let Some((u, _)) = heap.pop() {
            let mu = by[&u];
            for v in self.world.joined_stations(u) {
                let m = mu + self.world.path_meters(self.world.chain_of(u, v).expect("joined stations have a chain"));
                if m < *by.get(&v).unwrap_or(&f64::INFINITY) {
                    by.insert(v, m);
                    heap.push(v, m);
                }
            }
        }
        by
    }

    /// The home line for `seat` where its way to `cap` by rail (`from_cap`) is far round, if one keeps every rule.
    fn home_line_with(&mut self, cap: &'a Settlement, seat: &'a Settlement, from_cap: &FxHashMap<u32, f64>) -> Option<Vec<u32>> {
        let rules = &RAIL_PLAN_RULES;
        let straight = self.world.dist(seat, cap);
        let now = *from_cap.get(&seat.id).unwrap_or(&f64::INFINITY);
        if now <= HOME_DETOUR * straight {
            return None;
        }
        let mut options: Vec<(f64, &'a Settlement)> = from_cap
            .iter()
            .filter(|&(&id, _)| id != seat.id)
            .map(|(id, by_rail)| {
                let x = self.world.settlement_by_id[id];
                (self.world.dist(seat, x) + by_rail, x)
            })
            .filter(|&(total, x)| self.world.dist(seat, x) <= rules.max_line_km * 1000.0 && total < now && total <= rules.far_detour * straight)
            .collect();
        let tries = rules.join_tries as usize;
        if options.len() > tries {
            options.select_nth_unstable_by(tries, nearer_first);
            options.truncate(tries);
        }
        options.sort_unstable_by(nearer_first);
        // Nothing is laid while the options are tried: the network's own faults are read once.
        let mut before = NetworkFaults::default();
        options.into_iter().find_map(|(_, st)| self.home_line_to(cap, seat, st, &mut before))
    }

    /// A line of its own from `seat` to station `st`, if it keeps every rule a seat's way home must.
    fn home_line_to(
        &mut self,
        cap: &'a Settlement,
        seat: &'a Settlement,
        st: &'a Settlement,
        before: &mut NetworkFaults,
    ) -> Option<Vec<u32>> {
        let carry_cos = -f64::cos((THROUGH_RUNNING_MAX_TURN_DEG * PI) / 180.0);
        // Its own line: clear of the other stations.
        let clear: Vec<u32> = self.world.stations.iter().copied().filter(|&id| id != seat.id && id != st.id).collect();
        let rp = self.route_line_banded(&[seat, st], &RouteLineOpts { clear: Some(&clear), ..Default::default() }).path?;
        let path: Vec<u32> = if rp[0] == seat.cell_id { rp } else { rp.into_iter().rev().collect() };
        // Out of the seat carrying straight on from a track there, as the track is laid.
        let out = self.world.dir_of(seat.cell_id, path[1]);
        let nbs = self.world.rail_graph.node_neighbors.get(&seat.cell_id);
        if !nbs.is_some_and(|nbs| nbs.iter().any(|&o| dot(self.world.dir_of(seat.cell_id, o), out) <= carry_cos)) {
            return None;
        }
        // It calls only at places of its own country on the way.
        let stops = self.stops_on(&path);
        if stops[..stops.len().saturating_sub(1)].iter().any(|x| x.polity_id != cap.polity_id) {
            return None;
        }
        // A seat's way home is not track beside other track, nor may it make any journey far round.
        if !self.rules_hold(&path, false, false).is_empty() || self.adds_far_round(&path, before) {
            return None;
        }
        Some(path)
    }

    /// Whether laying `path` makes a journey between places a line calls at far round by rail that
    /// was not, on the drawn stretches or by the planner's own reading of station sides. `before`
    /// holds the network's own faults, read on first use.
    fn adds_far_round(&mut self, path: &[u32], before: &mut NetworkFaults) -> bool {
        let land = self.world.land_comp[path[0] as usize];
        let on_land: Vec<u32> = self
            .world
            .stations
            .iter()
            .map(|id| self.world.settlement_by_id[id].cell_id)
            .filter(|&c| self.world.land_comp[c as usize] == land)
            .collect();
        let mut paths: Vec<&[u32]> = self
            .args
            .existing_pinned_rail_routes
            .iter()
            .map(|r| &r.cell_path[..])
            .filter(|p| !p.is_empty() && self.world.land_comp[p[0] as usize] == land)
            .collect();
        paths.extend(self.route_line.line_paths.iter().filter(|l| l.land == land).map(|l| l.path.as_slice()));
        let roundabout_before = before.roundabout.get_or_insert_with(|| self.roundabout(&paths, &on_land));
        paths.push(path);
        if self.roundabout_adds_fault(&paths, &on_land, roundabout_before) {
            return true;
        }
        let far_before = before.far.get_or_insert_with(|| {
            let mut far = Faults::default();
            self.through_running_faults_on_land(&[], land, &mut far);
            far
        });
        self.through_running_adds_fault_on_land(path, land, far_before)
    }

    /// A line ending pointed (within stopShortConeDeg) at a station under farKm ahead that it does
    /// not reach runs on to it, straight, where the extension keeps every rule; and ends that
    /// stopped short on the drawn track in an earlier plan get a second try.
    fn run_on_line_ends(&mut self) {
        let mut tried: FxHashSet<(u32, u32)> = FxHashSet::default();
        for li in 0..self.route_line.line_paths.len() {
            let Some((s0, s1, s_prev, s_last)) = self.line_end_stations(&self.route_line.line_paths[li].path) else {
                continue;
            };
            // The way the line heads at its end: from the station before it (its cells zigzag).
            for (end_cell, from) in [(s0, s1), (s_last, s_prev)] {
                self.run_on_end(end_cell, from, &mut tried);
            }
            for end_cell in [s0, s_last] {
                self.run_on_again(end_cell);
            }
        }
    }

    /// First two and last two station cells along `path` (zero allocations), or None if fewer than 2.
    fn line_end_stations(&self, path: &[u32]) -> Option<(u32, u32, u32, u32)> {
        let mut first = None;
        let mut second = None;
        let mut prev = None;
        let mut last = None;
        for &c in path {
            if !self.world.settlement_cells.contains(&c) {
                continue;
            }
            if first.is_none() {
                first = Some(c);
            } else if second.is_none() {
                second = Some(c);
            }
            prev = last;
            last = Some(c);
        }
        Some((first?, second?, prev?, last?))
    }

    /// Whether the station in `cell` ends one track.
    fn is_track_end(&self, cell: u32) -> bool {
        self.world.rail_graph.node_neighbors.get(&cell).map_or(0, |n| n.len()) == 1
    }

    /// Runs the line ending at `end_cell` (heading from `from`) on to the nearest station ahead.
    fn run_on_end(&mut self, end_cell: u32, from: u32, tried: &mut FxHashSet<(u32, u32)>) {
        let rules = &RAIL_PLAN_RULES;
        let me = self.world.settlement_by_cell[&end_cell];
        if !self.is_track_end(end_cell) {
            return;
        }
        let cone_cos = f64::cos((rules.stop_short_cone_deg * PI) / 180.0);
        let ahead = self.world.dir_of(from, end_cell);
        let nearest = self
            .on_land_stations(self.world.land_comp[end_cell as usize])
            .into_iter()
            .map(|t| (self.world.dist(me, t), t))
            .filter(|&(d, t)| t.id != me.id && d < rules.far_km * 1000.0 && dot(ahead, self.world.dir_of(end_cell, t.cell_id)) >= cone_cos)
            .min_by(nearer_first);
        let Some((_, t)) = nearest else { return };
        let key = pair_key_of(me.id, t.id);
        if tried.contains(&key) || self.args.crowding_lines.contains(&key) || self.world.rail_graph.edges.contains(&edge_key(end_cell, t.cell_id)) {
            return;
        }
        tried.insert(key);
        let r = self.route_line_banded(&[me, t], &RouteLineOpts::default());
        let why = match &r.path {
            Some(p) => self.rules_hold(p, true, true),
            None => r.why,
        };
        match r.path {
            Some(path) if why.is_empty() => self.lay_line(path, RailLineKind::Main, None),
            _ => self.report.skipped.push(SkippedLine { target_id: t.id, why: format!("run on {}–{}: {}", me.name, t.name, why), score: 0.0 }),
        }
    }

    /// A second try for an end that stopped short on the drawn track in an earlier plan: run on as
    /// a late line to the first station it stopped short of that takes one.
    fn run_on_again(&mut self, end_cell: u32) {
        let me = self.world.settlement_by_cell[&end_cell];
        if !self.is_track_end(end_cell) {
            return;
        }
        // The stations it stopped short of, by id.
        let tos: Vec<u32> = self.args.run_on_first.range((me.id, 0)..=(me.id, u32::MAX)).map(|k| k.1).collect();
        for to_id in tos {
            if self.args.late_banned.contains(&LateBan::To(me.id, to_id)) {
                continue;
            }
            let Some(&t) = self.world.settlement_by_id.get(&to_id) else { continue };
            if !self.world.rail_graph.edges.contains(&edge_key(end_cell, t.cell_id)) && self.run_on_late(me, t) {
                break;
            }
        }
    }

    /// Lays a late line from end `me` on to `t` in the second pass, if one keeps the rules.
    fn run_on_late(&mut self, me: &'a Settlement, t: &'a Settlement) -> bool {
        self.crowding.rings_are_no_journey = true;
        let mut r = self.route_line_banded(&[me, t], &RouteLineOpts::default());
        // Where no way leaves the end (a coast town), the line is searched from the far station in.
        if r.path.is_none() {
            let band = self.gap_corridor(t, me);
            r = self.route_line(&[t, me], Some(band), &RouteLineOpts::default());
        }
        let why = match &r.path {
            Some(p) => self.rules_hold(p, true, true),
            None => r.why.clone(),
        };
        self.crowding.rings_are_no_journey = false;
        let path = match r.path {
            Some(p) if why.is_empty() => p,
            _ => {
                let why = format!("run on (second try) {}–{}: {}", me.name, t.name, why);
                self.report.skipped.push(SkippedLine { target_id: t.id, why, score: 0.0 });
                return false;
            }
        };
        let station_ids: Vec<u32> = self.stops_on(&path).iter().map(|x| x.id).collect();
        self.lay_line(path, RailLineKind::Late, Some(me.id));
        self.report.run_ons.get_or_insert_with(Vec::new).push(RunOn { end_id: me.id, to_id: t.id, station_ids });
        true
    }
}
