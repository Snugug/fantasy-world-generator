//! Port of packages/generator/src/road-graph/get-route-spatial-cache/find-terrain-deflected-land-crossing.ts
//! (the part the settlement-ontology stage reaches: `isDryLandCell`, `isOceanCell`).

use crate::core::WorldState;

pub fn is_dry_land_cell(state: &WorldState, c: usize) -> bool {
    state.cells.elevation_meters[c] >= 0.0 && state.cells.waterbody_id[c] == -1
}

pub fn is_ocean_cell(state: &WorldState, c: usize) -> bool {
    state.cells.waterbody_id[c] == 0 && state.cells.elevation_meters[c] < 0.0
}
