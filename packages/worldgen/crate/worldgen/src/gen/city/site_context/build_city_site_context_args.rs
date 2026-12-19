//! Port of packages/generator/src/city/site-context/build-city-site-context-args.ts.
//!
//! `BuildCitySiteContextArgs` (`state`, `settlement`) and, with them, the locals the parts of
//! `buildCitySiteContext` share (`SiteBuild`: the parts' `{ now }` boxes are plain fields). Each
//! part is an `impl SiteBuild` block in its own mirror file.

use super::get_world_water_index::{CityCaches, HarborWaterfront, LocalRailCorridor, LocalRoadCorridor, RailStationMode, RoadGateEntry};
use super::is_in_river::SiteQueries;
use super::spring_sanctuary::SpringSanctuary;
use crate::core::{ArchitecturalStyle, Biome, CityTransitRailApproaches, Settlement, SettlementScaleBand, WorldState};
use crate::gen::architectural_styles::ArchitecturalStyleSpec;
use crate::gen::city::geom_helpers::Pt;
use crate::gen::city::palimpsest::CityPalimpsest;
use crate::gen::city::station_layout::StationLayout;

/// `bestShore.now`: the ring is `landmassRings[ring]` when `isOcean`, else `lakeRings[ring]`.
#[derive(Clone, Copy, Debug)]
pub(crate) struct BestShore {
    pub ring: usize,
    pub edge_idx: usize,
    pub anchor: Pt,
    pub dist_sq: f64,
    pub is_ocean: bool,
}

/// The bearings routes leave the settlement on, by what travels them.
#[derive(Default)]
pub(crate) struct RouteBearings {
    pub land: Vec<f64>,
    pub rail: Vec<f64>,
    pub water: Vec<f64>,
    pub airship: Vec<f64>,
    pub teleport: Vec<f64>,
}

/// How the rail lines meet at the settlement: the angularly distinct branches, how many there
/// are, how many passenger services call, and the station topology that follows.
pub(crate) struct RailTopology {
    pub distinct_branches: Vec<f64>,
    pub branch_count: f64,
    pub service_count: f64,
    pub station_mode: RailStationMode,
}

impl RailTopology {
    /// The topology before the routes are read: no branches, no services, no station.
    pub(crate) fn unclassified() -> Self {
        RailTopology { distinct_branches: Vec::new(), branch_count: 0.0, service_count: 0.0, station_mode: RailStationMode::None }
    }
}

pub(crate) struct SiteBuild<'a> {
    pub state: &'a WorldState,
    pub settlement: &'a Settlement,
    pub caches: &'a CityCaches,

    // citySiteContextIsInRiver
    pub radius_m: f64,
    pub style: ArchitecturalStyle,
    pub style_index: u32,
    pub style_spec: &'static ArchitecturalStyleSpec,
    pub palimpsest: CityPalimpsest,
    pub scale_band: SettlementScaleBand,
    pub biome: Biome,
    pub envelope: Vec<Pt>,
    pub base_radius_m: f64,
    pub max_extent_m: f64,
    pub has_harbor: bool,
    pub clip_bound_m: f64,
    pub m_per_deg_lat: f64,
    pub m_per_deg_lon: f64,
    pub uphill_angle_rad: f64,
    pub contour_angle_rad: f64,
    /// The closures' captures: landmass/lake rings and bands, the river runs, `fullBoxDryLand`, the
    /// elevation plane, and (from `citySiteContextPushGateEntry` on) the envelope test and `center`.
    pub q: SiteQueries,
    pub local_rivers: Vec<Vec<Pt>>,
    pub all_dry: bool,
    pub best_shore: Option<BestShore>,
    pub shore_search_r_sq: f64,

    // citySiteContextScanShoreRings
    pub harbor_waterfront: Option<HarborWaterfront>,
    pub incoming_roads: Vec<LocalRoadCorridor>,
    pub rail_corridors: Vec<LocalRailCorridor>,
    pub bearings: RouteBearings,
    pub probe_dist: f64,
    pub has_rail_endpoint: bool,

    // citySiteContextWaterBearingRad
    pub rail_topology: RailTopology,
    pub shoreline_points: Vec<Pt>,
    pub water_bearing_rad: Option<f64>,
    pub dry_envelope: Vec<Pt>,

    // citySiteContextPushGateEntry
    pub primary_axis_rad: f64,
    pub road_hand_off_radius_m: f64,
    pub road_gate_entries: Vec<RoadGateEntry>,
    pub used_hub_positions: Vec<Pt>,
    pub harbor_hub_meters: Option<Pt>,
    pub harbor_deflect_radius_m: f64,
    pub rail_node: Option<Pt>,
    pub rail_hub_meters: Option<Pt>,
    pub rail_hub_angle_rad: f64,
    pub rail_side_normal: Pt,
    pub rail_deflect_radius_m: f64,
    pub station_layout: Option<StationLayout>,
    pub has_rail_hub: bool,
    pub rail_is_through: bool,
    pub is_central_station: bool,

    // citySiteContextDeflectLocalRailPolyline
    pub deflected_rail_corridors: Vec<Vec<Pt>>,
    pub rail_approaches: Option<CityTransitRailApproaches>,
    pub skyport_hub_meters: Option<Pt>,
    pub skyport_deflect_radius_m: f64,
    pub spring_sanctuary: Option<SpringSanctuary>,
}
