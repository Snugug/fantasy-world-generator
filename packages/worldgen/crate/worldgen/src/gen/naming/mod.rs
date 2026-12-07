//! Port of packages/generator/src/naming.ts (barrel) and the naming/ directory.

pub mod build_markov_model;
pub mod generate_polity_name;
pub mod generate_province_name;
pub mod generate_religion_name;
pub mod generate_volcano_name;
pub mod run_markov_walk;

pub use generate_polity_name::{
    generate_burg_name, generate_markov_word, generate_polity_name, generate_river_name, NameSet, PolityNameOptions,
};
pub use generate_province_name::{
    generate_culture_ethnonym, generate_municipality_name, generate_province_name, MunicipalityNamingOptions,
    ProvinceNamingOptions, SubdivisionName,
};
pub use generate_religion_name::{generate_language_name, CultureEthnonymOptions, LanguageNamingOptions};
pub use generate_volcano_name::generate_volcano_name;
