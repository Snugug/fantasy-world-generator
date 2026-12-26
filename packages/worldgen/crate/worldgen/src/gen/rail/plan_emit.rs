//! The built network turned into routes: which track continues which at a station, interchanges,
//! and the traffic each stretch carries; then spurs no train can run onto dropped.

use std::f64::consts::PI;

use rustc_hash::{FxHashMap, FxHashSet};

use crate::core::rail_stations::rail_era_params::VICTORIAN_RAIL_PARAMS;
use crate::core::{AdministrativeTier, RailService, Route, Settlement};
use crate::gen::rail::emit::emit_station_to_station_routes;
use crate::gen::rail::emit_args::EmitRailArgs;
use crate::gen::rail::graph::PlanarRailGraphState;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_calls::is_major_place;
use crate::gen::rail::plan_economy::{RailLinks, RailMetersSearch};
use crate::gen::rail::plan_memo::ServicesAsked;
use crate::gen::rail::report::SkippedLine;
use crate::gen::rail::rules::{SpurStep, RAILWAY_ENGINEERING_RULES, RAIL_PLAN_RULES};
use crate::gen::rail::service_levels::with_service_levels;
use crate::gen::rail::services::derive_rail_services;
use crate::gen::rail::triangle_chords::{junction_triangle_chords, DetourLimits};
use crate::gen::rail_economics::RailEconomy;
use crate::math::dot;
use std::collections::BTreeSet;

/// The emit stage's state.
#[derive(Default)]
pub struct PlanEmit {
    /// Where the services are not left to be asked for, the plan's train services (left for the
    /// caller: the state is not mutable here).
    pub rail_services: Option<Vec<RailService>>,
}

/// Settlements within reach beyond a station along the track whose first cell is `first`.
fn reach_beyond(g: &PlanarRailGraphState<'_>, settlement_by_cell: &FxHashMap<u32, &Settlement>, station: u32, first: u32) -> BTreeSet<u32> {
    let mut ids: BTreeSet<u32> = BTreeSet::new();
    let mut seen: FxHashSet<u32> = FxHashSet::default();
    seen.insert(station);
    seen.insert(first);
    let mut frontier = Vec::with_capacity(16);
    frontier.push(first);
    let mut next = Vec::with_capacity(16);
    let mut step = 0;
    while step < 40 && !frontier.is_empty() {
        next.clear();
        for &c in &frontier {
            if let Some(s) = settlement_by_cell.get(&c) {
                ids.insert(s.id);
            }
            if let Some(nbs) = g.node_neighbors.get(&c) {
                for &nb in nbs {
                    if seen.insert(nb) {
                        next.push(nb);
                    }
                }
            }
        }
        std::mem::swap(&mut frontier, &mut next);
        step += 1;
    }
    ids
}

/// Which track at a station a train off track `first` continues onto: the one most tonnes run
/// through onto, else the one whose line ends soonest.
struct ContinuingFirst<'c, 'a> {
    g: &'c PlanarRailGraphState<'a>,
    settlement_by_cell: &'c FxHashMap<u32, &'a Settlement>,
    built_links: &'c RailLinks,
    economy: &'c RailEconomy,
    /// `railFrom`: rail metres from a settlement to every other on the built network (a pure memo).
    rail_from: FxHashMap<u32, FxHashMap<u32, f64>>,
    search: RailMetersSearch,
}

impl ContinuingFirst<'_, '_> {
    fn built_meters_from(&mut self, id: u32) -> &FxHashMap<u32, f64> {
        if !self.rail_from.contains_key(&id) {
            self.search.run(self.built_links, id);
            self.rail_from.insert(id, self.search.found.by_station());
        }
        &self.rail_from[&id]
    }

