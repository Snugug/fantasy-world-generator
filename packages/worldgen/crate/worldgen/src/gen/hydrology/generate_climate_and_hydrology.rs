//! Port of packages/generator/src/hydrology/generate-climate-and-hydrology.ts.

use super::generate_hydrology::generate_hydrology;
use crate::core::WorldState;
use crate::gen::climate::generate_climate;

pub fn generate_climate_and_hydrology(state: &mut WorldState) {
    generate_climate(state);
    generate_hydrology(state);
}
