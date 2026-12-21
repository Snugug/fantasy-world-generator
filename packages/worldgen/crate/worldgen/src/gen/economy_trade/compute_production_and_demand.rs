//! Compute production and demand (`TransportMode`, `TransportEdge`, `compute_production_and_demand`, `mode_cost_per_tonne_km`) for economy trade.

use super::{
    is_staple_good, manufactured_goods, raw_goods, workshop_share, GoodTonnes, HinterlandScores, SettlementGoods,
    DEFAULT_PROSPERITY, DEMAND_TONNES_PER_CAPITA, HINTERLAND_LABOUR_CAP, INPUT_TONNES_PER_OUTPUT, MANUFACTURED_GOODS_LEN,
    PROSPERITY_DEMAND_BASE, RAW_YIELD_TONNES_PER_WORKER, TONNES_PER_WORKSHOP_WORKER,
};
use crate::core::{AdministrativeTier, Settlement, TradeGood, ValueToWeight, WorldState, TRADE_GOODS, TRADE_GOOD_SPECS};
use rustc_hash::FxHashMap;

fn add_manufactured_production(
    hs: &HinterlandScores,
    capacity_share: f64,
    budget: &mut GoodTonnes,
    production: &mut GoodTonnes,
    demand: &mut GoodTonnes,
) {
    for good in manufactured_goods() {
        if (good == TradeGood::OliveOil && !hs.olive_eligible)
            || (good == TradeGood::Wine && !hs.wine_eligible)
            || (good == TradeGood::Cider && !hs.cider_eligible)
        {
            continue;
        }
        let inputs = TRADE_GOOD_SPECS[good as usize].inputs;
        let mut out = capacity_share;
        for &input in inputs {
            out = f64::min(out, budget.get_or0(input) / INPUT_TONNES_PER_OUTPUT);
        }
        if out <= 0.0 {
            continue;
        }
        production.set(good, out);
        for &input in inputs {
            let used = out * INPUT_TONNES_PER_OUTPUT;
            budget.set(input, budget.get_or0(input) - used);
            demand.set(input, demand.get_or0(input) + used);
        }
    }
}

/// Luxury demand multiplier for `TradeGood::Silk`, driven by affluent and elite wealth strata
/// (falling back to prosperity and administrative court tier before wealth shares are synthesized).
fn silk_luxury_demand_scale(s: &Settlement, pros: f64) -> f64 {
    let ws = s.economy.wealth_shares;
    let total = ws.destitute + ws.poor + ws.modest + ws.affluent + ws.elite;
    let upper_share = if total > 0.0 {
        (ws.affluent + 2.5 * ws.elite) / total
    } else {
        let tier_elite_boost = match s.administrative_tier {
            AdministrativeTier::Capital => 0.10,
            AdministrativeTier::Provincial => 0.05,
            AdministrativeTier::Municipal => 0.02,
            AdministrativeTier::None => 0.0,
        };
        (0.08 + pros * 0.12) + 2.5 * (0.02 + pros * 0.06 + tier_elite_boost)
    };
    (upper_share / 0.30).powf(1.5)
}