    fn call(&mut self, station: u32, first: u32, others: &[u32]) -> Option<u32> {
        let mine = reach_beyond(self.g, self.settlement_by_cell, station, first);
        let at = self.settlement_by_cell.get(&station)?.id;
        self.built_meters_from(at);
        let mut stub: Option<(u32, usize)> = None;
        let mut best: Option<u32> = None;
        let mut best_t = 0.0;
        let mut sorted = others.to_vec();
        sorted.sort_unstable();
        for o in sorted {
            let theirs = reach_beyond(self.g, self.settlement_by_cell, station, o);
            let mut t = 0.0;
            for &id in &mine {
                if theirs.contains(&id) {
                    continue;
                }
                let Some(list) = self.economy.pairs_of.get(&id) else { continue };
                for &i in list {
                    let p = &self.economy.pairs[i];
                    let other = if p.a == id { p.b } else { p.a };
                    if !theirs.contains(&other) || mine.contains(&other) {
                        continue;
                    }
                    // Only goods whose shortest way by rail runs through this station (within 5%).
                    let direct = self.built_meters_from(id).get(&other).copied();
                    let via_station = &self.rail_from[&at];
                    let a = via_station.get(&id).copied();
                    let b = via_station.get(&other).copied();
                    let (Some(direct), Some(a), Some(b)) = (direct, a, b) else { continue };
                    if a + b > direct * 1.05 {
                        continue;
                    }
                    t += p.tonnes;
                }
            }
            if t > best_t {
                best_t = t;
                best = Some(o);
            }
            if t == 0.0 && best_t == 0.0 && stub.is_none_or(|(_, size)| theirs.len() < size) {
                stub = Some((o, theirs.len()));
            }
        }
        // No tonnes either way: the track whose line ends soonest beyond the station.
        best.or(stub.map(|(f, _)| f))
    }
}

/// The unit heading of route `r` out of settlement `st`, read `km` along it.
fn heading_at(st: &Settlement, r: &Route, km: f64) -> [f64; 2] {
    let c = &r.coordinates;
    let cf = |i: usize| c[i] as f64;
    let n = c.len() / 2;
    let fwd = f64::powf(cf(0) - st.lon, 2.0) + f64::powf(cf(1) - st.lat, 2.0)
        <= f64::powf(cf(2 * n - 2) - st.lon, 2.0) + f64::powf(cf(2 * n - 1) - st.lat, 2.0);
    let cos = f64::cos((st.lat * PI) / 180.0);
    let mut v = [0.0, 0.0];
    for k in 1..n {
        let i = if fwd { k } else { n - 1 - k };
        v = [(cf(2 * i) - st.lon) * cos, cf(2 * i + 1) - st.lat];
        if crate::math::len2(v[0], v[1]) * 111.0 >= km {
            break;
        }
    }
    let l = crate::math::len2(v[0], v[1]);
    let l = if l > 0.0 { l } else { 1.0 };
    [v[0] / l, v[1] / l]
}

impl<'a> Plan<'a> {
    /// The routes of the built network, its junction triangles, and its spurs no train can run
    /// onto dropped; the services read off it (or left to be asked for).
    pub fn plan_emit(&mut self) -> Vec<Route> {
        let mut emitted = self.emit_routes();
        // Train services are read off the finished track, not off the planning steps.
        // Triangles where lines meet at a wide angle (owner ruling 2026-11-19).
        let lines_end = self.args.existing_pinned_rail_routes.len() + emitted.len();
        let chords = self.triangle_chords(&emitted);
        emitted.extend(chords);
        self.drop_turned_spurs(&mut emitted, lines_end);
        self.ask_services(&emitted);
        emitted
    }

