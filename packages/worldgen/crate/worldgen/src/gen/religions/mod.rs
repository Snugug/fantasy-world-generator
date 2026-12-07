//! Port of packages/generator/src/religions.ts (barrel) and the religions/ directory.

pub mod assign_state_religions;
pub mod compute_pilgrimage_traffic;
pub mod compute_raw_influences;
pub mod ecological_compatibility;
pub mod generate_religions;
pub mod normalize_settlement_shares;
pub mod pick_paradigm_for_hearth;
pub mod project_religions_to_cells;
pub mod seed_founding_religions;
pub mod spawn_emergent_religions;

pub use generate_religions::{generate_religions, recompute_religions};
pub use project_religions_to_cells::project_religions_to_cells;
