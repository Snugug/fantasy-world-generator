//! Architectural style specifications, ward placement rules, and signature institution selection.

pub mod andean_and_pacific_specs;
pub mod east_asian_and_african_specs;
pub mod european_specs;
pub mod folk_fantasy_specs;
pub mod near_east_and_south_asian_specs;
pub mod north_and_mesoamerican_specs;
pub mod primordial_and_arcane_specs;
pub mod select_style_signature_institutions;
pub mod site_conditions;
pub mod ward;

pub use select_style_signature_institutions::*;
pub use ward::{
    ArchitecturalStyleSpec, SignatureInstitutionContext, StreetNetworkPattern, WardPlacementRule,
};
