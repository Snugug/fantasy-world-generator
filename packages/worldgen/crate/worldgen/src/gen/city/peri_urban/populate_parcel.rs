//! Port of packages/generator/src/city/peri-urban/populate-parcel.ts.

use super::build_peri_urban_belt_args::PeriUrbanBelt;

impl PeriUrbanBelt<'_, '_> {
    /// Part of `buildPeriUrbanBelt`: `populateParcel`.
    /// 6. Populate each clipped organic parcel with spatially realistic zoning & sizing.
    pub fn populate_parcel(&mut self, idx: usize) {
        self.populate_parcel_body(idx);
    }

    /// Populates every clipped parcel in turn.
    pub fn populate_all_parcels(&mut self) {
        for idx in 0..self.clipped_cells.len() {
            self.populate_parcel(idx);
        }
    }
}
