//! Port of packages/generator/src/rail.ts (barrel) and the rail/ directory (the parts reached with
//! transport off).

pub mod commodities;

pub use commodities::{compute_settlement_commodity_profiles, SettlementCommodityProfile};
