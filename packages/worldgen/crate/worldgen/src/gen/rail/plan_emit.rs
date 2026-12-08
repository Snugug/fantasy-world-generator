//! Port of packages/generator/src/rail/plan-emit.ts.
//!
//! The built network turned into routes: which track continues which at a station, interchanges,
//! and the traffic each stretch carries.

use std::f64::consts::PI;
use std::marker::PhantomData;

use rustc_hash::{FxHashMap, FxHashSet};

use crate::core::rail_stations::rail_era_params::VICTORIAN_RAIL_PARAMS;
use crate::core::{AdministrativeTier, RailService, Route, Settlement};
use crate::gen::det_math::det_cos;
use crate::gen::rail::emit::emit_station_to_station_routes;
use crate::gen::rail::emit_args::EmitRailArgs;
use crate::gen::rail::graph::PlanarRailGraphState;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_economy::{rail_meters_over, RailLinks};
use crate::gen::rail::plan_memo::ServicesAsked;
use crate::gen::rail::report::SkippedLine;
use crate::gen::rail::rules::{SpurStep, RAILWAY_ENGINEERING_RULES, RAIL_PLAN_RULES};
use crate::gen::rail::service_levels::with_service_levels;
use crate::gen::rail::services::derive_rail_services;
use crate::gen::rail::triangle_chords::{junction_triangle_chords, DetourLimits};
use crate::gen::rail_economics::RailEconomy;
use fmg_js::math::{hypot2, pow};
use fmg_js::{JsMap, JsSet};

/// `planEmit`'s part (`{ emitted }` is `plan_emit`'s return value).
#[derive(Default)]
pub struct PlanEmit<'a> {
    /// Where `memo.servicesOnAsk` is not set, the TS sets `state.railServices = services()`: the
    /// state is not mutable here, so the services are left for the caller. (The transport stage
    /// always plans with servicesOnAsk.)
    pub rail_services: Option<Vec<RailService>>,
    _p: PhantomData<&'a ()>,
}

/// `reachBeyond(station, first)`: settlements within reach beyond a station along the track whose first cell is `first`.
fn reach_beyond(g: &PlanarRailGraphState<'_>, settlement_by_cell: &FxHashMap<u32, &Settlement>, station: u32, first: u32) -> JsSet<u32> {
    let mut ids: JsSet<u32> = JsSet::default();
    let mut seen: FxHashSet<u32> = FxHashSet::default();
    seen.insert(station);
    seen.insert(first);
    let mut frontier = vec![first];
    let mut step = 0;
    while step < 40 && !frontier.is_empty() {
        let mut next: Vec<u32> = Vec::new();
        for &c in &frontier {
            if let Some(s) = settlement_by_cell.get(&c) {
                ids.insert(s.id);
            }
            if let Some(nbs) = g.node_neighbors.get(&c) {
                for &nb in nbs {
                    if !seen.contains(&nb) {
                        seen.insert(nb);
                        next.push(nb);
                    }
                }
            }
        }
        frontier = next;
        step += 1;
    }
    ids
}

/// The `continuingFirst` closure and what it captured.
struct ContinuingFirst<'c, 'a> {
    g: &'c PlanarRailGraphState<'a>,
    settlement_by_cell: &'c FxHashMap<u32, &'a Settlement>,
    built_links: &'c RailLinks,
    economy: &'c RailEconomy,
    /// `railFrom`: rail metres from a settlement to every other on the built network (a pure memo).
    rail_from: FxHashMap<u32, JsMap<u32, f64>>,
}

