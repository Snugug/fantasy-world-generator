//! Port of packages/generator/src/subdivisions/generate-subdivisions.ts.

use super::muni_adjacency::subdivisions_muni_adjacency;
use super::preserved_municipalities::subdivisions_preserved_municipalities;
use super::preserved_provinces::subdivisions_preserved_provinces;
use crate::core::WorldState;

/// Deterministically partitions every polity into nested `Province` (capital + provincial seats)
/// and `Municipality` (province seat + municipal seats) subdivisions, populating
/// `WorldCells.provinceId`, `WorldCells.municipalityId`, `WorldState.provinces`,
/// `WorldState.municipalities`, and settlement back-references.
pub fn generate_subdivisions(state: &mut WorldState) {
    let mut preserved_provinces_part = subdivisions_preserved_provinces(state);
    let preserved_municipalities_part = subdivisions_preserved_municipalities(state, &mut preserved_provinces_part);
    subdivisions_muni_adjacency(state, preserved_provinces_part, preserved_municipalities_part);
}
