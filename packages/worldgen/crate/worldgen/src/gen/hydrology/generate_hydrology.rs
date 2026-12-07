//! Port of packages/generator/src/hydrology/generate-hydrology.ts.

use super::cell_runoff::hydrology_cell_runoff;
use super::major_basins::hydrology_major_basins;
use super::step3::hydrology_step3;
use super::step4::hydrology_step4;
use crate::core::WorldState;

pub fn generate_hydrology(state: &mut WorldState) {
    let mut major_basins_part = hydrology_major_basins(state);
    let mut cell_runoff_part = hydrology_cell_runoff(state, &mut major_basins_part);
    hydrology_step3(state, &mut major_basins_part, &mut cell_runoff_part);
    hydrology_step4(state, major_basins_part, cell_runoff_part);
}
