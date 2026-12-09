//! Port of packages/generator/src/rail-economics.ts.
//!
//! What a railway costs and earns, and how much of it a polity builds (design §10, rail round 3).
//! See the TS file for the sources of each figure.

use crate::core::{Route, RouteMedium, LandRouteSurface, TradeGood, WorldState};
use crate::gen::det_geo::haversine_meters;
use crate::gen::economy_trade::{
    build_demand, settlement_cost_matrices, EconSettlement, GoodTonnes, SettlementGoods, TrafficClass, TransportEdge,
    TransportGraph, TransportMode, TransportPaths,
};
use crate::gen::road_economy::bordering_capital_pairs;
use fmg_js::collections::js_map;
use fmg_js::{JsMap, JsObject};
use rustc_hash::{FxHashMap, FxHashSet};

/// `RAIL_ECONOMICS.terrainCost`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TerrainCost {
    pub level: f64,
    pub foothill: f64,
    pub mountain: f64,
}

/// The type of `RAIL_ECONOMICS` (fields in TS order).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RailEconomics {
    /// Main-line rail a polity may have, as a share of its paved road length, by `railMaturity`.
    pub share_by_maturity: &'static [(f64, f64)],
    /// Cost per tonne per km by rail, in the trail-km equivalents of MODE_COST_PER_TONNE_KM.
    pub cost_per_tonne_km: f64,
    /// Per tonne, loading or unloading at a station.
    pub station_transfer_cost: f64,
    /// How sharply traffic chooses between rail and the way it goes today.
    pub mode_choice_exponent: f64,
    /// Cost of a kilometre of line by ground, in kilometres of level line.
    pub terrain_cost: TerrainCost,
    /// A step at or over this grade is foothill ground; at or over the next, mountain ground.
    pub foothill_grade: f64,
    pub mountain_grade: f64,
    /// A kilometre of tunnel costs this many kilometres of level line, times the ground factor.
    pub tunnel_cost_factor: f64,
    /// Upkeep of tunnel against surface line, and the surface line's upkeep capitalised as a share of its cost.
    pub tunnel_upkeep_factor: f64,
    pub surface_upkeep_share: f64,
    /// Grade inside a tunnel, as a share of the ruling gradient.
    pub tunnel_grade_share: f64,
    /// A cap is "about" its length: a tunnel this share over it is still built.
    pub tunnel_cap_tolerance: f64,
    /// Longest single tunnel, km, by `railMaturity`.
    pub tunnel_cap_km_by_maturity: &'static [(f64, f64)],
    /// A tunnelling people's tunnels cost this share and may be this many times longer.
    pub tunneller_cost_factor: f64,
    pub tunneller_cap_factor: f64,
    /// Ground with more yearly rain than this is wet ground for a tunnel.
    pub wet_ground_precip_mm: f64,
    /// Culture architectural styles that mark a tunnelling people.
    pub tunneller_styles: &'static [&'static str],
}

pub const RAIL_ECONOMICS: RailEconomics = RailEconomics {
    share_by_maturity: &[(0.0, 0.05), (0.5, 0.5), (1.0, 1.0)],
    cost_per_tonne_km: 0.04,
    station_transfer_cost: 8.0,
    mode_choice_exponent: 4.0,
    terrain_cost: TerrainCost { level: 1.0, foothill: 2.0, mountain: 3.0 },
    foothill_grade: 0.006,
    mountain_grade: 0.015,
    tunnel_cost_factor: 4.0,
    tunnel_upkeep_factor: 3.0,
    surface_upkeep_share: 0.5,
    tunnel_grade_share: 0.8,
    tunnel_cap_tolerance: 0.05,
    tunnel_cap_km_by_maturity: &[(0.0, 1.0), (0.5, 5.0), (1.0, 15.0)],
    tunneller_cost_factor: 0.5,
    tunneller_cap_factor: 2.0,
    wet_ground_precip_mm: 1400.0,
    tunneller_styles: &["subterranean-hold"],
};

