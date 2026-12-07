//! Port of packages/generator/src/rail-services.ts.
//!
//! The train services of a rail network (the modules are in rail/services*.rs).

pub use super::rail::services::derive_rail_services;
pub use super::rail::services_geometry::leaving_direction;
pub use super::rail::services_rules::{JUNCTION_RUN_ON_MAX_TURN_DEG, SERVICE_LENGTH_RULES, THROUGH_RUNNING_MAX_TURN_DEG};
