//! Port of packages/generator/src/road-economy/run-road-economy.ts.

use super::build_transport::{
    good_value, PROSPERITY_BASE, PROSPERITY_HALF_INCOME_PER_HEAD, PROSPERITY_MAX, PROSPERITY_MIN, PROSPERITY_RANGE,
    TRADE_MARGIN,
};
use super::reroute_onto_existing_road::clamp;
use crate::core::{TradeGood, TRADE_GOODS, TRADE_GOOD_SPECS};
use crate::gen::economy_trade::GoodTonnes;
use fmg_js::JsObject;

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