impl ContinuingFirst<'_, '_> {
    fn built_meters_from(&mut self, id: u32) -> &JsMap<u32, f64> {
        if !self.rail_from.contains_key(&id) {
            let m = rail_meters_over(self.built_links, id).meters;
            self.rail_from.insert(id, m);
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
        fmg_js::sort::v8_sort_copy(&mut sorted, |x, y| x as f64 - y as f64);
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

/// Whether a station is an interchange (`isInterchange`).
fn is_interchange(settlement_by_id: &FxHashMap<u32, &Settlement>, water_port_ids: &JsSet<u32>, id: u32) -> bool {
    let Some(s) = settlement_by_id.get(&id) else { return false };
    s.administrative_tier == AdministrativeTier::Capital
        || (s.population >= RAIL_PLAN_RULES.major_population
            && (s.administrative_tier == AdministrativeTier::Provincial || water_port_ids.contains(&s.id)))
}

impl<'a> Plan<'a> {
    /// `planEmit(...)`: returns `emitted`.
    pub fn plan_emit(&mut self) -> Vec<Route> {
        let state = self.args.state;
        let existing = self.args.existing_pinned_rail_routes;
        let start_route_id = self.args.start_route_id;
        let water_port_ids = self.args.water_port_ids;
        let spur_exempt = &self.args.spur_exempt;
        // `economy` is read by continuingFirst while emit writes `memo.laid`: held outside the memo meanwhile.
        let economy = self.args.memo.economy.take().expect("planEconomy ran");
        let mut emitted = {
            let world = &self.world;
            let built = &self.built;
            let built_graph = built.built_graph.as_ref().expect("planBuilt ran");
            let mut cf = ContinuingFirst {
                g: built_graph,
                settlement_by_cell: &world.settlement_by_cell,
                built_links: &built.built_links,
                economy: &economy,
                rail_from: FxHashMap::default(),
            };
            let mut continuing_first = |station: u32, first: u32, others: &[u32]| cf.call(station, first, others);
            let settlement_by_cell = |c: u32| world.settlement_by_cell.get(&c).copied();
            let chain_traffic = |a: u32, b: u32| built.chain_traffic.get(&(a, b)).copied();
            let crossing = &self.route_line.crossing_tangent;
            let crossing_tangent = |station: u32, far: u32| crossing.get(&station).and_then(|v| v.iter().find(|w| w.far == far)).map(|w| w.dir);
            let stretches: Vec<&[u32]> = world.chain_by_pair.values().map(|&i| world.chain_list[i].chain.as_slice()).collect();
            emit_station_to_station_routes(EmitRailArgs {
                state,
                rail_graph: built_graph,
                settlement_by_cell: &settlement_by_cell,
                node_nx: &world.nodes.nx,
                node_ny: &world.nodes.ny,
                pinned_edges: &world.pinned_edges,
                existing_pinned_rail_routes: existing,
                start_route_id,
                chain_traffic: &chain_traffic,
                busiest_tonnes: economy.busiest_tonnes,
                lay_rules: &world.lay_rules,
                crossing_tangent: &crossing_tangent,
                continuing_first: &mut continuing_first,
                station_stretches: &stretches,
                memo: &mut self.args.memo,
                ground: self.args.ground,
                laid_ground: &mut self.args.laid_ground,
            })
        };
        self.args.memo.economy = Some(economy);
        // Train services are read off the finished track, not off the planning steps.
        // Triangles where lines meet at a wide angle (owner ruling 2026-11-19).
        let n_emitted_before_chords = emitted.len();
        let chords = {
            let by_id = &self.world.settlement_by_id;
            let interchange = |id: u32| is_interchange(by_id, water_port_ids, id);
            let rr: Vec<&Route> = existing.iter().chain(emitted.iter()).collect();
            junction_triangle_chords(
                state,
                &rr,
                start_route_id + emitted.len() as u32,
                &interchange,
                &DetourLimits {
                    neighbour_km: RAIL_PLAN_RULES.neighbour_km,
                    neighbour_detour: RAIL_PLAN_RULES.neighbour_detour,
                    far_km: RAIL_PLAN_RULES.far_km,
                    far_detour: RAIL_PLAN_RULES.far_detour,
                    through_deg: RAILWAY_ENGINEERING_RULES.max_rendered_vertex_deflection_deg,
                },
            )
        };
        emitted.extend(chords);
        // A spur no line can run onto: a stretch off a line to a dead end where a train off it would
        // turn more than a right angle onto every other track at its junction (read 15 km out).
        // A spur dropped takes its triangle's curves with it.
        {
            let ne = existing.len();
            // Routes by their index in `[...existingPinnedRailRoutes, ...emitted]` (object identity).
            let route_at = |k: usize| -> &Route { if k < ne { &existing[k] } else { &emitted[k - ne] } };
            let is_chord = |k: usize| k >= ne + n_emitted_before_chords;
            let total = ne + emitted.len();
            let mut routes_at: FxHashMap<i32, Vec<usize>> = FxHashMap::default();
            for k in 0..total {
                if is_chord(k) {
                    continue;
                }
                let r = route_at(k);
                for id in [r.from_settlement_id, r.to_settlement_id] {
                    routes_at.entry(id).or_default().push(k);
                }
            }
            let by_id = &self.world.settlement_by_id;
            let heading_at = |r: &Route, id: i32, km: f64| -> [f64; 2] {
                let st = by_id[&(id as u32)];
                let c = &r.coordinates;
                let cf = |i: usize| c[i] as f64;
                let n = c.len() / 2;
                let fwd = pow(cf(0) - st.lon, 2.0) + pow(cf(1) - st.lat, 2.0) <= pow(cf(2 * n - 2) - st.lon, 2.0) + pow(cf(2 * n - 1) - st.lat, 2.0);
                let cos = det_cos((st.lat * PI) / 180.0);
                let mut v = [0.0, 0.0];
                for k in 1..n {
                    let i = if fwd { k } else { n - 1 - k };
                    v = [(cf(2 * i) - st.lon) * cos, cf(2 * i + 1) - st.lat];
                    if hypot2(v[0], v[1]) * 111.0 >= km {
                        break;
                    }
                }
                let l = hypot2(v[0], v[1]);
                let l = if fmg_js::truthy(l) { l } else { 1.0 };
                [v[0] / l, v[1] / l]
            };
            let len_at = |id: i32| routes_at.get(&id).map_or(0, |v| v.len());
            let mesh = &state.mesh;
            let mut drop: FxHashSet<usize> = FxHashSet::default();
            let mut skipped: Vec<SkippedLine> = Vec::new();
            let mut spur_steps: Vec<SpurStep> = Vec::new();
            for k in ne..ne + n_emitted_before_chords {
                let r = route_at(k);
                for (end, j) in [(r.from_settlement_id, r.to_settlement_id), (r.to_settlement_id, r.from_settlement_id)] {
                    if len_at(end) != 1 || spur_exempt.contains(&(end as u32)) {
                        continue;
                    }
                    let others: Vec<usize> = routes_at.get(&j).map_or(Vec::new(), |v| v.iter().copied().filter(|&x| x != k && !drop.contains(&x)).collect());
                    if others.is_empty() {
                        continue;
                    }
                    // At a capital, dropping the only other track off a 2-track terminus would leave a lone 2-station ping-pong line.
                    if by_id[&(j as u32)].administrative_tier == AdministrativeTier::Capital && others.len() == 1 && {
                        let o = route_at(others[0]);
                        len_at(if o.from_settlement_id == j { o.to_settlement_id } else { o.from_settlement_id }) == 1
                    } {
                        continue;
                    }
                    let mine = heading_at(r, j, 15.0);
                    // Carrying on from the spur into track x turns 180° less the angle between them.
                    if others.iter().any(|&x| {
                        let h = heading_at(route_at(x), j, 15.0);
                        mine[0] * h[0] + mine[1] * h[1] <= 0.0
                    }) {
                        continue;
                    }
                    let sj = by_id[&(j as u32)];
                    let se = by_id[&(end as u32)];
                    skipped.push(SkippedLine {
                        target_id: end as u32,
                        why: format!("spur {}–{}: every way on turns over a right angle", sj.name, se.name),
                        score: 0.0,
                    });
                    drop.insert(k);
                    // Its first step off the junction, so the next plan may join the town some other way.
                    let path = &r.cell_path;
                    let j_cell = sj.cell_id;
                    if path.len() >= 2 {
                        let (a, b) = if path[0] == j_cell { (path[0], path[1]) } else { (path[path.len() - 1], path[path.len() - 2]) };
                        for he in mesh.cell_neighbor_offsets[a as usize]..mesh.cell_neighbor_offsets[a as usize + 1] {
                            if mesh.cell_neighbor_ids[he as usize] == b {
                                spur_steps.push(SpurStep { end: end as u32, he });
                            }
                        }
                    }
                    for x in ne + n_emitted_before_chords..total {
                        let xr = route_at(x);
                        if xr.from_settlement_id == end || xr.to_settlement_id == end {
                            drop.insert(x);
                        }
                    }
                }
            }
            self.report.report.skipped.extend(skipped);
            self.args.spur_steps.extend(spur_steps);
            let mut k = ne;
            emitted.retain(|_| {
                let keep = !drop.contains(&k);
                k += 1;
                keep
            });
        }
        {
            // Passenger services read off the track, then trains a day for each and the goods services over the same track.
            let rr: Vec<&Route> = existing.iter().chain(emitted.iter()).collect();
            // Where the network is planned several times over, only the last plan's services are wanted:
            // the caller asks for them once it has its last plan.
            if self.args.memo.services_on_ask == Some(true) {
                self.args.memo.services_asked = Some(ServicesAsked {
                    rail_routes: rr.iter().map(|&r| r.clone()).collect(),
                    water_port_ids: water_port_ids.iter().copied().collect(),
                    bulk_ids: self.calls.bulk_ids.clone(),
                });
            } else {
                let passenger = derive_rail_services(state, &rr, water_port_ids);
                self.emit.rail_services =
                    Some(with_service_levels(state, &passenger, &rr, water_port_ids, &self.calls.bulk_ids, &VICTORIAN_RAIL_PARAMS));
            }
        }
        emitted
    }
}
