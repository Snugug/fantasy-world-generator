//! Naming module (animism_spirit_spheres, build_markov_model, deity_epithets, generate_deity_set, generate_language_name, and related modules).

pub mod animism_spirit_spheres;
pub mod build_markov_model;
pub mod deity_epithets;
pub mod generate_deity_set;
pub mod generate_language_name;
pub mod generate_municipality_name;
pub mod generate_polity_name;
pub mod generate_province_name;
pub mod generate_religion_name;
pub mod generate_volcano_name;
pub mod run_markov_walk;
pub mod state_suffix_rules;

pub use generate_deity_set::generate_deity_set;
pub use generate_polity_name::{
    generate_burg_name, generate_markov_word, generate_polity_name, generate_river_name, NameSet, PolityNameOptions,
    ReligionNamingContext,
};
pub use generate_municipality_name::{generate_municipality_name, MunicipalityNamingOptions};
pub use generate_province_name::{generate_culture_ethnonym, generate_province_name, ProvinceNamingOptions};
pub use generate_language_name::{generate_language_name, LanguageNamingOptions};
pub use generate_religion_name::{generate_religion_name, generate_religion_tenets, CultureEthnonymOptions};
pub use generate_volcano_name::generate_volcano_name;