    /// The built network's routes, station to station.
    fn emit_routes(&mut self) -> Vec<Route> {
        // `economy` is read by continuingFirst while emit writes `memo.laid`: held outside the memo meanwhile.
        let economy = self.args.memo.economy.take().expect("planEconomy ran");
        let world = &self.world;
        let built = &self.built;
        let built_graph = built.built_graph.as_ref().expect("planBuilt ran");
        let mut cf = ContinuingFirst {
            g: built_graph,
            settlement_by_cell: &world.settlement_by_cell,
            built_links: &built.built_links,
            economy: &economy,
            rail_from: FxHashMap::default(),
            search: RailMetersSearch::default(),
        };
        let mut continuing_first = |station: u32, first: u32, others: &[u32]| cf.call(station, first, others);
        let settlement_by_cell = |c: u32| world.settlement_by_cell.get(&c).copied();
        let chain_traffic = |a: u32, b: u32| built.chain_traffic.get(&(a, b)).copied();
        let crossing = &self.route_line.crossing_tangent;
        let crossing_tangent = |station: u32, far: u32| crossing.get(&station).and_then(|v| v.iter().find(|w| w.far == far)).map(|w| w.dir);
        let stretches: Vec<&[u32]> = world.chain_list.iter().map(|c| c.chain.as_slice()).collect();
        let emitted = emit_station_to_station_routes(EmitRailArgs {
            state: self.args.state,
            rail_graph: built_graph,
            settlement_by_cell: &settlement_by_cell,
            node_nx: &world.nodes.nx,
            node_ny: &world.nodes.ny,
            pinned_edges: &world.pinned_edges,
            existing_pinned_rail_routes: self.args.existing_pinned_rail_routes,
            start_route_id: self.args.start_route_id,
            chain_traffic: &chain_traffic,
            busiest_tonnes: economy.busiest_tonnes,
            lay_rules: &world.lay_rules,
            crossing_tangent: &crossing_tangent,
            continuing_first: &mut continuing_first,
            station_stretches: &stretches,
            memo: &mut self.args.memo,
            ground: self.args.ground,
            laid_ground: &mut self.args.laid_ground,
        });
        self.args.memo.economy = Some(economy);
        emitted
    }

    /// The curves of the triangles at junctions where lines meet at a wide angle.
    fn triangle_chords(&self, emitted: &[Route]) -> Vec<Route> {
        let existing = self.args.existing_pinned_rail_routes;
        let by_id = &self.world.settlement_by_id;
        let interchange = |id: u32| by_id.get(&id).is_some_and(|s| is_major_place(s, self.args.water_port_ids));
        let rr: Vec<&Route> = existing.iter().chain(emitted.iter()).collect();
        let limits = DetourLimits {
            neighbour_km: RAIL_PLAN_RULES.neighbour_km,
            neighbour_detour: RAIL_PLAN_RULES.neighbour_detour,
            far_km: RAIL_PLAN_RULES.far_km,
            far_detour: RAIL_PLAN_RULES.far_detour,
            through_deg: RAILWAY_ENGINEERING_RULES.max_rendered_vertex_deflection_deg,
        };
        let kept = &mut self.args.memo.detours.borrow_mut();
        junction_triangle_chords(self.args.state, &rr, self.args.start_route_id + emitted.len() as u32, &interchange, &limits, kept)
    }

    /// A spur no line can run onto: a stretch off a line to a dead end where a train off it would
    /// turn more than a right angle onto every other track at its junction (read 15 km out). A spur
    /// dropped takes its triangle's curves (the routes from `lines_end` on, pinned routes counted) with it.
    fn drop_turned_spurs(&mut self, emitted: &mut Vec<Route>, lines_end: usize) {
        let existing = self.args.existing_pinned_rail_routes;
        let ne = existing.len();
        let drop = {
            let routes: Vec<&Route> = existing.iter().chain(emitted.iter()).collect();
            let mut routes_at: FxHashMap<i32, Vec<usize>> = FxHashMap::default();
            for (k, r) in routes.iter().enumerate().take(lines_end) {
                for id in [r.from_settlement_id, r.to_settlement_id] {
                    routes_at.entry(id).or_default().push(k);
                }
            }
            let mut drop: FxHashSet<usize> = FxHashSet::default();
            for k in ne..lines_end {
                let r = routes[k];
                for (end, j) in [(r.from_settlement_id, r.to_settlement_id), (r.to_settlement_id, r.from_settlement_id)] {
                    if self.spur_turns_away(&routes, &routes_at, &drop, k, (end, j)) {
                        self.drop_spur(&routes, k, (end, j), lines_end, &mut drop);
                    }
                }
            }
            drop
        };
        let mut k = ne;
        emitted.retain(|_| {
            let keep = !drop.contains(&k);
            k += 1;
            keep
        });
    }

