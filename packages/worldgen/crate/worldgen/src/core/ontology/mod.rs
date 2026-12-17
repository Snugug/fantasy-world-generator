//! Port of packages/core/src/ontology.ts (barrel) and the ontology/ directory.

pub mod compute_settlement_tech_level;
pub mod historical_architectural_styles;
pub mod religion;
pub mod institution_style_labels_1;
pub mod institution_style_labels_2;
pub mod resolve_style_default_wall_topology;
pub mod river;
pub mod route;

pub use compute_settlement_tech_level::*;
pub use historical_architectural_styles::*;
pub use religion::*;
pub use institution_style_labels_2::*;
pub use resolve_style_default_wall_topology::*;
pub use river::*;
pub use route::*;
