//! Working state (`SiteBuild`) and first-stage site survey: resolving architectural identity,
//! city envelope, elevation plane, clipped landmass/lake rings, and local river polygons.

use super::clip_world_ring_to_local_box::{build_ring_bands, RingBands};
use super::get_world_water_index::{
    get_world_water_index, CityCaches, HarborWaterfront, LocalRailCorridor, LocalRoadCorridor, RailStationMode, RoadGateEntry,
};
use super::river_polygons::extract_local_rivers_and_polys;
use super::site_frame::{clip_water_rings, sample_elevation_plane, ElevationPlane, LocalClipBox, SiteEnvelope, SiteIdentity};
use super::site_queries::SiteQueries;
use super::spring_sanctuary::SpringSanctuary;
use crate::core::{
    ArchitecturalStyle, Biome, CityTransitRailApproaches, Settlement, SettlementScaleBand, SettlementTerrainFeature, WorldState,
};
use crate::gen::architectural_styles::ArchitecturalStyleSpec;
use crate::gen::city::geom_helpers::Pt;
use crate::gen::city::palimpsest::CityPalimpsest;
use crate::gen::city::station_layout::StationLayout;

/// Nearest usable shore edge found during coastal/lake scanning; `ring` indexes `landmass_rings`
/// when `is_ocean` is true, or `lake_rings` otherwise.
#[derive(Clone, Copy, Debug)]
pub(crate) struct BestShore {
    pub ring: usize,
    pub edge_idx: usize,
    pub anchor: Pt,
    pub dist_sq: f64,
    pub is_ocean: bool,
}

/// Bearings along which regional routes depart the settlement, grouped by transport medium.
#[derive(Default)]
pub(crate) struct RouteBearings {
    pub land: Vec<f64>,
    pub rail: Vec<f64>,
    pub water: Vec<f64>,
    pub airship: Vec<f64>,
    pub teleport: Vec<f64>,
}

/// Rail line topology at the settlement: angularly distinct branches, passenger service count,
/// and resulting station mode.
pub(crate) struct RailTopology {
    pub distinct_branches: Vec<f64>,
    pub branch_count: usize,
    pub service_count: usize,
    pub station_mode: RailStationMode,
}

impl RailTopology {
    /// Initial topology before routes are scanned: no branches, no services, no station.
    pub(crate) fn unclassified() -> Self {
        RailTopology { distinct_branches: Vec::new(), branch_count: 0, service_count: 0, station_mode: RailStationMode::None }
    }
}

/// Mutable builder state threaded through all stages of `build_city_site_context`.
pub(crate) struct SiteBuild<'a> {
    pub state: &'a WorldState,
    pub settlement: &'a Settlement,
    pub caches: &'a CityCaches,

    // Stage 1: identity, envelope, elevation plane, and clipped water/river surroundings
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
    /// Spatial query bundle: landmass/lake rings and bands, local rivers, bank mask, elevation plane, and envelope.
    pub q: SiteQueries,
    pub local_rivers: Vec<Vec<Pt>>,
    pub all_dry: bool,
    pub best_shore: Option<BestShore>,
    pub shore_search_r_sq: f64,

    // Stage 2: harbor waterfront and regional corridor scans
    pub harbor_waterfront: Option<HarborWaterfront>,
    pub incoming_roads: Vec<LocalRoadCorridor>,
    pub rail_corridors: Vec<LocalRailCorridor>,
    pub bearings: RouteBearings,
    pub probe_dist: f64,
    pub has_rail_endpoint: bool,

    // Stage 3: rail station mode, shoreline points, and dry envelope
    pub rail_topology: RailTopology,
    pub shoreline_points: Vec<Pt>,
    pub water_bearing_rad: Option<f64>,
    pub dry_envelope: Vec<Pt>,

    // Stage 4: street axes, road gates, and initial transit hub anchors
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

    // Stage 5+: deflected rail approaches, skyport, and civic spring sanctuary
    pub deflected_rail_corridors: Vec<Vec<Pt>>,
    pub rail_approaches: Option<CityTransitRailApproaches>,
    pub skyport_hub_meters: Option<Pt>,
    pub skyport_deflect_radius_m: f64,
    pub spring_sanctuary: Option<SpringSanctuary>,
}

/// Water polygons, rivers, and shore search bounds collected during the first build stage.
struct SiteSurroundings {
    q: SiteQueries,
    local_rivers: Vec<Vec<Pt>>,
    all_dry: bool,
    shore_search_r_sq: f64,
}

/// Bundle of first-stage outputs assembled into a fresh `SiteBuild`.
struct FirstStage {
    identity: SiteIdentity,
    envelope: SiteEnvelope,
    clip: LocalClipBox,
    plane: ElevationPlane,
    around: SiteSurroundings,
}

