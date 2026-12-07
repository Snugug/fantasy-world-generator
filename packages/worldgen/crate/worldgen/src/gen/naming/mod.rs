//! Port of packages/generator/src/naming.ts (barrel) and the naming/ directory.

pub mod animism_spirit_spheres;
pub mod build_markov_model;
pub mod generate_deity_set;
pub mod generate_polity_name;
pub mod generate_religion_name;
pub mod run_markov_walk;

pub use build_markov_model::PANTHEON_SPHERES;
pub use generate_deity_set::generate_deity_set;
pub use generate_polity_name::{generate_burg_name, generate_markov_word, ReligionNamingContext};
pub use generate_religion_name::{generate_religion_name, generate_religion_tenets};
