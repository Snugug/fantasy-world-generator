//! Whether a train can run through each station a line meets: journeys between stations are read
//! without reversing, and a line may make none of them far round, nor end pointed at a station it
//! stops short of.

use crate::core::Settlement;
use crate::gen::min_heap::MinHeap;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_calls::is_major_place;
use crate::gen::rail::plan_corridor::StopsShort;
use crate::gen::rail::plan_economy::{rail_meters_over, RailLinks};
use crate::gen::rail::plan_roundabout::JourneyFault;
use crate::gen::rail::plan_route_line::RouteLineOpts;
use crate::gen::rail::rules::RAIL_PLAN_RULES;
use crate::math::dot;
use rustc_hash::{FxHashMap, FxHashSet};

const RULES: &crate::gen::rail::rules::RailPlanRules = &RAIL_PLAN_RULES;

/// The through-running stage's state.
#[derive(Default)]
pub struct PlanThroughRunning {
    /// Cells of every station of the plan's lines (only looked up).
    pub station_cells_all: FxHashSet<u32>,
}

/// Breaches a full reading collects instead of stopping at the first.
pub type Faults = FxHashSet<JourneyFault>;

/// What one through-running check keeps while it runs: the links read, and its side and turn caches.
struct ThroughCheck<'l> {
    links: &'l RailLinks,
    /// Sides of stretches on the new path itself, read from the path.
    path_side: FxHashMap<u64, i32>,
    id_span: u64,
    side_kept: FxHashMap<u64, i32>,
    turns_kept: FxHashMap<u32, bool>,
    far_limit: f64,
}

/// Whether a journey of `m` metres by rail between places `d` metres apart is far round.
fn far_round(d: f64, m: f64) -> bool {
    (d < RULES.neighbour_km * 1000.0 && m > RULES.neighbour_detour * d) || m > RULES.far_detour * d
}

impl<'l> ThroughCheck<'l> {
    fn new(p: &Plan<'_>, segs: &[Vec<u32>], links: &'l RailLinks) -> Self {
        let id_span = p.world.id_span as u64;
        let mut path_side: FxHashMap<u64, i32> = FxHashMap::default();
        for seg in segs {
            let a = p.world.settlement_by_cell[&seg[0]];
            let b = p.world.settlement_by_cell[&seg[seg.len() - 1]];
            path_side.insert(a.id as u64 * id_span + b.id as u64, p.world.rail_graph.side_of(a.cell_id, seg[1]));
            path_side.insert(b.id as u64 * id_span + a.id as u64, p.world.rail_graph.side_of(b.cell_id, seg[seg.len() - 2]));
        }
        let far_limit = RULES.far_km * 1000.0 * RULES.far_detour;
        ThroughCheck { links, path_side, id_span, side_kept: FxHashMap::default(), turns_kept: FxHashMap::default(), far_limit }
    }

    #[inline]
    fn key(&self, a: u32, b: u32) -> u64 {
        a as u64 * self.id_span + b as u64
    }

    /// The side of station `s` the track to `o` leaves by.
    fn side(&mut self, p: &Plan<'_>, s: u32, o: u32) -> i32 {
        let key = self.key(s, o);
        if let Some(&v) = self.side_kept.get(&key) {
            return v;
        }
        let v = match self.path_side.get(&key) {
            Some(&v) => v,
            None => p.side_toward(s, o),
        };
        self.side_kept.insert(key, v);
        v
    }

    /// Whether a train may turn back at station `id`: a major place, or one whose tracks all leave one side.
    fn turns_at(&mut self, p: &Plan<'_>, id: u32) -> bool {
        if let Some(&v) = self.turns_kept.get(&id) {
            return v;
        }
        let v = is_major_place(p.world.settlement_by_id[&id], p.args.water_port_ids) || {
            let links = self.links;
            let sides: Vec<i32> = links.get(&id).into_iter().flatten().map(|&(o, _)| self.side(p, id, o)).collect();
            sides.len() >= 2 && sides.iter().all(|&x| x != 0 && x == sides[0])
        };
        self.turns_kept.insert(id, v);
        v
    }

    /// Metres to each station reached from `from` without reversing, nearest first (each once).
    fn run_from(&mut self, p: &Plan<'_>, from: u32, turns: bool) -> Vec<(u32, f64)> {
        let links = self.links;
        let mut best: Vec<(u32, f64)> = Vec::new();
        let mut reached: FxHashSet<u32> = FxHashSet::default();
        let mut seen: FxHashMap<u64, f64> = FxHashMap::default();
        let mut heap = MinHeap::new();
        // Runs by heap id: (metres, at, came from).
        let mut runs: Vec<(f64, u32, u32)> = Vec::new();
        for &(o, m) in links.get(&from).into_iter().flatten() {
            runs.push((m, o, from));
            heap.push((runs.len() - 1) as u32, m);
        }
        while let Some((top, _)) = heap.pop() {
            let (m, at, prev) = runs[top as usize];
            let key = self.key(at, prev);
            if seen.get(&key).copied().unwrap_or(f64::INFINITY) <= m {
                continue;
            }
            seen.insert(key, m);
            // Runs leave the heap nearest first: a station's first run is its nearest.
            if reached.insert(at) {
                best.push((at, m));
            }
            if m > self.far_limit {
                continue;
            }
            let in_side = self.side(p, at, prev);
            let free = turns && self.turns_at(p, at);
            for &(o, w) in links.get(&at).into_iter().flatten() {
                if o == prev {
                    continue;
                }
                let out_side = self.side(p, at, o);
                if !free && in_side != 0 && out_side != 0 && in_side == out_side {
                    continue;
                }
                runs.push((m + w, o, at));
                heap.push((runs.len() - 1) as u32, m + w);
            }
        }
        best
    }

