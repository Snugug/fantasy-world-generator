//! Port of packages/generator/src/languages.ts (barrel) and the languages/ directory.

pub mod assign_official_languages;
pub mod compute_spoken_language_shares;
pub mod project_languages_to_cells;

pub use project_languages_to_cells::{generate_languages_spread, project_languages_to_cells};
