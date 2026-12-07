//! Port of packages/generator/src/road-economy/run-road-economy.ts (the part the settlement-ontology
//! stage reaches: `incomePerHead`, `prosperityFromIncome`).

use super::build_transport::{
    good_value, PROSPERITY_BASE, PROSPERITY_HALF_INCOME_PER_HEAD, PROSPERITY_MAX, PROSPERITY_MIN, PROSPERITY_RANGE,
    TRADE_MARGIN,
};
use super::reroute_onto_existing_road::clamp;
use crate::core::{trade_good_spec, TRADE_GOODS};
use fmg_js::JsObject;

/// Income per head (see PROSPERITY_*), from a settlement's own fields; 0 people earn 0 per head.
/// `production` is a `GoodTonnes` record keyed by trade good.
pub fn income_per_head(production: &JsObject<f64>, throughput: f64, population: f64) -> f64 {
    if !(population > 0.0) {
        return 0.0;
    }
    let mut value = TRADE_MARGIN * throughput;
    for &g in TRADE_GOODS {
        value += production.get(g.as_str()).copied().unwrap_or(0.0) * good_value(trade_good_spec(g).value_to_weight);
    }
    value / population
}

/// The single prosperity function (road economy and settlement ontology).
pub fn prosperity_from_income(production: &JsObject<f64>, throughput: f64, population: f64) -> f64 {
    let iph = income_per_head(production, throughput, population);
    let lift = (PROSPERITY_RANGE * iph) / (iph + PROSPERITY_HALF_INCOME_PER_HEAD);
    clamp(PROSPERITY_MIN, PROSPERITY_MAX, PROSPERITY_BASE + lift)
}
