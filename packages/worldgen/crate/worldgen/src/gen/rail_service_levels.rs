//! Port of packages/generator/src/rail-service-levels.ts.
//!
//! How many trains a day each service runs (the modules are in rail/service_levels*.rs).

pub use super::rail::service_levels::with_service_levels;
pub use super::rail::service_levels_goods::{busiest_section_goods_tonnes, derive_goods_services, goods_trains_per_day};
pub use super::rail::service_levels_passengers::{
    busiest_section_passengers, calibrated_demand_k, demand_k, express_trains_per_day, gravity_trips_per_day, is_main_line, km_along,
    passenger_trains_per_day, passengers_per_train, service_level_context, ServiceLevelContext, ServiceStops, DEMAND_CALIBRATION,
    DEMAND_MIN_KM,
};
