//! Port of packages/generator/src/city/site-context/build-city-site-context.ts.

use super::get_world_water_index::{CityCaches, CitySiteContext};
use crate::core::{Settlement, WorldState};

/// `buildCitySiteContext(state, settlement)`; the TS per-settlement context cache is not needed
/// (each settlement's context is built once per synthesis).
pub fn build_city_site_context<'a>(
    _state: &'a WorldState,
    _settlement: &'a Settlement,
    _caches: &'a CityCaches,
) -> CitySiteContext<'a> {
    todo!("site-context port")
}