/// Tonnes per year of each good a settlement produces, consumes and has left over. An empty
/// `inputs_available` map means first pass. Keyed by settlement id (lookups only).
pub fn compute_production_and_demand(
    state: &WorldState,
    population: &FxHashMap<u32, f64>,
    prosperity: &FxHashMap<u32, f64>,
    inputs_available: &FxHashMap<u32, GoodTonnes>,
    hinterland: &FxHashMap<u32, HinterlandScores>,
) -> FxHashMap<u32, SettlementGoods> {
    let mut result = FxHashMap::default();
    let first_pass = inputs_available.is_empty();

    for s in &state.settlements {
        let pop = population.get(&s.id).copied().unwrap_or(s.population);
        let pros = prosperity.get(&s.id).copied().unwrap_or(DEFAULT_PROSPERITY);
        let labour = f64::min(pop, HINTERLAND_LABOUR_CAP);
        let hs = &hinterland[&s.id];

        let mut production = GoodTonnes::new();
        let mut demand = GoodTonnes::new();

        for good in raw_goods() {
            let t = hs.scores[good as usize] * labour * RAW_YIELD_TONNES_PER_WORKER[good as usize];
            if t > 0.0 {
                production.set(good, t);
            }
        }

        let mut budget: GoodTonnes = if first_pass {
            production.clone()
        } else {
            inputs_available.get(&s.id).cloned().unwrap_or_default()
        };
        let capacity_share =
            (pop * workshop_share(s.administrative_tier) * TONNES_PER_WORKSHOP_WORKER) / MANUFACTURED_GOODS_LEN as f64;
        if capacity_share > 0.0 {
            add_manufactured_production(hs, capacity_share, &mut budget, &mut production, &mut demand);
        }

        for &good in TRADE_GOODS {
            let scale = if is_staple_good(good) {
                1.0
            } else if good == TradeGood::SilkTextiles || good == TradeGood::RawSilk {
                silk_luxury_demand_scale(s, pros)
            } else {
                PROSPERITY_DEMAND_BASE + pros
            };
            demand.set(good, demand.get_or0(good) + pop * DEMAND_TONNES_PER_CAPITA[good as usize] * scale);
        }

        let mut surplus_deficit = GoodTonnes::new();
        for &good in TRADE_GOODS {
            surplus_deficit.set(good, production.get_or0(good) - demand.get_or0(good));
        }
        result.insert(s.id, SettlementGoods { production, demand, surplus_deficit });
    }
    result
}

// ---------------------------------------------------------------------------
// Transport graph, demand pairs and traffic assignment
// ---------------------------------------------------------------------------

/// `TransportMode`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TransportMode {
    Trail,
    UnpavedRoad,
    PavedRoad,
    River,
    Sea,
}

/// `MODE_COST_PER_TONNE_KM[mode]`.
pub fn mode_cost_per_tonne_km(mode: TransportMode) -> f64 {
    match mode {
        TransportMode::Trail => 1.0,
        TransportMode::UnpavedRoad => 0.5,
        TransportMode::PavedRoad => 0.33,
        TransportMode::River => 0.15,
        TransportMode::Sea => 0.08,
    }
}

pub const PORT_TRANSFER_COST: f64 = 150.0;

/// `SURFACE_CHANGE_COST`.
pub const SURFACE_CHANGE_COST_TRAIL_ROAD: f64 = 15.0;
pub const SURFACE_CHANGE_COST_CART_PAVED: f64 = 3.0;

/// `REACH_COST[valueToWeight]`.
pub fn reach_cost(v: ValueToWeight) -> f64 {
    match v {
        ValueToWeight::Bulk => 150.0,
        ValueToWeight::Medium => 500.0,
        ValueToWeight::High => 2500.0,
    }
}

pub const MARKET_TONNES_PER_CAPITA: f64 = 0.05;

pub const NEIGHBOUR_TONNES_PER_CAPITA: f64 = 0.06;

pub const MARKET_REFERENCE_COST: f64 = 150.0;

pub const MARKET_DECAY_EXPONENT: f64 = 2.0;

pub const STATE_TONNES_PER_CAPITA: f64 = 0.015;

/// `STATE_TIER_MULT[tier]`.
pub fn state_tier_mult(tier: AdministrativeTier) -> f64 {
    match tier {
        AdministrativeTier::Capital => 0.0,
        AdministrativeTier::Provincial => 3.0,
        AdministrativeTier::Municipal => 1.5,
        AdministrativeTier::None => 1.0,
    }
}

pub const BORDER_CAPITAL_TONNES_PER_CAPITA: f64 = 0.2;

pub const PASS_THROUGH_THROUGHPUT_SHARE: f64 = 0.25;

pub const MODE_CHANGE_THROUGHPUT_WEIGHT: f64 = 2.0;

pub const MIN_SHIPMENT_TONNES: f64 = 1e-9;

#[derive(Clone, Debug, PartialEq)]
pub struct TransportEdge {
    pub id: usize,
    pub a: usize,
    pub b: usize,
    pub length_km: f64,
    pub mode: TransportMode,
}

/// Nodes are dense indices. Settlements and road junctions are nodes.
#[derive(Clone, Debug)]
pub struct TransportGraph {
    pub node_count: usize,
    pub edges: Vec<TransportEdge>,
    pub node_of_settlement: FxHashMap<u32, usize>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct TrafficByClass {
    pub market: f64,
    pub goods: f64,
    pub state: f64,
}

/// `keyof TrafficByClass`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TrafficClass {
    Market,
    Goods,
    State,
}

