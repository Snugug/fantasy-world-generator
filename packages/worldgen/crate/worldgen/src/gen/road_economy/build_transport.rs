//! Port of packages/generator/src/road-economy/build-transport.ts (the part the settlement-ontology
//! stage reaches: the prosperity constants and `GOOD_VALUE`).

use crate::core::TradeGoodValueToWeight;

pub const PROSPERITY_MIN: f64 = 0.18;
pub const PROSPERITY_MAX: f64 = 0.98;
pub const PROSPERITY_BASE: f64 = 0.3;
pub const PROSPERITY_RANGE: f64 = 0.5;
pub const PROSPERITY_HALF_INCOME_PER_HEAD: f64 = 1.5;

/// `GOOD_VALUE[valueToWeight]`.
pub fn good_value(v: TradeGoodValueToWeight) -> f64 {
    match v {
        TradeGoodValueToWeight::Bulk => 1.0,
        TradeGoodValueToWeight::Medium => 4.0,
        TradeGoodValueToWeight::High => 25.0,
    }
}

pub const TRADE_MARGIN: f64 = 0.25;
