//! Whether a train can run through each station a line meets: journeys between stations are read
//! without reversing, and a line may make none of them far round, nor end pointed at a station it
//! stops short of.

use std::cmp::Ordering;
use crate::core::Settlement;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_corridor::StopsShort;
use crate::gen::rail::plan_economy::RailLinks;
use crate::gen::rail::through_check::{Journeys, ThroughCheck, ThroughScratch};
use crate::gen::rail::plan_roundabout::JourneyFault;
use crate::gen::rail::plan_route_line::RouteLineOpts;
use crate::gen::rail::rules::RAIL_PLAN_RULES;
use crate::math::dot;
use rustc_hash::FxHashSet;

const RULES: &crate::gen::rail::rules::RailPlanRules = &RAIL_PLAN_RULES;

/// The through-running stage's state.
#[derive(Default)]
pub struct PlanThroughRunning {
    /// Cells of every station of the plan's lines (only looked up).
    pub station_cells_all: FxHashSet<u32>,
    /// The caches and buffers of the last check, for the next.
    pub scratch: ThroughScratch,
}

/// Breaches a full reading collects instead of stopping at the first.
pub type Faults = FxHashSet<JourneyFault>;

/// Whether a journey of `m` metres by rail between places `d` metres apart is far round.
fn far_round(d: f64, m: f64) -> bool {
    (d < RULES.neighbour_km * 1000.0 && m > RULES.neighbour_detour * d) || m > RULES.far_detour * d
}

impl<'a> Plan<'a> {
    /// Resets the through-running stage's state, reusing `memo.through_scratch` across replan rounds.
    pub fn plan_through_running(&mut self) {
        let scratch = self.args.memo.through_scratch.take().unwrap_or_default();
        self.through_running = PlanThroughRunning { station_cells_all: FxHashSet::default(), scratch };
    }

    /// Whether laying `path` keeps every journey it touches within the rules (`links` default to
    /// the network's with the path's stretches). With `collect`, every station is read and each
    /// breach is added to it instead of ending the check.
    pub fn through_running_ok(&mut self, path: &[u32], collect: Option<&mut Faults>, links: Option<&RailLinks>) -> bool {
        self.through_running_check(path, collect, None, None, links)
    }

    /// Collects all through-running faults on landmass `land` into `collect`.
    pub fn through_running_faults_on_land(&mut self, path: &[u32], land: i32, collect: &mut Faults) {
        self.through_running_check(path, Some(collect), Some(land), None, None);
    }

    /// True as soon as laying `path` on landmass `land` produces any through-running fault not in `within`.
    pub fn through_running_adds_fault_on_land(&mut self, path: &[u32], land: i32, within: &Faults) -> bool {
        !self.through_running_check(path, None, Some(land), Some(within), None)
    }

    fn through_running_check(
        &mut self,
        path: &[u32],
        collect: Option<&mut Faults>,
        land_filter: Option<i32>,
        within: Option<&Faults>,
        links: Option<&RailLinks>,
    ) -> bool {
        let ranges = self.world.split_ranges_at_stations(path);
        let owned_links;
        let links: &RailLinks = match links {
            Some(l) => l,
            None => {
                owned_links = self.world.links_with_path(path);
                &owned_links
            }
        };
        let scratch = std::mem::take(&mut self.through_running.scratch);
        let mut ck = ThroughCheck::new(self, path, &ranges, links, scratch);
        let ok = self.journeys_and_ends_ok(&mut ck, path, &ranges, collect, land_filter, within);
        self.through_running.scratch = ck.into_scratch();
        ok
    }

    /// Whether every journey from the stations `path` touches, and every line end it makes, is
    /// within the rules (with `collect`/`within`, every station on `land_filter` is read).
    fn journeys_and_ends_ok(
        &mut self,
        ck: &mut ThroughCheck<'_>,
        path: &[u32],
        ranges: &[(usize, usize)],
        mut collect: Option<&mut Faults>,
        land_filter: Option<i32>,
        within: Option<&Faults>,
    ) -> bool {
        let touched: Vec<u32> = if collect.is_some() || within.is_some() {
            self.world
                .stations
                .iter()
                .copied()
                .filter(|id| land_filter.is_none_or(|l| self.world.land_comp[self.world.settlement_by_id[id].cell_id as usize] == l))
                .collect()
        } else {
            path.iter().filter_map(|c| self.world.settlement_by_cell.get(c).map(|s| s.id)).collect()
        };
        let froms: &[u32] = if self.crowding.rings_are_no_journey && collect.is_none() && within.is_none() { &[] } else { &touched };
        for &from in froms {
            if !self.journeys_ok(ck, from, collect.as_deref_mut(), within) {
                return false;
            }
        }
        self.ends_ok(ck, path, ranges, &touched, collect, within)
    }

    /// Whether every journey from station `from` is within the rules.
    fn journeys_ok(&mut self, ck: &mut ThroughCheck<'_>, from: u32, collect: Option<&mut Faults>, within: Option<&Faults>) -> bool {
        ck.read_journeys(self, from);
        let j = std::mem::take(&mut ck.journeys);
        let ok = self.journeys_from_ok(&j, from, collect, within);
        ck.journeys = j;
        ok
    }

