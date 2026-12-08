//! Port of packages/generator/src/city/peri-urban/peri-urban-belt-part9.ts.

use super::build_peri_urban_belt_args::PeriUrbanBelt;

impl PeriUrbanBelt<'_, '_> {
    /// Part of `buildPeriUrbanBelt`: Set-up.
    pub fn peri_urban_belt_part9(&mut self) {
        for idx in 0..self.clipped_cells.len() {
            self.populate_parcel(idx);
        }
    }
}
