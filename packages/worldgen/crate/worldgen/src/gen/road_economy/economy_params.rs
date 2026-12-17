//! Road-economy parameters: pass counts, search and detour ratios, prosperity and trade-growth
//! constants, good values by value-to-weight, and the land surface ranking.

use crate::core::ValueToWeight;
use crate::gen::land_network::RoadSurface;

pub const ECONOMY_PASSES: usize = 3;

pub const FIRST_PAVING_PASS: usize = 1;

pub const UPGRADE_SEARCH_BOUND_RATIO: f64 = 2.5;

pub const REDUNDANT_DETOUR_RATIO: f64 = 1.75;

pub const REUSE_TRAVEL_SHARE: f64 = 0.8;

pub const SETTLEMENT_PULL_SHARE: f64 = 0.8;

pub const TRADE_GROWTH_CAP: f64 = 0.9;

pub const TRADE_GROWTH_THROUGHPUT_PER_BASE: f64 = 2.0;

pub const PROSPERITY_MIN: f64 = 0.18;

pub const PROSPERITY_MAX: f64 = 0.98;

pub const PROSPERITY_BASE: f64 = 0.3;

pub const PROSPERITY_RANGE: f64 = 0.5;

pub const PROSPERITY_HALF_INCOME_PER_HEAD: f64 = 1.5;

/// `GOOD_VALUE[valueToWeight]`.
pub fn good_value(v: ValueToWeight) -> f64 {
    match v {
        ValueToWeight::Bulk => 1.0,
        ValueToWeight::Medium => 4.0,
        ValueToWeight::High => 25.0,
    }
}

pub const TRADE_MARGIN: f64 = 0.25;

/// `SURFACE_RANK[s]`: order of land surfaces, lowest first.
pub fn surface_rank(s: RoadSurface) -> u8 {
    match s {
        RoadSurface::Trail => 0,
        RoadSurface::UnpavedRoad => 1,
        RoadSurface::PavedRoad => 2,
    }
}

/// `RAW_GOODS` of build-transport.ts (the same list as economy-trade's).
pub use crate::gen::economy_trade::raw_goods;
