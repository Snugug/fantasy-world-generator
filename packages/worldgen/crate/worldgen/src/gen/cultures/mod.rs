//! Port of packages/generator/src/cultures.ts (barrel) and the cultures/ directory.
//!
//! Ported so far: everything `generateCultures` reaches. `resolveSettlementArchitecture`,
//! `projectCulturesToCells` and `generateCulturesSpread` belong to later stages.

pub mod alloc_culture_id;
pub mod build_architectural_spheres;
pub mod culture_by_id;
pub mod culture_step_multiplier;
pub mod final_subsumed;
pub mod generate_cultures;
pub mod is_style_biomically_plausible;
pub mod pinned_cultures;
pub mod score_cell_habitability;
pub mod score_style_ecological_fit;
pub mod slot_counts;

pub use generate_cultures::generate_cultures;
pub use is_style_biomically_plausible::{count_adjacent_ocean_cells, is_hard_biome_style, is_style_biomically_plausible};
pub use score_cell_habitability::{is_cell_too_close, score_cell_habitability};