    /// Whether route `k`, a spur from junction `j` to dead end `end`, turns over a right angle onto
    /// every other track still at `j` (never the only other track off a capital's two-station line).
    fn spur_turns_away(&self, routes: &[&Route], routes_at: &FxHashMap<i32, Vec<usize>>, drop: &FxHashSet<usize>, k: usize, (end, j): (i32, i32)) -> bool {
        let len_at = |id: i32| routes_at.get(&id).map_or(0, |v| v.len());
        if len_at(end) != 1 || self.args.spur_exempt.contains(&(end as u32)) {
            return false;
        }
        let others: Vec<usize> = routes_at.get(&j).map_or(Vec::new(), |v| v.iter().copied().filter(|&x| x != k && !drop.contains(&x)).collect());
        if others.is_empty() {
            return false;
        }
        let sj = self.world.settlement_by_id[&(j as u32)];
        // At a capital, dropping the only other track off a 2-track terminus would leave a lone 2-station ping-pong line.
        if sj.administrative_tier == AdministrativeTier::Capital && others.len() == 1 && {
            let o = routes[others[0]];
            len_at(if o.from_settlement_id == j { o.to_settlement_id } else { o.from_settlement_id }) == 1
        } {
            return false;
        }
        // Carrying on from the spur into track x turns 180° less the angle between them.
        let mine = heading_at(sj, routes[k], 15.0);
        !others.iter().any(|&x| dot(mine, heading_at(sj, routes[x], 15.0)) <= 0.0)
    }

    /// Drops spur `k` (reported, its first step off junction `j` kept so the next plan may join
    /// `end` some other way) and the triangle curves at `end`.
    fn drop_spur(&mut self, routes: &[&Route], k: usize, (end, j): (i32, i32), lines_end: usize, drop: &mut FxHashSet<usize>) {
        let sj = self.world.settlement_by_id[&(j as u32)];
        let se = self.world.settlement_by_id[&(end as u32)];
        let why = format!("spur {}–{}: every way on turns over a right angle", sj.name, se.name);
        self.report.skipped.push(SkippedLine { target_id: end as u32, why, score: 0.0 });
        drop.insert(k);
        let mesh = &self.args.state.mesh;
        let path = &routes[k].cell_path;
        if path.len() >= 2 {
            let (a, b) = if path[0] == sj.cell_id { (path[0], path[1]) } else { (path[path.len() - 1], path[path.len() - 2]) };
            for he in mesh.cell_neighbor_offsets[a as usize]..mesh.cell_neighbor_offsets[a as usize + 1] {
                if mesh.cell_neighbor_ids[he as usize] == b {
                    self.args.spur_steps.push(SpurStep { end: end as u32, he });
                }
            }
        }
        for (x, xr) in routes.iter().enumerate().skip(lines_end) {
            if xr.from_settlement_id == end || xr.to_settlement_id == end {
                drop.insert(x);
            }
        }
    }

    /// Passenger services read off the track, then trains a day for each and the goods services
    /// over the same track; where the network is planned several times over, only the last plan's
    /// services are wanted, so they are left for the caller to ask for.
    fn ask_services(&mut self, emitted: &[Route]) {
        if self.args.memo.services_on_ask == Some(true) {
            self.args.memo.services_asked = Some(ServicesAsked { bulk_ids: self.calls.bulk_ids.clone() });
            return;
        }
        let state = self.args.state;
        let water_port_ids = self.args.water_port_ids;
        let existing = self.args.existing_pinned_rail_routes;
        let rr: Vec<&Route> = existing.iter().chain(emitted.iter()).collect();
        let passenger = derive_rail_services(state, &rr, water_port_ids);
        self.emit.rail_services =
            Some(with_service_levels(state, &passenger, &rr, water_port_ids, &self.calls.bulk_ids, &VICTORIAN_RAIL_PARAMS));
    }
}
