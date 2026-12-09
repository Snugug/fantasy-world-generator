//! Port of packages/generator/src/city/peri-urban/near-mine-pit.ts.

use super::build_peri_urban_belt_args::PeriUrbanBelt;
use super::peri_urban_belt_populate_parcel_body_args::ParcelBody;
use fmg_js::math;

impl PeriUrbanBelt<'_, '_> {
    /// Part of `periUrbanBeltPopulateParcelBody`: `nearMinePit`.
    pub fn populate_parcel_body_near_mine_pit(&self, body: &ParcelBody) -> bool {
        // Rough upland grazing buffer right around a peri-urban mine pit (instead of prime plowed crops!)
        match self.mine_center {
            Some(mc) => math::hypot2(body.stats.cx - mc[0], body.stats.cy - mc[1]) < 185.0,
            None => false,
        }
    }
}