fn interpolate(table: &[(f64, f64)], x: f64) -> f64 {
    let last = table[table.len() - 1];
    let first = table[0];
    let v = fmg_js::min(last.0, fmg_js::max(first.0, if x.is_finite() { x } else { first.0 }));
    for i in 0..table.len() - 1 {
        let (x0, y0) = table[i];
        let (x1, y1) = table[i + 1];
        if v <= x1 {
            return y0 + ((y1 - y0) * (v - x0)) / (x1 - x0);
        }
    }
    last.1
}

/// Main-line rail length a polity may have per unit of its paved road length, at `maturity` (0..1).
pub fn rail_share(maturity: f64) -> f64 {
    interpolate(RAIL_ECONOMICS.share_by_maturity, maturity)
}

/// Longest single tunnel, metres, at `maturity` (0..1), for a tunnelling people or not.
pub fn tunnel_cap_meters(maturity: f64, tunneller: bool) -> f64 {
    interpolate(RAIL_ECONOMICS.tunnel_cap_km_by_maturity, maturity)
        * 1000.0
        * (if tunneller { RAIL_ECONOMICS.tunneller_cap_factor } else { 1.0 })
}

/// Metres of a step that run underground when the step is too steep to climb in the open.
pub fn tunnel_meters_of_step(rise_meters: f64, run_meters: f64, tunnel_grade: f64) -> f64 {
    let rise = rise_meters.abs();
    if !(run_meters > 0.0) || !(rise > 0.0) {
        return 0.0;
    }
    let slope = rise / run_meters;
    if slope <= tunnel_grade {
        return 0.0;
    }
    run_meters * (1.0 - tunnel_grade / slope)
}

/// How much dearer a metre of open line is on ground of sustained grade `slope` than on the level.
pub fn stage1_grade_penalty(slope: f64, onset: f64) -> f64 {
    let over = fmg_js::max(0.0, slope - onset);
    1.0 + fmg_js::math::pow(slope / 0.013, 2.1) + fmg_js::math::pow(over / 0.007, 3.2) * 0.65
}

/// Cost of a kilometre of surface line on a step of this grade, in kilometres of level line.
pub fn terrain_cost_factor(grade: f64) -> f64 {
    if grade >= RAIL_ECONOMICS.mountain_grade {
        return RAIL_ECONOMICS.terrain_cost.mountain;
    }
    if grade >= RAIL_ECONOMICS.foothill_grade {
        return RAIL_ECONOMICS.terrain_cost.foothill;
    }
    RAIL_ECONOMICS.terrain_cost.level
}

/// Cost of a kilometre of tunnel, in kilometres of level line.
pub fn tunnel_cost_factor(ground_factor: f64, tunneller: bool) -> f64 {
    let drive = RAIL_ECONOMICS.tunnel_cost_factor
        * ground_factor
        * (if tunneller { RAIL_ECONOMICS.tunneller_cost_factor } else { 1.0 });
    drive + (RAIL_ECONOMICS.tunnel_upkeep_factor - 1.0) * RAIL_ECONOMICS.surface_upkeep_share
}

/// Tonnes a year per kilometre-of-level-line of cost.
pub fn line_score(tonnes: f64, cost_km: f64) -> f64 {
    if cost_km > 0.0 {
        tonnes / cost_km
    } else {
        0.0
    }
}

/// Share of a pair's traffic that goes by rail.
pub fn share_by_rail(rail_cost: f64, present_cost: f64) -> f64 {
    if !(present_cost > 0.0) {
        return 0.0;
    }
    if !present_cost.is_finite() {
        return 1.0;
    }
    let ratio = rail_cost / present_cost;
    let squared = ratio * ratio;
    1.0 / (1.0 + squared * squared)
}

