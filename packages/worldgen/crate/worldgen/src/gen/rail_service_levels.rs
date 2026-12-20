//! Rail service levels for gen.

pub use super::rail::service_levels::with_service_levels;
pub use super::rail::service_levels_passengers::{
    busiest_section_passengers, express_trains_per_day, gravity_trips_per_day, is_main_line, km_along, ServiceLevelContext,
};
