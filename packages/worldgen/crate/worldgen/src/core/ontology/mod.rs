//! Ontology module (compute_settlement_tech_level, historical_architectural_styles, religion, civic_institution_labels, craft_institution_labels, and related modules).

pub mod compute_settlement_tech_level;
pub mod economy_maps;
pub mod historical_architectural_styles;
pub mod religion;
pub mod civic_institution_labels;
pub mod craft_institution_labels;
pub mod resolve_institution_label;
pub mod resolve_style_default_wall_topology;
pub mod river;
pub mod route;

pub use compute_settlement_tech_level::*;
pub use economy_maps::*;
pub use historical_architectural_styles::*;
pub use religion::*;
pub use resolve_institution_label::*;
pub use resolve_style_default_wall_topology::*;
pub use river::*;
pub use route::*;
