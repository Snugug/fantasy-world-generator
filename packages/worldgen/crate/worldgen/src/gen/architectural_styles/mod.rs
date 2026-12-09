//! Port of packages/generator/src/architectural-styles.ts (barrel) and the architectural-styles/
//! directory.

pub mod architectural_style_specs_1;
pub mod architectural_style_specs_10;
pub mod architectural_style_specs_11;
pub mod architectural_style_specs_12;
pub mod architectural_style_specs_13;
pub mod architectural_style_specs_2;
pub mod architectural_style_specs_3;
pub mod architectural_style_specs_4;
pub mod architectural_style_specs_5;
pub mod architectural_style_specs_6;
pub mod architectural_style_specs_7;
pub mod architectural_style_specs_8;
pub mod architectural_style_specs_9;
pub mod select_style_signature_institutions;
pub mod ward;

pub use architectural_style_specs_13::architectural_style_specs;
pub use select_style_signature_institutions::*;
pub use ward::{
    ArchitecturalStyleSpec, ContourAlignment, HabitatPreference, HabitationMode, KinshipStructure,
    ShorelineConformance, SignatureInstitutionContext, SignatureInstitutionRule, SiteCondition, StreetNetworkPattern,
    TileAnchorRule, WardPlacementRule, WardSpatialScoring,
};
