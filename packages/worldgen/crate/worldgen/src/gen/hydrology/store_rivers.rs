//! Finalizes `state.rivers` after river evolution (waterbodies and landmass_polygons are already
//! extracted before `evolve_main_stems` so deltas and estuaries align with the fractal coastline).

use super::cell_runoff::HydrologyCellRunoff;
use super::major_basins::HydrologyMajorBasins;
use crate::core::WorldState;

pub fn store_evolved_rivers(state: &mut WorldState, _mb: HydrologyMajorBasins, cr: HydrologyCellRunoff) {
    state.rivers = cr.rivers;
}
