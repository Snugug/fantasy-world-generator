//! Transit hub, rail service path, and authoritative rail approach types for `RealizedSettlementGeometry`.

use fmg_js::js_string_enum;
use fmg_js::JsObject;
use serde::{Deserialize, Serialize};

/// The service id a station's trip train is drawn under (rule 9c of the plan: the trip working between
/// a depot station's exchange sidings and its depot is a train of its own, not one of the world's
/// services, which number from 1). One per station, from its town's id.
// Under 2^24 with any town id, so it survives a float32 vertex attribute.
pub const TRIP_SERVICE_ID_BASE: u32 = 1_000_000;

js_string_enum! {
    /// A station throat end (`'a' | 'b'`).
    pub enum RailThroatEnd {
        A = "a",
        B = "b",
    }
}

/// `CityRailServicePath.endBands`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct CityRailServiceEndBands {
    pub from: Option<[u32; 2]>,
    pub to: Option<[u32; 2]>,
}

/// One train service's way through a station on its assigned track (CityTransitHubs.railServices),
/// in local metres in its direction of travel.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CityRailServicePath {
    pub service_id: u32,
    pub from: Option<RailThroatEnd>,
    pub to: Option<RailThroatEnd>,
    pub pts: Vec<[f64; 2]>,
    pub end_weights: Vec<f64>,
    pub track_band: [u32; 2],
    pub end_bands: CityRailServiceEndBands,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub freight: Option<bool>,
}

/// `{ a: number; b: number }` throat-end distances.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct RailThroatEnds {
    pub a: f64,
    pub b: f64,
}

/// `CityTransitHubs.railServices`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CityTransitRailServices {
    pub throat_ends_m: RailThroatEnds,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route_ends: Option<JsObject<RailThroatEnd>>,
    pub paths: Vec<CityRailServicePath>,
}

/// Single-source-of-truth solved dry rail approach curve in local city meters (east, north),
/// replacing the macro route between `splice_meters` and `station_end_meters`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CityRailApproach {
    pub route_id: u32,
    pub end: RailThroatEnd,
    /// Exact point on the raw macro route (in local meters) where the outer line hands off C1-smoothly.
    pub splice_meters: [f64; 2],
    /// Raw station-side anchor on the macro route (the station rail node, or inner shared junction).
    pub station_end_meters: [f64; 2],
    /// Authoritative solved centerline ordered from `splice_meters` to the station throat end.
    pub pts: Vec<[f64; 2]>,
    /// When this route branches off a trunk inside the city approach zone, `pts[junction_idx]` is
    /// the exact junction point on the trunk's solved curve and `pts[junction_idx..]` matches the
    /// trunk to the throat end. Bare `rails` stops at `junction_idx`; `rail-services` uses all `pts`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub junction_idx: Option<u32>,
}

/// `CityTransitHubs.railApproaches`: solved approach curves valid while `throat_ends_m` matches
/// `rail_throat_ends_m`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CityTransitRailApproaches {
    pub throat_ends_m: RailThroatEnds,
    pub approaches: Vec<CityRailApproach>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CityTransitHubs {
    /// Radius (meters from settlement origin) where regional land highways hand off to city gate avenues.
    pub road_hand_off_radius_m: f64,
    /// Rail station track centerline point in local meters (east, north), or null if no rail.
    pub rail_hub_meters: Option<[f64; 2]>,
    /// True when rail passes through the city; false when it terminates here.
    pub rail_is_through: bool,
    /// Radius of smooth C1 rail deflection influence in local meters.
    pub rail_deflect_radius_m: f64,
    /// Station track axis in local meters (east = 0, CCW) and throat end distances.
    pub rail_axis_rad: f64,
    pub rail_throat_ends_m: RailThroatEnds,
    /// Station footprint rectangle corners in local meters.
    #[serde(default, skip_serializing_if = "Option::is_none", with = "fmg_js::jsb::field::absent_or_null")]
    pub rail_station_outline_m: Option<Option<Vec<[f64; 2]>>>,
    /// Train services along station tracks.
    #[serde(default, skip_serializing_if = "Option::is_none", with = "fmg_js::jsb::field::absent_or_null")]
    pub rail_services: Option<Option<CityTransitRailServices>>,
    /// Authoritative solved rail approach centerlines shared by Rust city generation and TS tile compilation.
    #[serde(default, skip_serializing_if = "Option::is_none", with = "fmg_js::jsb::field::absent_or_null")]
    pub rail_approaches: Option<Option<CityTransitRailApproaches>>,
    /// Maritime / river harbor dock approach point in local meters, or null if no harbor.
    pub harbor_hub_meters: Option<[f64; 2]>,
    /// Radius of smooth C1 sea-lane deflection influence in local meters.
    pub harbor_deflect_radius_m: f64,
    /// Skyport mooring point in local meters, or null if no skyport.
    pub skyport_hub_meters: Option<[f64; 2]>,
    /// Radius of smooth C1 airship deflection influence in local meters.
    pub skyport_deflect_radius_m: f64,
    /// Teleportation circle precinct point in local meters, or null if no teleportation hub.
    pub teleport_hub_meters: Option<[f64; 2]>,
    /// Radius of smooth C1 teleportation ley-line deflection influence in local meters.
    pub teleport_deflect_radius_m: f64,
}

/// `tripServiceIdFor(settlementId)`.
pub fn trip_service_id_for(settlement_id: u32) -> u32 {
    TRIP_SERVICE_ID_BASE + settlement_id
}

/// `isTripServiceId(id)`.
pub fn is_trip_service_id(id: u32) -> bool {
    id >= TRIP_SERVICE_ID_BASE
}
