//! Port of packages/generator/src/cultures.ts (barrel) and the cultures/ directory.

pub mod generate_cultures_spread;
pub mod is_style_biomically_plausible;
pub mod project_cultures_to_cells;
pub mod resolve_settlement_architecture;
pub mod score_style_ecological_fit;

pub use generate_cultures_spread::generate_cultures_spread;
pub use is_style_biomically_plausible::{count_adjacent_ocean_cells, is_style_biomically_plausible, HARD_BIOME_STYLES};
pub use project_cultures_to_cells::project_cultures_to_cells;
pub use resolve_settlement_architecture::resolve_settlement_architecture;
