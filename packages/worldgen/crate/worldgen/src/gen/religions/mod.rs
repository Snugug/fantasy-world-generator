//! Religions module (assign_holy_sites, assign_state_religions, cell_owner_flood, compute_pilgrimage_traffic, compute_raw_influences, and related modules).

mod assign_holy_sites;
pub mod assign_state_religions;
mod cell_owner_flood;
pub mod compute_pilgrimage_traffic;
pub mod compute_raw_influences;
pub mod ecological_compatibility;
pub mod generate_religions;
mod influence_travel_cost;
pub mod normalize_settlement_shares;
pub mod pick_paradigm_for_hearth;
pub mod project_religions_to_cells;
pub mod religion_lookups;
mod score_settlement_influence;
pub mod seed_founding_religions;
pub mod spawn_emergent_religions;
mod spawn_syncretic_religions;

pub use generate_religions::{generate_religions};