    /// Whether the journeys `j` from station `from` are within the rules.
    fn journeys_from_ok(&mut self, j: &Journeys, from: u32, mut collect: Option<&mut Faults>, within: Option<&Faults>) -> bool {
        let me: &'a Settlement = self.world.settlement_by_id[&from];
        let (best, linked, shortest) = (&j.best, &j.linked, &j.shortest);
        for &o in &j.reach {
            if o == from || linked.contains(&o) {
                continue;
            }
            let so = self.world.settlement_by_id[&o];
            let d = self.world.dist(me, so);
            if shortest.get(&o).is_some_and(|&m| !far_round(d, m)) || d >= RULES.far_km * 1000.0 {
                continue;
            }
            let fault = JourneyFault::FarRound(from.min(o), from.max(o));
            if let Some(w) = within {
                if !w.contains(&fault) {
                    return false;
                }
                continue;
            }
            if let Some(c) = collect.as_deref_mut() {
                c.insert(fault);
                continue;
            }
            let far = (RULES.far_km * RULES.far_detour).round() as i64;
            let km = (d / 1000.0).round() as i64;
            self.corridor.neighbours_why = format!("{}~{} over {far} km by rail without reversing, {km} km straight", me.name, so.name);
            return false;
        }
        self.detours_ok(me, best, collect, within)
    }

    /// Whether no journey from `me` linked without reversing runs far round.
    fn detours_ok(&mut self, me: &'a Settlement, best: &[(u32, f64)], mut collect: Option<&mut Faults>, within: Option<&Faults>) -> bool {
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
            let fault = JourneyFault::FarRound(from.min(o), from.max(o));
            if let Some(w) = within {
                if !w.contains(&fault) {
                    return false;
                }
                continue;
            }
            if let Some(c) = collect.as_deref_mut() {
                c.insert(fault);
                continue;
            }
            let (km, straight) = ((m / 1000.0).round() as i64, (d / 1000.0).round() as i64);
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
        ranges: &[(usize, usize)],
        touched: &[u32],
        mut collect: Option<&mut Faults>,
        within: Option<&Faults>,
    ) -> bool {
        if path.is_empty() {
            return true;
        }
        let cone_cos = f64::cos((RULES.stop_short_cone_deg * std::f64::consts::PI) / 180.0);
        let links = ck.links;
        // Only stations actually on `path` with degree 1 in `links` can pass `path.contains(&me.cell_id)`;
        // sort by ascending id to match `links.stations()` order without allocating `links.stations()`.
        let mut path_ends: Vec<u32> = path
            .iter()
            .filter_map(|c| self.world.settlement_by_cell.get(c).map(|s| s.id))
            .filter(|&id| links.count(id) == 1)
            .collect();
        if path_ends.is_empty() {
            return true;
        }
        path_ends.sort_unstable();
        path_ends.dedup();
        for id in path_ends {
            let (only, _) = links.of(id).next().expect("one stretch");
            let me: &'a Settlement = self.world.settlement_by_id[&id];
            // Only an end this path makes, near it.
            let near = |t: &u32| self.world.dist(self.world.settlement_by_id[t], me) < RULES.far_km * 1000.0 * 2.0;
            if !touched.iter().any(near) {
                continue;
            }
            let ahead = self.world.dir_of(self.end_first_cell(ck, path, ranges, me, only), me.cell_id);
            let mut end_search = std::mem::take(&mut ck.end_search);
            end_search.run(links, id);
            let mut stop_err = false;
            for &o in &end_search.found.order {
                let Some(m) = end_search.found.to(o) else { continue };
                let so: &'a Settlement = self.world.settlement_by_id[&o];
                if o == id || !self.stops_short_of(me, so, m, path) || !matches!(dot(ahead, self.world.dir_of(me.cell_id, so.cell_id)).partial_cmp(&cone_cos), Some(Ordering::Greater | Ordering::Equal)) {
                    continue;
                }
                // In the second pass a station no line within the rules can reach from this end is no stop.
                if self.crowding.rings_are_no_journey && collect.is_none() && within.is_none() && !self.reachable_ahead(ck, me, so) {
                    continue;
                }
                let fault = JourneyFault::StopsShort(id, o);
                if let Some(w) = within {
                    if !w.contains(&fault) {
                        stop_err = true;
                        break;
                    }
                    continue;
                }
                if let Some(c) = collect.as_deref_mut() {
                    c.insert(fault);
                    continue;
                }
                self.corridor.neighbours_why = format!("{} ends heading at {}", me.name, so.name);
                self.corridor.stops_short = Some(StopsShort { at: id, to: so });
                stop_err = true;
                break;
            }
            ck.end_search = end_search;
            if stop_err {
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
    fn end_first_cell(&self, ck: &ThroughCheck<'_>, path: &[u32], ranges: &[(usize, usize)], me: &Settlement, nb: u32) -> u32 {
        let pc = if ck.path_side.contains_key(&ck.key(me.id, nb)) {
            ranges.iter().find_map(|&(lo, hi)| {
                let seg = &path[lo..=hi];
                (seg[0] == me.cell_id || seg[seg.len() - 1] == me.cell_id).then_some(seg)
            })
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
                let r = self.route_line_banded(&[me, so], &RouteLineOpts::default()).path.is_some();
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
