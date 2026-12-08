//! Port of packages/generator/src/city/wards-and-blocks/choose-ward-seed.ts.
//!
//! INTERFACE SETTLED BY THE CITY LEAD: `WardPartitionResult`.

use crate::core::{CityGroundArea, CityWardPolygon};
use crate::gen::city::geom_helpers::Pt;
use fmg_js::JsMap;

#[derive(Clone, Debug, PartialEq)]
pub struct WardPartitionResult {
    pub wards: Vec<CityWardPolygon>,
    pub ward_rings_by_id: JsMap<String, Vec<Pt>>,
    pub ground_areas: Vec<CityGroundArea>,
    pub plaza_center: Pt,
    pub plaza_radius_m: f64,
    pub plaza_ring: Vec<Pt>,
}
