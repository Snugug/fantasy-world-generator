//! Port of packages/generator/src/economy-trade.ts (barrel) and the economy-trade/ directory.

pub mod build_demand;
pub mod compute_hinterland_scores;
pub mod economy_tables;
pub mod compute_production_and_demand;
pub mod decide_paved_upgrades;
pub mod settlement_cost_matrices;
pub mod upgrade_decisions;

pub use build_demand::*;
pub use compute_hinterland_scores::*;
pub use economy_tables::*;
pub use compute_production_and_demand::*;
pub use decide_paved_upgrades::*;
pub use settlement_cost_matrices::*;
pub use upgrade_decisions::*;
