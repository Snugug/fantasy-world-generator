//! Port of packages/generator/src/languages.ts (barrel) and the languages/ directory.
//!
//! Not ported yet: `recomputeLanguages`.

pub mod assign_official_languages;
pub mod compute_spoken_language_shares;
mod language_cell_dijkstra;
pub mod project_languages_to_cells;
pub mod resolve_culture_language_namebase;
pub mod retain_with_ancestors;
pub mod seed_languages;
mod seed_tongues;
pub mod secondary_languages;

pub use project_languages_to_cells::generate_languages_spread;
pub use resolve_culture_language_namebase::resolve_culture_language_namebase;
pub use seed_languages::seed_languages;
