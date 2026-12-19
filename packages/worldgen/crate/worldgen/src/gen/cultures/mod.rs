//! Port of packages/generator/src/cultures.ts (barrel) and the cultures/ directory.
//!
//! Not ported yet: `recomputeCultures`.

pub mod build_architectural_spheres;
mod color_and_name_cultures;
mod conquest_waves;
mod culture_stage_setup;
pub mod culture_step_multiplier;
pub mod culture_traits;
mod extinct_precursors;
mod final_cultures;
mod found_living_cultures;
pub mod generate_cultures;
pub mod generate_cultures_spread;
pub mod is_style_biomically_plausible;
mod plan_peoples;
pub mod project_cultures_to_cells;
pub mod resolve_settlement_architecture;
pub mod score_cell_habitability;
pub mod score_style_ecological_fit;
mod settle_early_peoples;
mod subsume_overrun_cultures;

pub use generate_cultures::generate_cultures;
pub use generate_cultures_spread::generate_cultures_spread;
pub use is_style_biomically_plausible::count_adjacent_ocean_cells;
pub use score_cell_habitability::{is_cell_too_close, score_cell_habitability};