/// Per-tonne cost of a journey of `rail_km` by rail, station to station.
pub fn rail_journey_cost(rail_km: f64) -> f64 {
    2.0 * RAIL_ECONOMICS.station_transfer_cost + RAIL_ECONOMICS.cost_per_tonne_km * rail_km
}

#[derive(Clone, Debug, PartialEq)]
pub struct RailDemandPair {
    pub a: u32,
    pub b: u32,
    pub tonnes: f64,
    pub cls: TrafficClass,
    /// What the pair's traffic pays per tonne today, by the cheapest of road, river and sea.
    pub present_cost: f64,
}

/// `RailEconomy`. The TS `presentCost` closure is the method `present_cost` (it reads `index` and
/// the goods cost matrix).
#[derive(Clone, Debug)]
pub struct RailEconomy {
    /// Every demand pair between two settlements, with its present cost.
    pub pairs: Vec<RailDemandPair>,
    /// Settlement id -> indices into `pairs`.
    pub pairs_of: JsMap<u32, Vec<usize>>,
    /// Tonnes a year on the busiest land route or water lane (the scale of `Route.traffic`).
    pub busiest_tonnes: f64,
    index: FxHashMap<u32, usize>,
    goods: Vec<Vec<f64>>,
}

impl RailEconomy {
    /// What a tonne pays today between two settlements by the cheapest of road, river and sea
    /// (Infinity if no way or an unknown id).
    pub fn present_cost(&self, a: u32, b: u32) -> f64 {
        match (self.index.get(&a), self.index.get(&b)) {
            (Some(&i), Some(&j)) => self.goods[i][j],
            _ => f64::INFINITY,
        }
    }
}

/// `{ ...JsObject }` of a settlement's economy goods record, as the road economy's `GoodTonnes`
/// (same key order).
fn good_tonnes_of(o: &JsObject<f64>) -> GoodTonnes {
    let mut g = GoodTonnes::new();
    for (k, &v) in o.iter() {
        let good = TradeGood::from_js(&k).expect("economy record keys are trade goods");
        g.set(good, v);
    }
    g
}

/// The demand between settlements and what each pair pays today, from the state and the land, sea
/// and river routes.
pub fn build_rail_economy(state: &WorldState, routes: &[Route]) -> RailEconomy {
    let (graph, neighbour_pairs) = rail_economy_graph(state, routes);
    rail_economy_on(state, graph, &neighbour_pairs)
}

