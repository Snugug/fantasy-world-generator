//! Port of packages/generator/src/cultures.ts (barrel) and the cultures/ directory.
//!
//! Not ported yet: `recomputeCultures`.

pub mod alloc_culture_id;
pub mod build_architectural_spheres;
pub mod culture_by_id;
pub mod culture_step_multiplier;
pub mod final_subsumed;
pub mod generate_cultures;
pub mod generate_cultures_spread;
pub mod is_style_biomically_plausible;
pub mod pinned_cultures;
pub mod project_cultures_to_cells;
pub mod resolve_settlement_architecture;
pub mod score_cell_habitability;
pub mod score_style_ecological_fit;
pub mod slot_counts;

pub use generate_cultures::generate_cultures;
pub use generate_cultures_spread::generate_cultures_spread;
pub use is_style_biomically_plausible::{
    count_adjacent_ocean_cells, is_hard_biome_style, is_style_biomically_plausible, HARD_BIOME_STYLES,
};
pub use project_cultures_to_cells::project_cultures_to_cells;
pub use resolve_settlement_architecture::resolve_settlement_architecture;
pub use score_cell_habitability::{is_cell_too_close, score_cell_habitability};
