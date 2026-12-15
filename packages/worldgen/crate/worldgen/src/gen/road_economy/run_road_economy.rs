//! Port of packages/generator/src/road-economy/run-road-economy.ts.

use super::build_transport::{
    build_transport, good_value, raw_goods, TransportBuild, WaterLane, ECONOMY_PASSES, FIRST_PAVING_PASS,
    PROSPERITY_BASE, PROSPERITY_HALF_INCOME_PER_HEAD, PROSPERITY_MAX, PROSPERITY_MIN, PROSPERITY_RANGE,
    TRADE_GROWTH_CAP, TRADE_GROWTH_THROUGHPUT_PER_BASE, TRADE_MARGIN,
};
use super::find_upgrade_line::RoadEconomyResult;
use super::reroute_onto_existing_road::{build_post_roads, clamp, tidy_roads};
use super::run_paved_step::{bordering_capital_pairs, link_traffic, links_by_id, run_cart_step, run_paved_step};
use crate::core::{Settlement, TradeGood, WorldState, TRADE_GOODS, TRADE_GOOD_SPECS};
use crate::gen::economy_trade::{
    assign_traffic, build_demand, compute_base_populations, compute_hinterland_scores, compute_production_and_demand,
    paving_budgets, settlement_cost_matrices, weighted_traffic, DemandPair, EconSettlement, GoodTonnes, SettlementGoods,
    TrafficByClass, TransportMode, TransportPaths, UpgradeDecision, UpgradeTier,
};
use crate::gen::land_network::LandNetwork;
use fmg_js::collections::js_map;
use fmg_js::{JsMap, JsObject};
use rustc_hash::FxHashMap;

/// `production[g] ?? 0` on either form a `GoodTonnes` takes: the road economy's own, or a
/// settlement's `economy.production` object.
pub trait GoodLookup {
    fn good_or0(&self, g: TradeGood) -> f64;
}

impl GoodLookup for GoodTonnes {
    fn good_or0(&self, g: TradeGood) -> f64 {
        self.get_or0(g)
    }
}

impl GoodLookup for JsObject<f64> {
    fn good_or0(&self, g: TradeGood) -> f64 {
        self.get(g.as_str()).copied().unwrap_or(0.0)
    }
}

/// Income per head (see PROSPERITY_*), from a settlement's own fields; 0 people earn 0 per head.
pub fn income_per_head(production: &impl GoodLookup, throughput: f64, population: f64) -> f64 {
    if !(population > 0.0) {
        return 0.0;
    }
    let mut value = TRADE_MARGIN * throughput;
    for &g in TRADE_GOODS {
        value += production.good_or0(g) * good_value(TRADE_GOOD_SPECS[g as usize].value_to_weight);
    }
    value / population
}

/// The single prosperity function (road economy growth loop and settlement-commerce.ts).
pub fn prosperity_from_income(production: &impl GoodLookup, throughput: f64, population: f64) -> f64 {
    let iph = income_per_head(production, throughput, population);
    let lift = (PROSPERITY_RANGE * iph) / (iph + PROSPERITY_HALF_INCOME_PER_HEAD);
    clamp(PROSPERITY_MIN, PROSPERITY_MAX, PROSPERITY_BASE + lift)
}

