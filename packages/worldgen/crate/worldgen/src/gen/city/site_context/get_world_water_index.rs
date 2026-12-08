//! Port of packages/generator/src/city/site-context/get-world-water-index.ts.
//!
//! INTERFACE SETTLED BY THE CITY LEAD: `CitySiteContext`'s public fields and methods, `CityCaches`
//! (name, `new`), and the `Local*` / `HarborWaterfront` / `RoadGateEntry` / `RailStationMode` types
//! are what every other city module codes against. The site-context port may add private fields
//! (`queries`, the caches' contents) but must not change the public ones.

use super::is_in_river::SiteQueries;
use crate::core::{ArchitecturalStyle, Biome, CityTransitHubs, LandRouteSurface, Settlement, SettlementScaleBand, WorldState};
use crate::gen::architectural_styles::ArchitecturalStyleSpec;
use crate::gen::city::geom_helpers::Pt;
use crate::gen::city::palimpsest::CityPalimpsest;
use crate::gen::city::station_layout::StationLayout;
use crate::gen::terrain_ground::TerrainGround;
use fmg_js::js_string_enum;

#[derive(Clone, Debug, PartialEq)]
pub struct MeterRingWithBbox {
    pub bbox: [f64; 4],
    pub ring: Vec<Pt>,
}

/// Per-world caches the city synthesis keeps across settlements (the TS module-level `WeakMap`s:
/// the world water index, the ground, rail capacities, ...). Create one per world and pass it to
/// every `synthesize_settlement_geometry` call on that world.
#[derive(Default)]
pub struct CityCaches {
    pub ground: TerrainGround,
}

impl CityCaches {
    pub fn new() -> Self {
        Self::default()
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalRiverRun {
    pub river_id: u32,
    pub name: String,
    pub pts: Vec<Pt>,
    pub half_width_m: f64,
    pub discharge: f64,
    pub bbox: [f64; 4],
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalRoadCorridor {
    pub route_id: u32,
    pub pts: Vec<Pt>,
    pub surface: LandRouteSurface,
    pub width_m: f64,
    pub entry_angle_rad: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LocalRailCorridor {
    pub route_id: u32,
    pub pts: Vec<Pt>,
    pub tangent_angle_rad: f64,
    pub entry_angles: Vec<f64>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct HarborWaterfront {
    pub is_ocean: bool,
    pub shore_arc: Vec<Pt>,
    pub anchor_point: Pt,
    /// Unit normal pointing from dry land directly into the harbor water.
    pub water_normal: Pt,
    /// Orientation angle so local +Y aligns with +waterNormal and local X follows the shore tangent.
    pub tangent_angle_rad: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct RoadGateEntry {
    pub route_id: u32,
    pub pos: Pt,
    pub angle_rad: f64,
    pub width_m: f64,
    pub surface: LandRouteSurface,
}

js_string_enum! {
    pub enum RailStationMode {
        None = "none",
        Terminus = "terminus",
        Through = "through",
        Central = "central",
    }
}

pub struct CitySiteContext<'a> {
    pub state: &'a WorldState,
    pub settlement: &'a Settlement,
    pub style: ArchitecturalStyle,
    pub style_index: u32,
    pub style_spec: &'static ArchitecturalStyleSpec,
    pub palimpsest: CityPalimpsest,
    pub scale_band: SettlementScaleBand,
    pub biome: Biome,
    pub base_radius_m: f64,
    pub max_extent_m: f64,
    pub envelope: Vec<Pt>,
    pub dry_envelope: Vec<Pt>,
    pub center: Pt,
    pub landmass_rings: Vec<MeterRingWithBbox>,
    pub lake_rings: Vec<MeterRingWithBbox>,
    pub local_rivers: Vec<Vec<Pt>>,
    pub local_river_runs: Vec<LocalRiverRun>,
    pub incoming_roads: Vec<LocalRoadCorridor>,
    pub road_gate_entries: Vec<RoadGateEntry>,
    pub rail_corridors: Vec<LocalRailCorridor>,
    /// Deflected rail track centerlines in local city meters matching `city-tile.ts` cosine-bell deflection bit-for-bit.
    pub deflected_rail_corridors: Vec<Vec<Pt>>,
    pub rail_station_mode: RailStationMode,
    pub rail_branch_count: f64,
    pub rail_service_count: f64,
    pub rail_hub_angle_rad: f64,
    pub rail_side_normal: Pt,
    /// The station laid out from the trains that use it (station-layout.ts), or null without rail.
    pub station: Option<StationLayout>,
    pub harbor_waterfront: Option<HarborWaterfront>,
    pub transit_hubs: CityTransitHubs,
    pub land_bearings: Vec<f64>,
    pub rail_bearings: Vec<f64>,
    pub water_bearings: Vec<f64>,
    pub primary_axis_rad: f64,
    pub water_bearing_rad: Option<f64>,
    pub shoreline_points: Vec<Pt>,
    pub uphill_angle_rad: f64,
    pub contour_angle_rad: f64,
    pub all_dry: bool,
    pub has_ocean_or_lake_water: bool,
    /// What the TS closures `isInOceanOrLake`, `isInRiver`, `isInsideEnvelope`, `sampleElevation` capture.
    pub(crate) queries: SiteQueries,
}

impl CitySiteContext<'_> {
    #[inline]
    pub fn is_in_ocean_or_lake(&self, x: f64, y: f64) -> bool {
        self.queries.is_in_ocean_or_lake(x, y)
    }
    /// `isInRiver(x, y, extraMarginM = 0)`: pass `0.0` where the TS omits it.
    #[inline]
    pub fn is_in_river(&self, x: f64, y: f64, extra_margin_m: f64) -> bool {
        self.queries.is_in_river(x, y, extra_margin_m)
    }
    /// `isInWater(x, y, extraMarginM = 0)`.
    #[inline]
    pub fn is_in_water(&self, x: f64, y: f64, extra_margin_m: f64) -> bool {
        self.is_in_ocean_or_lake(x, y) || self.is_in_river(x, y, extra_margin_m)
    }
    /// `isDry(x, y, extraMarginM = 0)`.
    #[inline]
    pub fn is_dry(&self, x: f64, y: f64, extra_margin_m: f64) -> bool {
        !self.is_in_water(x, y, extra_margin_m)
    }
    #[inline]
    pub fn is_inside_envelope(&self, x: f64, y: f64) -> bool {
        self.queries.is_inside_envelope(x, y)
    }
    #[inline]
    pub fn sample_elevation(&self, x: f64, y: f64) -> f64 {
        self.queries.sample_elevation(x, y)
    }
}
