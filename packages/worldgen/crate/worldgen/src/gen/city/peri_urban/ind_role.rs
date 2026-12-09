//! Port of packages/generator/src/city/peri-urban/ind-role.ts.

use super::build_peri_urban_belt_args::{IndustrialRole, PeriUrbanBelt};
use super::peri_urban_belt_populate_parcel_body_args::ParcelBody;

impl PeriUrbanBelt<'_, '_> {
    /// Part of `periUrbanBeltPopulateParcelBody`: `indRole`.
    pub fn populate_parcel_body_ind_role(&self, body: &ParcelBody) -> Option<IndustrialRole> {
        // Dedicated Peri-Urban Industrial Quarter / Railside Yard immediately outside the city walls
        self.industrial_cell_roles[body.idx]
    }
}
