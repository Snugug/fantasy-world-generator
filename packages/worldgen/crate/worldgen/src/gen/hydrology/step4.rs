//! Finalizes `state.rivers` after river evolution (waterbodies and landmass_polygons are already
//! extracted before `hydrology_step3` so deltas and estuaries align with the fractal coastline).

use super::cell_runoff::HydrologyCellRunoff;
use super::major_basins::HydrologyMajorBasins;
use crate::core::WorldState;

pub fn hydrology_step4(state: &mut WorldState, _mb: HydrologyMajorBasins, cr: HydrologyCellRunoff) {
    state.rivers = cr.rivers;
}
