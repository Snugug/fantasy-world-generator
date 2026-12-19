//! Income per head (see PROSPERITY_*), from a settlement's own fields; 0 people earn 0 per head.

use super::{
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
    paving_budgets, settlement_cost_matrices, weighted_traffic, AssignmentResult, DemandPair, EconSettlement, GoodTonnes,
    HinterlandScores, SettlementGoods, TrafficByClass, TransportMode, TransportPaths, UpgradeDecision, UpgradeTier,
};
use crate::gen::land_network::LandNetwork;
use crate::gen::road_graph::RoadEdgeKey;
use fmg_js::JsObject;
use rustc_hash::FxHashMap;
use std::collections::BTreeMap;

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

/// What a run of the road economy reads on every pass and does not change.
struct EconomyWorld<'a> {
    state: &'a WorldState,
    lanes: &'a [WaterLane],
    river_threshold: f64,
    /// The settlements in id order.
    settlements: Vec<&'a Settlement>,
    settlement_ids: Vec<u32>,
    /// Position of each settlement in `settlement_ids`.
    index: FxHashMap<u32, usize>,
    hinterland: FxHashMap<u32, HinterlandScores>,
    base: FxHashMap<u32, f64>,
    border_pairs: Vec<[u32; 2]>,
    link_order: Vec<usize>,
    neighbour_pairs: Vec<[u32; 2]>,
}

/// What the passes carry from one to the next (besides the network and the goods).
#[derive(Default)]
struct EconomyProgress {
    population: FxHashMap<u32, f64>,
    prosperity: FxHashMap<u32, f64>,
    inputs_available: FxHashMap<u32, GoodTonnes>,
    pairs: Vec<DemandPair>,
    committed_paving: BTreeMap<u32, f64>,
    decisions: Vec<UpgradeDecision>,
    searches_per_pass: Vec<u32>,
    last_cart_weight: FxHashMap<u32, f64>,
}

/// The traffic of the final assignment over the finished network.
struct FinalTraffic {
    throughput: FxHashMap<u32, f64>,
    edge_traffic: FxHashMap<RoadEdgeKey, TrafficByClass>,
    lane_traffic: BTreeMap<(bool, i32, i32), TrafficByClass>,
}

impl<'a> EconomyWorld<'a> {
    fn new(state: &'a WorldState, net: &LandNetwork, lanes: &'a [WaterLane], river_threshold: f64) -> Self {
        let mut settlements: Vec<&Settlement> = state.settlements.iter().collect();
        settlements.sort_by_key(|a| a.id);
        let settlement_ids: Vec<u32> = settlements.iter().map(|s| s.id).collect();
        let hinterland = compute_hinterland_scores(state);
        let base = compute_base_populations(state, &hinterland);
        let border_pairs = bordering_capital_pairs(state);
        let link_order = links_by_id(net);
        let neighbour_pairs: Vec<[u32; 2]> = link_order
            .iter()
            .map(|&li| [net.links[li].from_settlement_id, net.links[li].to_settlement_id])
            .collect();
        let index: FxHashMap<u32, usize> = settlement_ids.iter().enumerate().map(|(i, &id)| (id, i)).collect();
        Self { state, lanes, river_threshold, settlements, settlement_ids, index, hinterland, base, border_pairs, link_order, neighbour_pairs }
    }

    /// The population each settlement starts with: its own when pinned, else its base.
    fn starting_population(&self) -> FxHashMap<u32, f64> {
        let mut population: FxHashMap<u32, f64> = FxHashMap::default();
        for s in &self.settlements {
            population.insert(s.id, if s.pinned { s.population } else { self.base[&s.id] });
        }
        population
    }