/// What `build_rail_economy` reads of the routes: the transport graph and the neighbour pairs.
/// (The settlements' nodes come first, the same for every call on a world.)
fn rail_economy_graph(state: &WorldState, routes: &[Route]) -> (TransportGraph, Vec<[u32; 2]>) {
    // Lengths are measured here: a fresh generation has not filled `lengthMeters` yet.
    let r_planet = state.meta.planet_radius_meters;
    let length_km = |r: &Route| -> f64 {
        let mut m = 0.0;
        let c = &r.coordinates;
        let mut i = 0;
        while i + 3 < c.len() {
            m += haversine_meters(c[i] as f64, c[i + 1] as f64, c[i + 2] as f64, c[i + 3] as f64, r_planet);
            i += 2;
        }
        m / 1000.0
    };
    let mut settlements: Vec<&crate::core::Settlement> = state.settlements.iter().collect();
    fmg_js::sort::sort_by(&mut settlements, |x, y| x.id as f64 - y.id as f64);
    // `nodeOfCell`: only looked up and counted.
    let mut node_of_cell: FxHashMap<u32, usize> = FxHashMap::default();
    let mut node_at = |cell: u32| -> usize {
        let len = node_of_cell.len();
        *node_of_cell.entry(cell).or_insert(len)
    };
    let mut node_of_settlement: JsMap<u32, usize> = js_map();
    // (`cellOfSettlement` is filled but never read in the TS: omitted.)
    for s in &settlements {
        let n = node_at(s.cell_id);
        node_of_settlement.insert(s.id, n);
    }
    let mut edges: Vec<TransportEdge> = Vec::new();
    let mut neighbour_keys: FxHashSet<(i32, i32)> = FxHashSet::default();
    let mut neighbour_pairs: Vec<[u32; 2]> = Vec::new();
    for r in routes {
        if r.to_rural_site_id.is_some() {
            continue;
        }
        if r.medium == RouteMedium::Land && r.surface.is_some() {
            let a = node_at(r.cell_path[0]);
            let b = node_at(r.cell_path[r.cell_path.len() - 1]);
            // Paved or not is all rail reads of a road's surface.
            if a != b {
                edges.push(TransportEdge {
                    id: edges.len(),
                    a,
                    b,
                    length_km: length_km(r),
                    mode: if r.surface == Some(LandRouteSurface::PavedRoad) {
                        TransportMode::PavedRoad
                    } else {
                        TransportMode::UnpavedRoad
                    },
                });
            }
            let lo = r.from_settlement_id.min(r.to_settlement_id);
            let hi = r.from_settlement_id.max(r.to_settlement_id);
            if lo != hi && neighbour_keys.insert((lo, hi)) {
                neighbour_pairs.push([lo as u32, hi as u32]);
            }
        } else if r.medium == RouteMedium::Sea || r.medium == RouteMedium::River {
            let a = u32::try_from(r.from_settlement_id).ok().and_then(|id| node_of_settlement.get(&id).copied());
            let b = u32::try_from(r.to_settlement_id).ok().and_then(|id| node_of_settlement.get(&id).copied());
            if let (Some(a), Some(b)) = (a, b) {
                if a != b {
                    edges.push(TransportEdge {
                        id: edges.len(),
                        a,
                        b,
                        length_km: length_km(r),
                        mode: if r.medium == RouteMedium::Sea { TransportMode::Sea } else { TransportMode::River },
                    });
                }
            }
        }
    }
    let graph = TransportGraph { node_count: node_of_cell.len(), edges, node_of_settlement };
    (graph, neighbour_pairs)
}

/// The rest of `build_rail_economy`, on the graph read off the routes.
fn rail_economy_on(state: &WorldState, graph: TransportGraph, neighbour_pairs: &[[u32; 2]]) -> RailEconomy {
    let mut settlements: Vec<&crate::core::Settlement> = state.settlements.iter().collect();
    fmg_js::sort::sort_by(&mut settlements, |x, y| x.id as f64 - y.id as f64);
    let ids: Vec<u32> = settlements.iter().map(|s| s.id).collect();
    let index: FxHashMap<u32, usize> = ids.iter().enumerate().map(|(i, &id)| (id, i)).collect();
    let mut paths = TransportPaths::new(&graph);
    let matrices = settlement_cost_matrices(&graph, &ids, &mut paths);
    let goods: Vec<SettlementGoods> = settlements
        .iter()
        .map(|s| SettlementGoods {
            production: good_tonnes_of(&s.economy.production),
            demand: good_tonnes_of(&s.economy.demand),
            surplus_deficit: good_tonnes_of(&s.economy.surplus_deficit),
        })
        .collect();
    let econ: Vec<EconSettlement<'_>> = settlements
        .iter()
        .zip(goods.iter())
        .map(|(s, g)| EconSettlement {
            id: s.id,
            polity_id: s.polity_id,
            tier: s.administrative_tier,
            population: s.population,
            goods: g,
        })
        .collect();
    let goods_cost = |a: u32, b: u32| -> f64 { matrices.goods[index[&a]][index[&b]] };
    let market_cost = |a: u32, b: u32| -> f64 { matrices.market[index[&a]][index[&b]] };
    let demand = build_demand(&econ, &goods_cost, &bordering_capital_pairs(state), neighbour_pairs, &market_cost);

    let mut pairs: Vec<RailDemandPair> = Vec::new();
    let mut pairs_of: JsMap<u32, Vec<usize>> = js_map();
    for p in &demand {
        if p.from_id == p.to_id || !(p.tonnes > 0.0) {
            continue;
        }
        let present_cost =
            if p.cls == TrafficClass::Market { market_cost(p.from_id, p.to_id) } else { goods_cost(p.from_id, p.to_id) };
        let i = pairs.len();
        pairs.push(RailDemandPair { a: p.from_id, b: p.to_id, tonnes: p.tonnes, cls: p.cls, present_cost });
        pairs_of.entry(p.from_id).or_default().push(i);
        pairs_of.entry(p.to_id).or_default().push(i);
    }
    // The heaviest settlement's summed pairs is the scale used for rail traffic.
    let mut busiest_tonnes = 0.0;
    for list in pairs_of.values() {
        let mut t = 0.0;
        for &i in list {
            t += pairs[i].tonnes;
        }
        if t > busiest_tonnes {
            busiest_tonnes = t;
        }
    }
    drop(paths);
    RailEconomy { pairs, pairs_of, busiest_tonnes, index, goods: matrices.goods }
}

