//! Port of packages/core/src/world-state/validate-settlement-invariants.ts (`createEmptyWorldCells`).

use super::create_default_generation_params::WorldCells;
use fmg_js::jsb::Typed;

pub fn create_empty_world_cells(cell_count: usize) -> WorldCells {
    let n = cell_count;
    WorldCells {
        elevation_meters: Typed::zeros(n),
        waterbody_id: Typed(vec![-1; n]),
        temp_mean_c: Typed::zeros(n),
        temp_seasonality_c: Typed::zeros(n),
        precip_mm: Typed::zeros(n),
        runoff_flux: Typed::zeros(n),
        biome_id: Typed::zeros(n),
        polity_id: Typed::zeros(n),
        province_id: Typed::zeros(n),
        municipality_id: Typed::zeros(n),
        culture_id: Typed::zeros(n),
        culture_share_offsets: Typed::zeros(n + 1),
        culture_share_ids: Typed::zeros(0),
        culture_share_weights: Typed::zeros(0),
        substrate_culture_id: Typed::zeros(n),
        substrate_strength: Typed::zeros(n),
        religion_id: Typed::zeros(n),
        religion_share_offsets: Typed::zeros(n + 1),
        religion_share_ids: Typed::zeros(0),
        religion_share_weights: Typed::zeros(0),
        plate_id: Typed::zeros(n),
        crust_type: Typed::zeros(n),
        seismic_hazard: Typed::zeros(n),
        language_id: Typed::zeros(n),
        language_share_offsets: Typed::zeros(n + 1),
        language_share_ids: Typed::zeros(0),
        language_share_weights: Typed::zeros(0),
        rural_land_use: Some(Typed::zeros(n)),
        pinned_mask: Typed::zeros(n),
    }
}