    /// The settlements as the trade model sees them this pass.
    fn econ_settlements<'g>(&self, population: &FxHashMap<u32, f64>, goods: &'g FxHashMap<u32, SettlementGoods>) -> Vec<EconSettlement<'g>> {
        self.settlements
            .iter()
            .map(|s| EconSettlement {
                id: s.id,
                polity_id: s.polity_id,
                tier: s.administrative_tier,
                population: population[&s.id],
                goods: &goods[&s.id],
            })
            .collect()
    }

    /// Works out this pass's demand `pairs` and assigns it over the network as it stands.
    /// Returns each link's weighted traffic for the cart-road step.
    fn cart_weights(&self, net: &LandNetwork, econ: &[EconSettlement<'_>], pairs: &mut Vec<DemandPair>) -> FxHashMap<u32, f64> {
        let (state, index) = (self.state, &self.index);
        let mut cart_weight: FxHashMap<u32, f64> = FxHashMap::default();
        let transport: TransportBuild = build_transport(net, state, self.lanes, self.river_threshold);
        let mut paths = TransportPaths::new(&transport.graph);
        let matrices = settlement_cost_matrices(&transport.graph, &self.settlement_ids, &mut paths);
        *pairs = build_demand(
            econ,
            &|a, b| matrices.goods[index[&a]][index[&b]],
            &self.border_pairs,
            &self.neighbour_pairs,
            &|a, b| matrices.market[index[&a]][index[&b]],
        );
        let first = assign_traffic(&transport.graph, pairs, &mut paths);
        for &li in &self.link_order {
            let link = &net.links[li];
            cart_weight.insert(
                link.id as u32,
                weighted_traffic(&link_traffic(state, &link.cells, &transport, &first), UpgradeTier::UnpavedRoad),
            );
        }
        cart_weight
    }

    /// Assigns the pass's demand again, over the network with its new cart roads, and (when
    /// `pave`) runs the paved-road step on that traffic. Adds the step's searches to `searches`.
    fn assign_and_pave(&self, net: &mut LandNetwork, econ: &[EconSettlement<'_>], progress: &mut EconomyProgress, pave: bool, searches: &mut u32) -> AssignmentResult {
        let (state, river_threshold) = (self.state, self.river_threshold);
        let transport = build_transport(net, state, self.lanes, river_threshold);
        let mut paths = TransportPaths::new(&transport.graph);
        paths.precompute_for_pairs(&transport.graph, &progress.pairs);
        let assignment = assign_traffic(&transport.graph, &progress.pairs, &mut paths);
        if pave {
            let mut paved_weight: FxHashMap<u32, f64> = FxHashMap::default();
            for &li in &self.link_order {
                let link = &net.links[li];
                paved_weight.insert(
                    link.id as u32,
                    weighted_traffic(&link_traffic(state, &link.cells, &transport, &assignment), UpgradeTier::PavedRoad),
                );
            }
            drop(paths);
            drop(transport);
            let budgets = paving_budgets(econ, &progress.prosperity);
            let paved = run_paved_step(state, net, &paved_weight, &budgets, &mut progress.committed_paving, river_threshold);
            *searches += paved.searches;
            progress.decisions.extend(paved.decisions);
        }
        assignment
    }

    /// Grows each settlement on the trade passing through it, and sets its prosperity and the
    /// goods it has to work with on the next pass.
    fn grow_settlements(&self, assignment: &AssignmentResult, goods: &FxHashMap<u32, SettlementGoods>, progress: &mut EconomyProgress) {
        let settlements = &self.settlements;
        let mut next_population: Vec<(u32, f64)> = Vec::with_capacity(settlements.len());
        let mut next_prosperity: FxHashMap<u32, f64> = FxHashMap::default();
        let mut next_inputs: FxHashMap<u32, GoodTonnes> = FxHashMap::default();
        for s in settlements {
            let thr = assignment.throughput.get(&s.id).copied().unwrap_or(0.0);
            let b = self.base[&s.id];
            let pop = if s.pinned {
                s.population
            } else {
                b * (1.0 + f64::min(TRADE_GROWTH_CAP, thr / (b * TRADE_GROWTH_THROUGHPUT_PER_BASE)))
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
        for (id, v) in next_population {
            progress.population.insert(id, v);
        }
        progress.prosperity = next_prosperity;
        progress.inputs_available = next_inputs;
    }

    /// One pass: demand, traffic, the cart and (when `pave`) paved upgrades, tidying and growth.
    fn run_pass(&self, net: &mut LandNetwork, goods: &mut FxHashMap<u32, SettlementGoods>, progress: &mut EconomyProgress, pave: bool) {
        let (state, river_threshold) = (self.state, self.river_threshold);
        let mut searches = 0u32;
        *goods = compute_production_and_demand(state, &progress.population, &progress.prosperity, &progress.inputs_available, &self.hinterland);
        let goods = &*goods;
        let econ = self.econ_settlements(&progress.population, goods);

        let cart_weight = self.cart_weights(net, &econ, &mut progress.pairs);
        let cart = run_cart_step(state, net, &cart_weight, river_threshold);
        progress.last_cart_weight = cart_weight;
        searches += cart.searches;
        progress.decisions.extend(cart.decisions);

        let assignment = self.assign_and_pave(net, &econ, progress, pave, &mut searches);

        tidy_roads(state, net, river_threshold);

        self.grow_settlements(&assignment, goods, progress);
        drop(econ);
        progress.searches_per_pass.push(searches);
    }

    /// Assigns the last pass's demand over the finished network.
    fn final_traffic(&self, net: &LandNetwork, pairs: &[DemandPair]) -> FinalTraffic {
        let lanes = self.lanes;
        let transport = build_transport(net, self.state, lanes, self.river_threshold);
        let mut paths = TransportPaths::new(&transport.graph);
        paths.precompute_for_pairs(&transport.graph, pairs);
        let assignment = assign_traffic(&transport.graph, pairs, &mut paths);
        let mut edge_traffic = FxHashMap::default();
        for (&key, &id) in &transport.edge_of_mesh_edge {
            edge_traffic.insert(key, assignment.edge_traffic[id]);
        }
        let mut lane_traffic: BTreeMap<(bool, i32, i32), TrafficByClass> = BTreeMap::new();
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
        FinalTraffic { throughput, edge_traffic, lane_traffic }
    }
}

/// The road economy: three passes of demand, traffic, cart and paved upgrades and growth, then the
/// post roads and the final assignment. Takes the land network and returns it in the result.
pub fn run_road_economy(
    state: &WorldState,
    mut net: LandNetwork,
    lanes: &[WaterLane],
    river_threshold: f64,
) -> RoadEconomyResult {
    let world = EconomyWorld::new(state, &net, lanes, river_threshold);
    let mut progress = EconomyProgress { population: world.starting_population(), ..Default::default() };
    let mut goods: FxHashMap<u32, SettlementGoods> = FxHashMap::default();

    for pass in 0..ECONOMY_PASSES {
        world.run_pass(&mut net, &mut goods, &mut progress, pass >= FIRST_PAVING_PASS);
    }

    let post_roads = build_post_roads(state, &mut net, lanes, &progress.last_cart_weight, river_threshold);
    tidy_roads(state, &mut net, river_threshold);
    let traffic = world.final_traffic(&net, &progress.pairs);

    RoadEconomyResult {
        net,
        population: progress.population,
        prosperity: progress.prosperity,
        goods,
        throughput: traffic.throughput,
        edge_traffic: traffic.edge_traffic,
        lane_traffic: traffic.lane_traffic,
        decisions: progress.decisions,
        post_roads,
        searches_per_pass: progress.searches_per_pass,
    }
}
