//! Is inner (`IsInnerPart`, `populate_parcel_body_is_inner`) for peri urban.

use super::peri_urban_belt_populate_parcel_body_args::ParcelBody;

/// `periUrbanBeltPopulateParcelBodyIsInner`'s result.
pub struct IsInnerPart {
    pub is_inner: bool,
    pub near_river: bool,
    pub near_road: bool,
}

/// Part of `periUrbanBeltPopulateParcelBody`: `isInner`, `nearRiver`, `nearRoad`.
pub fn populate_parcel_body_is_inner(body: &ParcelBody) -> IsInnerPart {
    IsInnerPart { is_inner: body.ring_frac < 0.34, near_river: body.dist_river < 105.0, near_road: body.dist_road < 95.0 }
}
