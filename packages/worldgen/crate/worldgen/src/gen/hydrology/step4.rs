//! Port of packages/generator/src/hydrology/step4.ts.

use super::cell_runoff::HydrologyCellRunoff;
use super::extract_contour_polygons::extract_contour_polygons;
use super::major_basins::HydrologyMajorBasins;
use crate::core::{derive_seed, WorldState};

/// Part of `generateHydrology`: Set-up.
pub fn hydrology_step4(state: &mut WorldState, mb: HydrologyMajorBasins, cr: HydrologyCellRunoff) {
    state.waterbodies = mb.waterbodies;
    state.rivers = cr.rivers;
    let wb = &state.cells.waterbody_id;
    state.landmass_polygons =
        extract_contour_polygons(&state.meta, &state.mesh, |id| wb[id] != 0, derive_seed(mb.hydro_seed as f64, "landmass"));
}