    /// Every station reached from `from` without reversing, however far (in the order reached).
    fn reach(&mut self, p: &Plan<'_>, from: u32) -> Vec<u32> {
        let links = self.links;
        let mut reach: Vec<u32> = Vec::new();
        let mut reached: FxHashSet<u32> = FxHashSet::default();
        let mut seen: FxHashSet<u64> = FxHashSet::default();
        let mut queue: Vec<(u32, u32)> = links.get(&from).into_iter().flatten().map(|&(o, _)| (o, from)).collect();
        while let Some((at, prev)) = queue.pop() {
            if !seen.insert(self.key(at, prev)) {
                continue;
            }
            if reached.insert(at) {
                reach.push(at);
            }
            let in_side = self.side(p, at, prev);
            for &(o, _) in links.get(&at).into_iter().flatten() {
                if o == prev {
                    continue;
                }
                let out_side = self.side(p, at, o);
                if !(in_side != 0 && out_side != 0 && in_side == out_side) {
                    queue.push((o, at));
                }
            }
        }
        reach
    }
}

impl<'a> Plan<'a> {
    /// Resets the through-running stage's state.
    pub fn plan_through_running(&mut self) {
        self.through_running = PlanThroughRunning::default();
    }

    /// Whether laying `path` keeps every journey it touches within the rules (`links` default to
    /// the network's with the path's stretches). With `collect`, every station is read and each
    /// breach is added to it instead of ending the check.
    pub fn through_running_ok(&mut self, path: &[u32], mut collect: Option<&mut Faults>, links: Option<&RailLinks>) -> bool {
        let segs = self.world.split_at_stations(path);
        let owned_links;
        let links: &RailLinks = match links {
            Some(l) => l,
            None => {
                owned_links = self.rail_links(&segs);
                &owned_links
            }
        };
        let mut ck = ThroughCheck::new(self, &segs, links);
        let touched: Vec<u32> = if collect.is_some() {
            self.world.stations.iter().copied().collect()
        } else {
            self.stops_on(path).iter().map(|s| s.id).collect()
        };
        let froms: &[u32] = if self.crowding.rings_are_no_journey && collect.is_none() { &[] } else { &touched };
        for &from in froms {
            if !self.journeys_ok(&mut ck, from, collect.as_deref_mut()) {
                return false;
            }
        }
        self.ends_ok(&mut ck, path, &segs, &touched, collect)
    }

    /// Whether every journey from station `from` is within the rules.
    fn journeys_ok(&mut self, ck: &mut ThroughCheck<'_>, from: u32, mut collect: Option<&mut Faults>) -> bool {
        let me: &'a Settlement = self.world.settlement_by_id[&from];
        // Pairs a train links without reversing, measured along the shortest run journeys take.
        let linked = ck.run_from(self, from, false);
        let shortest: FxHashMap<u32, f64> = ck.run_from(self, from, true).into_iter().collect();
        let best: Vec<(u32, f64)> = linked.iter().map(|&(o, lm)| (o, f64::min(lm, shortest.get(&o).copied().unwrap_or(f64::INFINITY)))).collect();
        let linked: FxHashSet<u32> = linked.into_iter().map(|(o, _)| o).collect();
        for o in ck.reach(self, from) {
            if o == from || linked.contains(&o) {
                continue;
            }
            let so = self.world.settlement_by_id[&o];
            let d = self.world.dist(me, so);
            if shortest.get(&o).is_some_and(|&m| !far_round(d, m)) || d >= RULES.far_km * 1000.0 {
                continue;
            }
            if let Some(c) = collect.as_deref_mut() {
                c.insert(JourneyFault::FarRound(from.min(o), from.max(o)));
                continue;
            }
            let far = crate::num_str((RULES.far_km * RULES.far_detour).round());
            let km = crate::num_str((d / 1000.0).round());
            self.corridor.neighbours_why = format!("{}~{} over {far} km by rail without reversing, {km} km straight", me.name, so.name);
            return false;
        }
        self.detours_ok(me, &best, collect)
    }