/// Clips nearby landmass & lake polygons, rivers, and bank polygons to the local city box and
/// packages them as spatial queries for subsequent stages.
fn survey_surroundings(
    state: &WorldState,
    settlement: &Settlement,
    caches: &CityCaches,
    clip: &LocalClipBox,
    plane: &ElevationPlane,
    base_radius_m: f64,
) -> SiteSurroundings {
    let clip_bound_m = clip.clip_bound_m;
    let water_idx = get_world_water_index(state, caches);
    let landmass_rings = clip_water_rings(state, settlement, clip, &water_idx.landmass);
    let lake_rings = clip_water_rings(state, settlement, clip, &water_idx.lakes);
    let has_landmass_polys = !state.landmass_polygons.is_empty();
    let full_box_dry_land = has_landmass_polys
        && landmass_rings.len() == 1
        && landmass_rings[0].ring.len() == 4
        && lake_rings.is_empty()
        && landmass_rings[0].ring.iter().all(|&[rx, ry]| {
            (rx.abs() - clip_bound_m).abs() < 0.5 && (ry.abs() - clip_bound_m).abs() < 0.5
        });
    let landmass_bands: Vec<Option<RingBands>> = landmass_rings.iter().map(build_ring_bands).collect();
    let lake_bands: Vec<Option<RingBands>> = lake_rings.iter().map(build_ring_bands).collect();
    let river_limit = clip_bound_m;
    let (local_river_runs, local_river_polys) = extract_local_rivers_and_polys(
        state,
        water_idx,
        settlement,
        clip.m_per_deg_lon,
        clip.m_per_deg_lat,
        river_limit,
        clip.q_min_lon,
        clip.q_max_lon,
        clip.q_min_lat,
        clip.q_max_lat,
    );
    let local_rivers: Vec<Vec<Pt>> = local_river_runs.iter().map(|run| run.pts.clone()).collect();
    let all_dry = full_box_dry_land && local_river_runs.is_empty() && local_river_polys.is_empty();
    let shore_search_r = if clip.has_harbor {
        f64::min(clip_bound_m - 40.0, 3_600.0)
    } else {
        f64::min(clip_bound_m - 40.0, base_radius_m * 1.45)
    };
    let shore_search_r_sq = shore_search_r * shore_search_r;
    let q = SiteQueries {
        full_box_dry_land,
        has_landmass_polys,
        landmass_rings,
        lake_rings,
        landmass_bands,
        lake_bands,
        local_river_runs,
        local_river_polys,
        e0: plane.e0,
        d_edx: plane.d_edx,
        d_edy: plane.d_edy,
        ..SiteQueries::default()
    };
    SiteSurroundings { q, local_rivers, all_dry, shore_search_r_sq }
}

impl<'a> SiteBuild<'a> {
    /// Resolves settlement identity, envelope, elevation gradient, and clipped water/river surroundings.
    pub(crate) fn init_site_surroundings(state: &'a WorldState, settlement: &'a Settlement, caches: &'a CityCaches) -> Self {
        let radius_m = state.meta.planet_radius_meters;
        let identity = SiteIdentity::resolve(state, settlement);
        let envelope = SiteEnvelope::build(settlement, radius_m, identity.style_spec.tile_anchor.footprint_scale_multiplier);
        let has_harbor = settlement.physical_form.terrain_features.contains(&SettlementTerrainFeature::Harbor);
        let clip = LocalClipBox::around(settlement, radius_m, envelope.max_extent_m, has_harbor);
        let plane = sample_elevation_plane(state, settlement, caches, radius_m, envelope.base_radius_m);
        let around = survey_surroundings(state, settlement, caches, &clip, &plane, envelope.base_radius_m);
        let first = FirstStage { identity, envelope, clip, plane, around };
        Self::with_first_stage(state, settlement, caches, radius_m, first)
    }

    /// Initializes `SiteBuild` with first-stage outputs and empty fields for later stages.
    fn with_first_stage(state: &'a WorldState, settlement: &'a Settlement, caches: &'a CityCaches, radius_m: f64, first: FirstStage) -> Self {
        let FirstStage { identity, envelope, clip, plane, around } = first;
        SiteBuild {
            state,
            settlement,
            caches,
            radius_m,
            style: identity.style,
            style_index: identity.style_index,
            style_spec: identity.style_spec,
            palimpsest: identity.palimpsest,
            scale_band: identity.scale_band,
            biome: identity.biome,
            envelope: envelope.ring,
            base_radius_m: envelope.base_radius_m,
            max_extent_m: envelope.max_extent_m,
            has_harbor: clip.has_harbor,
            clip_bound_m: clip.clip_bound_m,
            m_per_deg_lat: clip.m_per_deg_lat,
            m_per_deg_lon: clip.m_per_deg_lon,
            uphill_angle_rad: plane.uphill_angle_rad,
            contour_angle_rad: plane.contour_angle_rad,
            q: around.q,
            local_rivers: around.local_rivers,
            all_dry: around.all_dry,
            best_shore: None,
            shore_search_r_sq: around.shore_search_r_sq,
            harbor_waterfront: None,
            incoming_roads: Vec::new(),
            rail_corridors: Vec::new(),
            bearings: RouteBearings::default(),
            probe_dist: 0.0,
            has_rail_endpoint: false,
            rail_topology: RailTopology::unclassified(),
            shoreline_points: Vec::new(),
            water_bearing_rad: None,
            dry_envelope: Vec::new(),
            primary_axis_rad: 0.0,
            road_hand_off_radius_m: 0.0,
            road_gate_entries: Vec::new(),
            used_hub_positions: Vec::new(),
            harbor_hub_meters: None,
            harbor_deflect_radius_m: 0.0,
            rail_node: None,
            rail_hub_meters: None,
            rail_hub_angle_rad: 0.0,
            rail_side_normal: [0.0, 0.0],
            rail_deflect_radius_m: 0.0,
            station_layout: None,
            has_rail_hub: false,
            rail_is_through: false,
            is_central_station: false,
            deflected_rail_corridors: Vec::new(),
            rail_approaches: None,
            skyport_hub_meters: None,
            skyport_deflect_radius_m: 0.0,
            spring_sanctuary: None,
        }
    }

    /// Returns whether segment `(a, b)` lies along the outer boundary of the local clipping box.
    pub(crate) fn is_on_box_edge(&self, a: Pt, b: Pt) -> bool {
        let c = self.clip_bound_m;
        (a[0].abs() >= c - 1.0 && b[0].abs() >= c - 1.0 && a[0] * b[0] > 0.0)
            || (a[1].abs() >= c - 1.0 && b[1].abs() >= c - 1.0 && a[1] * b[1] > 0.0)
    }
}
