//! Port of packages/generator/src/city/street-networks/connect-key-landmarks.ts.

use super::raw_street_line::StreetNetworkResult;
use crate::core::CityLandmarkFeature;
use crate::gen::city::site_context::CitySiteContext;

pub fn street_network_connect_key_landmarks(
    _net: &mut StreetNetworkResult,
    _ctx: &CitySiteContext,
    _landmarks: &[CityLandmarkFeature],
) {
    todo!("street-networks port")
}