    /// Whether no journey from `me` linked without reversing runs far round.
    fn detours_ok(&mut self, me: &'a Settlement, best: &[(u32, f64)], mut collect: Option<&mut Faults>) -> bool {
        let from = me.id;
        for &(o, m) in best {
            // A run round a ring back to the station itself is no journey.
            if o == from && self.crowding.rings_are_no_journey {
                continue;
            }
            let so = self.world.settlement_by_id[&o];
            let d = self.world.dist(me, so);
            let fresh = self.corridor.running_on && (!self.world.stations.contains(&me.id) || !self.world.stations.contains(&o));
            if !((!fresh && d < RULES.neighbour_km * 1000.0 && m > RULES.neighbour_detour * d)
                || (d < RULES.far_km * 1000.0 && m > RULES.far_detour * d))
            {
                continue;
            }
            if let Some(c) = collect.as_deref_mut() {
                c.insert(JourneyFault::FarRound(from.min(o), from.max(o)));
                continue;
            }
            let (km, straight) = (crate::num_str((m / 1000.0).round()), crate::num_str((d / 1000.0).round()));
            self.corridor.neighbours_why = format!("{}~{} {km} km by rail without reversing, {straight} km straight", me.name, so.name);
            self.corridor.far_apart = Some((me.id, o));
            return false;
        }
        true
    }

    /// Whether no line end the path makes stops short of a station ahead of it, near the path.
    fn ends_ok(
        &mut self,
        ck: &mut ThroughCheck<'_>,
        path: &[u32],
        segs: &[Vec<u32>],
        touched: &[u32],
        mut collect: Option<&mut Faults>,
    ) -> bool {
        let cone_cos = f64::cos((RULES.stop_short_cone_deg * std::f64::consts::PI) / 180.0);
        let links = ck.links;
        for (&id, list) in links.iter() {
            if list.len() != 1 {
                continue;
            }
            let me: &'a Settlement = self.world.settlement_by_id[&id];
            // Only an end this path makes, near it.
            let near = |t: &u32| self.world.dist(self.world.settlement_by_id[t], me) < RULES.far_km * 1000.0 * 2.0;
            if !touched.iter().any(near) || !path.contains(&me.cell_id) {
                continue;
            }
            let ahead = self.world.dir_of(self.end_first_cell(ck, segs, me, list[0].0), me.cell_id);
            let by_rail = rail_meters_over(links, id);
            for &o in &by_rail.order {
                let m = by_rail.meters[&o];
                let so: &'a Settlement = self.world.settlement_by_id[&o];
                if o == id || !self.stops_short_of(me, so, m, path) || !(dot(ahead, self.world.dir_of(me.cell_id, so.cell_id)) >= cone_cos) {
                    continue;
                }
                // In the second pass a station no line within the rules can reach from this end is no stop.
                if self.crowding.rings_are_no_journey && collect.is_none() && !self.reachable_ahead(ck, me, so) {
                    continue;
                }
                if let Some(c) = collect.as_deref_mut() {
                    c.insert(JourneyFault::StopsShort(id, o));
                    continue;
                }
                self.corridor.neighbours_why = format!("{} ends heading at {}", me.name, so.name);
                self.corridor.stops_short = Some(StopsShort { at: id, to: so });
                return false;
            }
        }
        true
    }

    /// Whether end `me`, `m` metres by rail from `so`, is far round from it (and `so` is no station the path itself makes).
    fn stops_short_of(&self, me: &Settlement, so: &Settlement, m: f64, path: &[u32]) -> bool {
        let d = self.world.dist(me, so);
        if d >= RULES.far_km * 1000.0 || m <= RULES.far_detour * d {
            return false;
        }
        // A station this path makes (it had no track): the line runs on to it once laid.
        self.world.rail_graph.node_neighbors.contains_key(&so.cell_id) || !path.contains(&so.cell_id)
    }

    /// The first cell of the one track at end `me` (towards station `nb`).
    fn end_first_cell(&self, ck: &ThroughCheck<'_>, segs: &[Vec<u32>], me: &Settlement, nb: u32) -> u32 {
        let pc = if ck.path_side.contains_key(&ck.key(me.id, nb)) {
            segs.iter().find(|seg| seg[0] == me.cell_id || seg[seg.len() - 1] == me.cell_id)
        } else {
            None
        };
        match pc {
            Some(pc) if pc[0] == me.cell_id => pc[1],
            Some(pc) => pc[pc.len() - 2],
            None => {
                let chain = self.world.chain_of(me.id, nb).expect("chain of a linked pair");
                if me.id < nb { chain[1] } else { chain[chain.len() - 2] }
            }
        }
    }

    /// Whether any line within the rules reaches `so` from end `me` (kept); a pair none reaches is reported.
    fn reachable_ahead(&mut self, ck: &mut ThroughCheck<'_>, me: &'a Settlement, so: &'a Settlement) -> bool {
        let (id, o) = (me.id, so.id);
        let reach = match self.crowding.reachable_ahead.get(&(id, o)) {
            Some(&r) => r,
            None => {
                let r = self.route_line(&[me, so], None, &RouteLineOpts::default()).path.is_some();
                self.crowding.reachable_ahead.insert((id, o), r);
                ck.side_kept.clear();
                ck.turns_kept.clear();
                r
            }
        };
        if !reach {
            self.report.unreachable_ahead.extend([(id, o), (o, id)]);
        }
        reach
    }
}
