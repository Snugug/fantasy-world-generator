//! Port of packages/generator/src/rail-service-levels.ts.
//!
//! How many trains a day each service runs (the modules are in rail/service_levels*.rs).

pub use super::rail::service_levels::with_service_levels;
pub use super::rail::service_levels_passengers::{
    busiest_section_passengers, express_trains_per_day, gravity_trips_per_day, is_main_line, km_along, ServiceLevelContext,
};