/// The road economy: three passes of demand, traffic, cart and paved upgrades and growth, then the
/// post roads and the final assignment. Takes the land network and returns it in the result.
pub fn run_road_economy(
    state: &WorldState,
    mut net: LandNetwork,
    lanes: &[WaterLane],
    river_threshold: f64,
) -> RoadEconomyResult {
    let mut settlements: Vec<&Settlement> = state.settlements.iter().collect();
    fmg_js::sort::sort_by(&mut settlements, |a, b| a.id as f64 - b.id as f64);
    let settlement_ids: Vec<u32> = settlements.iter().map(|s| s.id).collect();
    let hinterland = compute_hinterland_scores(state);
    let base = compute_base_populations(state, &hinterland);
    let border_pairs = bordering_capital_pairs(state);
    let link_order = links_by_id(&net);
    let neighbour_pairs: Vec<[u32; 2]> = link_order
        .iter()
        .map(|&li| [net.links[li].from_settlement_id, net.links[li].to_settlement_id])
        .collect();

    let mut population: FxHashMap<u32, f64> = FxHashMap::default();
    for s in &settlements {
        population.insert(s.id, if s.pinned { s.population } else { base[&s.id] });
    }
    let mut prosperity: FxHashMap<u32, f64> = FxHashMap::default();
    let mut inputs_available: FxHashMap<u32, GoodTonnes> = FxHashMap::default();
    let mut goods: FxHashMap<u32, SettlementGoods> = FxHashMap::default();
    let mut pairs: Vec<DemandPair> = Vec::new();
    let mut committed_paving: JsMap<u32, f64> = js_map();
    let mut decisions: Vec<UpgradeDecision> = Vec::new();
    let mut searches_per_pass: Vec<u32> = Vec::new();
    let mut last_cart_weight: FxHashMap<u32, f64> = FxHashMap::default();

    let index: FxHashMap<u32, usize> = settlement_ids.iter().enumerate().map(|(i, &id)| (id, i)).collect();

    for pass in 0..ECONOMY_PASSES {
        let mut searches = 0u32;
        goods = compute_production_and_demand(state, &population, &prosperity, &inputs_available, &hinterland);
        let econ: Vec<EconSettlement<'_>> = settlements
            .iter()
            .map(|s| EconSettlement {
                id: s.id,
                polity_id: s.polity_id,
                tier: s.administrative_tier,
                population: population[&s.id],
                goods: &goods[&s.id],
            })
            .collect();

        let assignment;
        let mut cart_weight: FxHashMap<u32, f64> = FxHashMap::default();
        {
            let transport: TransportBuild = build_transport(&net, state, lanes, river_threshold);
            let mut paths = TransportPaths::new(&transport.graph);
            let matrices = settlement_cost_matrices(&transport.graph, &settlement_ids, &mut paths);
            pairs = build_demand(
                &econ,
                &|a, b| matrices.goods[index[&a]][index[&b]],
                &border_pairs,
                &neighbour_pairs,
                &|a, b| matrices.market[index[&a]][index[&b]],
            );
            let first = assign_traffic(&transport.graph, &pairs, &mut paths);
            for &li in &link_order {
                let link = &net.links[li];
                cart_weight.insert(
                    link.id as u32,
                    weighted_traffic(&link_traffic(state, &link.cells, &transport, &first), UpgradeTier::UnpavedRoad),
                );
            }
        }
        let cart = run_cart_step(state, &mut net, &cart_weight, river_threshold);
        last_cart_weight = cart_weight;
        searches += cart.searches;
        decisions.extend(cart.decisions);

        {
            let transport = build_transport(&net, state, lanes, river_threshold);
            let mut paths = TransportPaths::new(&transport.graph);
            paths.precompute_for_pairs(&transport.graph, &pairs);
            assignment = assign_traffic(&transport.graph, &pairs, &mut paths);
            if pass >= FIRST_PAVING_PASS {
                let mut paved_weight: FxHashMap<u32, f64> = FxHashMap::default();
                for &li in &link_order {
                    let link = &net.links[li];
                    paved_weight.insert(
                        link.id as u32,
                        weighted_traffic(&link_traffic(state, &link.cells, &transport, &assignment), UpgradeTier::PavedRoad),
                    );
                }
                drop(paths);
                drop(transport);
                let budgets = paving_budgets(&econ, &prosperity);
                let paved = run_paved_step(state, &mut net, &paved_weight, &budgets, &mut committed_paving, river_threshold);
                searches += paved.searches;
                decisions.extend(paved.decisions);
            }
        }

        tidy_roads(state, &mut net, river_threshold);

        let mut next_population: Vec<(u32, f64)> = Vec::with_capacity(settlements.len());
        let mut next_prosperity: FxHashMap<u32, f64> = FxHashMap::default();
        let mut next_inputs: FxHashMap<u32, GoodTonnes> = FxHashMap::default();
        for s in &settlements {
            let thr = assignment.throughput.get(&s.id).copied().unwrap_or(0.0);
            let b = base[&s.id];
            let pop = if s.pinned {
                s.population
            } else {
                b * (1.0 + fmg_js::min(TRADE_GROWTH_CAP, thr / (b * TRADE_GROWTH_THROUGHPUT_PER_BASE)))
            };
            next_population.push((s.id, pop));
            let production = &goods[&s.id].production;
            next_prosperity.insert(s.id, prosperity_from_income(production, thr, pop));
            let mut inputs = GoodTonnes::new();
            for g in raw_goods() {
                let t = production.get_or0(g);
                if t > 0.0 {
                    inputs.set(g, t);
                }
            }
            let empty = GoodTonnes::new();
            let arrived = assignment.arrivals.get(&s.id).unwrap_or(&empty);
            for &g in TRADE_GOODS {
                let t = arrived.get_or0(g);
                if t > 0.0 {
                    inputs.set(g, inputs.get_or0(g) + t);
                }
            }
            next_inputs.insert(s.id, inputs);
        }
        drop(econ);
        for (id, v) in next_population {
            population.insert(id, v);
        }
        prosperity = next_prosperity;
        inputs_available = next_inputs;
        searches_per_pass.push(searches);
    }

    let post_roads = build_post_roads(state, &mut net, lanes, &last_cart_weight, river_threshold);
    tidy_roads(state, &mut net, river_threshold);
    let transport = build_transport(&net, state, lanes, river_threshold);
    let mut paths = TransportPaths::new(&transport.graph);
    paths.precompute_for_pairs(&transport.graph, &pairs);
    let assignment = assign_traffic(&transport.graph, &pairs, &mut paths);
    let mut edge_traffic = FxHashMap::default();
    for (&key, &id) in &transport.edge_of_mesh_edge {
        edge_traffic.insert(key, assignment.edge_traffic[id]);
    }
    let mut lane_traffic: JsMap<(bool, i32, i32), TrafficByClass> = js_map();
    for (i, lane) in lanes.iter().enumerate() {
        let id = transport.lane_edge_ids[i];
        if id < 0 {
            continue;
        }
        let lo = lane.from_settlement_id.min(lane.to_settlement_id);
        let hi = lane.from_settlement_id.max(lane.to_settlement_id);
        let key = (lane.mode == TransportMode::Sea, lo, hi);
        let t = assignment.edge_traffic[id as usize];
        let acc = lane_traffic.entry(key).or_default();
        acc.market += t.market;
        acc.goods += t.goods;
        acc.state += t.state;
    }
    drop(paths);
    let throughput = assignment.throughput;
    drop(transport);

    RoadEconomyResult {
        net,
        population,
        prosperity,
        goods,
        throughput,
        edge_traffic,
        lane_traffic,
        decisions,
        post_roads,
        searches_per_pass,
    }
}
