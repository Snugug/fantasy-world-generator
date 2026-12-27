//! Hydrology orchestration: basins & lakes -> initial coastline polygons -> rivers, branching,
//! deltas, estuaries & waterfalls -> finalize state.

use super::cell_runoff::hydrology_cell_runoff;
use super::delta_prograde::prograde_delta_shelf_cells;
use super::extract_contour_polygons::landmass_polygons;
use super::major_basins::hydrology_major_basins;
use super::river_evolution::evolve_main_stems;
use super::store_rivers::store_evolved_rivers;
use crate::core::WorldState;

pub fn generate_hydrology(state: &mut WorldState) {
    let mut major_basins_part = hydrology_major_basins(state);
    let mut cell_runoff_part = hydrology_cell_runoff(state, &mut major_basins_part);

    // Prograde shallow coastal shelf cells seaward of major continental deltas BEFORE landmass
    // extraction so Nile/Mississippi-style delta fans genuinely protrude with full biomes & polities.
    prograde_delta_shelf_cells(state, &mut major_basins_part, &mut cell_runoff_part);

    // Extract waterbodies & initial fractal landmass polygons BEFORE river outlets/deltas/estuaries
    // so rivers intersect the exact rendered coastline.
    state.waterbodies = std::mem::take(&mut major_basins_part.waterbodies);
    state.landmass_polygons = landmass_polygons(state);

    evolve_main_stems(state, &major_basins_part, &mut cell_runoff_part);
    store_evolved_rivers(state, major_basins_part, cell_runoff_part);
}
