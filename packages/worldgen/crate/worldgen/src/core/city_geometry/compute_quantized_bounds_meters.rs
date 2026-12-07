//! Port of packages/core/src/city-geometry/compute-quantized-bounds-meters.ts.

use super::city_poly_role::{
    CityBuildingFootprint, CityFortNode, CityGroundArea, CityLandmarkFeature, CityStreetSegment, CityWallSegment,
    CityWardPolygon, CityWaterArea, CityWaterLine,
};
use crate::core::ontology::{ArchitecturalStyle, SettlementScaleBand};
use crate::core::rural_economy::AgrarianRegime;
use fmg_js::js_string_enum;
use fmg_js::JsObject;
use serde::{Deserialize, Serialize};

js_string_enum! {
    /// `CityMicroLabel.kind`.
    pub enum CityMicroLabelKind {
        Ward = "ward",
        Landmark = "landmark",
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CityMicroLabel {
    pub id: u32,
    pub text: String,
    pub x_meters: f64,
    pub y_meters: f64,
    pub kind: CityMicroLabelKind,
    pub min_zoom: u32,
    pub priority: u32,
}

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
/// in local metres in its direction of travel. `from` / `to`: the throat end it comes in by and
/// leaves by, null where it starts or ends inside the station (a bay's buffers, a goods branch).
/// It is drawn on the track as one of the bands the services there share across it, counted from
/// the left of travel: `trackBand` [k, n] along its own track; at a throat end it blends (by
/// `endWeights`, one per point: −1 at and near `from`, 0 along the track, +1 at and near `to`) into
/// its band on the running line there, which the open line beyond gives where it is drawn (tiles),
/// else `endBands` (generator station-layout.ts `assignStationServices`).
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
    /// On the station's goods branch or its depot (a freight track, drawn at every city zoom): drawn
    /// from the zoom the branch is, not only once the station's own tracks are told apart.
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
    /// The end each stretch of track coming in to the station comes in by, by route id
    /// (`Record<number, 'a' | 'b'>`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route_ends: Option<JsObject<RailThroatEnd>>,
    pub paths: Vec<CityRailServicePath>,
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
    /// The station's track axis, radians in local metres (east = 0, counter-clockwise), and how far out
    /// along it from `railHubMeters` each throat ends, where the station's tracks have gathered back
    /// into the running line(s). The macro line is drawn onto the axis at those points so it runs into
    /// the station's tracks (rail-stations.ts). Zero lengths where there is no station.
    pub rail_axis_rad: f64,
    pub rail_throat_ends_m: RailThroatEnds,
    /// The station proper (tracks, platforms, building, forecourt) as a rectangle's four corners in
    /// local metres; null or absent where there is no station. No regional road is drawn across it.
    /// (Absent: `None`; null: `Some(None)`.)
    #[serde(default, skip_serializing_if = "Option::is_none", with = "fmg_js::jsb::field::absent_or_null")]
    pub rail_station_outline_m: Option<Option<Vec<[f64; 2]>>>,
    /// Each train service's way through the station on the track it is assigned (generator
    /// station-layout.ts `assignStationServices`), for drawing it on that track from the zoom the
    /// station's own tracks are shown (tiles city-tile.ts). `throatEndsM` are the throat ends the paths
    /// were laid to (a path is only drawn while they are `railThroatEndsM`). Absent where there is no
    /// station. (Absent: `None`; null: `Some(None)`.)
    #[serde(default, skip_serializing_if = "Option::is_none", with = "fmg_js::jsb::field::absent_or_null")]
    pub rail_services: Option<Option<CityTransitRailServices>>,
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

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CityPeriUrbanBelt {
    pub regime: AgrarianRegime,
    pub bounds_meters: [f64; 4],
    pub ground_areas: Vec<CityGroundArea>,
    pub water_lines: Vec<CityWaterLine>,
    pub enclosures: Vec<CityWallSegment>,
    pub buildings: Vec<CityBuildingFootprint>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RealizedSettlementGeometry {
    /// Always `1`.
    pub version: u32,
    pub style: ArchitecturalStyle,
    pub style_index: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub street_style_index: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wall_style_index: Option<u32>,
    pub scale_band: SettlementScaleBand,
    pub bounds_meters: [f64; 4],
    pub wards: Vec<CityWardPolygon>,
    pub ground_areas: Vec<CityGroundArea>,
    pub water_areas: Vec<CityWaterArea>,
    pub water_lines: Vec<CityWaterLine>,
    pub streets: Vec<CityStreetSegment>,
    pub walls: Vec<CityWallSegment>,
    pub fort_nodes: Vec<CityFortNode>,
    pub buildings: Vec<CityBuildingFootprint>,
    pub landmarks: Vec<CityLandmarkFeature>,
    pub labels: Vec<CityMicroLabel>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transit_hubs: Option<CityTransitHubs>,
    /// Surrounding peri-urban fields, orchards, pastures, enclosures, and rural craft buildings.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub peri_urban: Option<CityPeriUrbanBelt>,
}