/// The economies built for one world, by the graph they were built on: `build_rail_economy` reads
/// nothing of the routes but that graph (and the world, the same for every call), so the same graph
/// gives the same economy. The last few are kept (the replanning reads the roads as they would be
/// after each plan's rail, often the same roads plan after plan).
#[derive(Default)]
pub struct RailEconomyCache {
    kept: Vec<(EconomyKey, std::rc::Rc<RailEconomy>)>,
}

/// The graph an economy was built on (edge lengths by their bits).
#[derive(PartialEq)]
struct EconomyKey {
    node_count: usize,
    edges: Vec<(usize, usize, u64, TransportMode)>,
    neighbour_pairs: Vec<[u32; 2]>,
}

const ECONOMIES_KEPT: usize = 3;

/// `buildRailEconomy(state, routes)`, through the world's cache.
pub fn build_rail_economy_kept(state: &WorldState, routes: &[Route], cache: &mut RailEconomyCache) -> std::rc::Rc<RailEconomy> {
    let (graph, neighbour_pairs) = rail_economy_graph(state, routes);
    let key = EconomyKey {
        node_count: graph.node_count,
        edges: graph.edges.iter().map(|e| (e.a, e.b, e.length_km.to_bits(), e.mode)).collect(),
        neighbour_pairs,
    };
    if let Some(i) = cache.kept.iter().position(|(k, _)| *k == key) {
        let hit = cache.kept.remove(i);
        let economy = hit.1.clone();
        cache.kept.push(hit);
        return economy;
    }
    let economy = std::rc::Rc::new(rail_economy_on(state, graph, &key.neighbour_pairs));
    if cache.kept.len() >= ECONOMIES_KEPT {
        cache.kept.remove(0);
    }
    cache.kept.push((key, economy.clone()));
    economy
}

/// Paved road length, km, by `${polityId}:${landmass}` (key `(polity_id, land_comp[u])`, insertion
/// order kept), each route step counted to the polity of the cell it leaves.
pub fn paved_km_by_polity_land(
    state: &WorldState,
    routes: &[Route],
    land_comp: &[i32],
    mut step_meters: impl FnMut(u32, u32) -> f64,
) -> JsMap<(u32, i32), f64> {
    let mut out: JsMap<(u32, i32), f64> = js_map();
    for r in routes {
        if r.medium != RouteMedium::Land || r.surface != Some(LandRouteSurface::PavedRoad) {
            continue;
        }
        let path = &r.cell_path;
        for i in 0..path.len().saturating_sub(1) {
            let u = path[i];
            let polity = state.cells.polity_id[u as usize] as u32;
            if polity == 0 {
                continue;
            }
            let key = (polity, land_comp[u as usize]);
            let add = step_meters(u, path[i + 1]) / 1000.0;
            let prev = out.get(&key).copied().unwrap_or(0.0);
            out.insert(key, prev + add);
        }
    }
    out
}