impl TrafficByClass {
    #[inline]
    pub fn get_mut(&mut self, cls: TrafficClass) -> &mut f64 {
        match cls {
            TrafficClass::Market => &mut self.market,
            TrafficClass::Goods => &mut self.goods,
            TrafficClass::State => &mut self.state,
        }
    }
}

#[derive(Clone, Debug)]
pub struct EconSettlement<'a> {
    pub id: u32,
    pub polity_id: u32,
    pub tier: AdministrativeTier,
    pub population: f64,
    pub goods: &'a SettlementGoods,
}

#[derive(Clone, Debug, PartialEq)]
pub struct DemandPair {
    pub from_id: u32,
    pub to_id: u32,
    pub tonnes: f64,
    pub cls: TrafficClass,
    pub good: Option<TradeGood>,
}

pub fn is_water(mode: TransportMode) -> bool {
    mode == TransportMode::River || mode == TransportMode::Sea
}

/// Each node's edges, in the order of `graph.edges`.
#[derive(Clone, Debug)]
#[derive(Default)]
pub struct Adjacency {
    pub start: Vec<usize>,
    pub edge: Vec<usize>,
    pub other: Vec<usize>,
    pub cls: Vec<u8>,
    pub cost: Vec<f64>,
}

pub fn build_adjacency(graph: &TransportGraph) -> Adjacency {
    let mut by_node: Vec<Vec<usize>> = vec![Vec::new(); graph.node_count];
    for e in &graph.edges {
        by_node[e.a].push(e.id);
        if e.b != e.a {
            by_node[e.b].push(e.id);
        }
    }
    let mut start = vec![0usize; graph.node_count + 1];
    for n in 0..graph.node_count {
        start[n + 1] = start[n] + by_node[n].len();
    }
    let total = start[graph.node_count];
    let mut edge = Vec::with_capacity(total);
    let mut other = Vec::with_capacity(total);
    let mut cls = Vec::with_capacity(total);
    let mut cost = Vec::with_capacity(total);
    for (n, ids) in by_node.iter().enumerate() {
        for &eid in ids {
            let e = &graph.edges[eid];
            edge.push(eid);
            other.push(if e.a == n { e.b } else { e.a });
            cls.push(class_of_mode(e.mode));
            cost.push(e.length_km * mode_cost_per_tonne_km(e.mode));
        }
    }
    Adjacency { start, edge, other, cls, cost }
}

/// `CLASS_OF_MODE[mode]`: 0 trail, 1 cart road, 2 paved road, 3 water.
fn class_of_mode(mode: TransportMode) -> u8 {
    match mode {
        TransportMode::Trail => 0,
        TransportMode::UnpavedRoad => 1,
        TransportMode::PavedRoad => 2,
        TransportMode::River | TransportMode::Sea => 3,
    }
}

pub const WATER_CLASS: usize = 3;

pub const CLASSES: usize = 4;

fn class_change_cost(a: usize, b: usize) -> f64 {
    if a == b {
        return 0.0;
    }
    if a == WATER_CLASS || b == WATER_CLASS {
        return PORT_TRANSFER_COST;
    }
    if a == 0 || b == 0 {
        SURFACE_CHANGE_COST_TRAIL_ROAD
    } else {
        SURFACE_CHANGE_COST_CART_PAVED
    }
}

/// `CLASS_CHANGE_COST`: `classChangeCost(a, b)` at `a * CLASSES + b`.
pub fn class_change_cost_table() -> [f64; CLASSES * CLASSES] {
    let mut t = [0.0; CLASSES * CLASSES];
    for a in 0..CLASSES {
        for b in 0..CLASSES {
            t[a * CLASSES + b] = class_change_cost(a, b);
        }
    }
    t
}

/// Indexed by state = node * 4 + class of the arriving edge.
#[derive(Clone, Debug)]
pub struct ShortestPaths {
    pub dist: Vec<f64>,
    pub prev_state: Vec<i32>,
    pub prev_edge: Vec<i32>,
    pub used_water: Vec<u8>,
}
