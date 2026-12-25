//! Economy trade module (build_demand, compute_hinterland_scores, economy_tables, compute_production_and_demand, decide_paved_upgrades, and related modules).

pub mod assign_traffic_direct;
pub mod build_demand;
mod goods_demand;
pub mod compute_hinterland_scores;
pub mod cost_only_search;
pub mod economy_tables;
pub mod compute_production_and_demand;
pub mod decide_paved_upgrades;
pub mod settlement_cost_matrices;
pub mod upgrade_decisions;

pub use assign_traffic_direct::assign_traffic_direct;
pub use build_demand::*;
pub use compute_hinterland_scores::*;
pub use cost_only_search::settlement_cost_matrices_only;
pub use economy_tables::*;
pub use compute_production_and_demand::*;
pub use decide_paved_upgrades::*;
pub use settlement_cost_matrices::*;
pub use upgrade_decisions::*;
