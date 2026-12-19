//! Port of packages/generator/src/city/site-context/is-in-river.ts.


use super::build_city_site_context_args::{RailTopology, RouteBearings, SiteBuild};
use super::clip_world_ring_to_local_box::{build_ring_bands, RingBands};
use super::get_world_water_index::{get_world_water_index, CityCaches};
use super::river_polygons::extract_local_rivers_and_polys;
use super::site_frame::{clip_water_rings, sample_elevation_plane, ElevationPlane, LocalClipBox, SiteEnvelope, SiteIdentity};
pub use super::site_queries::SiteQueries;
use crate::core::{Settlement, SettlementTerrainFeature, WorldState};
use crate::gen::city::geom_helpers::Pt;

/// What the first stage works out about the ground and water around the settlement.
struct SiteSurroundings {
    q: SiteQueries,
    local_rivers: Vec<Vec<Pt>>,
    all_dry: bool,
    shore_search_r_sq: f64,
}

/// Everything the first stage of the build works out, before it is laid into the `SiteBuild`.
struct FirstStage {
    identity: SiteIdentity,
    envelope: SiteEnvelope,
    clip: LocalClipBox,
    plane: ElevationPlane,
    around: SiteSurroundings,
}

/// Nearby landmass & lake polygons, rivers and bank polygons clipped to the local city box, as
/// the queries the later stages ask.
fn survey_surroundings(
    state: &WorldState,
    settlement: &Settlement,
    caches: &CityCaches,
    clip: &LocalClipBox,
    plane: &ElevationPlane,
    base_radius_m: f64,
) -> SiteSurroundings {
    let clip_bound_m = clip.clip_bound_m;
    // Nearby landmass & lake polygons clipped cleanly to local city box (wider search for harbors)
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
    // Extract local rivers, secondary channels, and asymmetric bank polygons into local meters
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
    /// Part of `buildCitySiteContext`: `meta`, `cells`, `radiusM`, `culture`, `style`, `styleIndex` and what goes with them.
    pub(crate) fn city_site_context_is_in_river(state: &'a WorldState, settlement: &'a Settlement, caches: &'a CityCaches) -> Self {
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

    /// The build with the first stage's results filled in and every later stage's output empty.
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

    /// `isOnBoxEdge(a, b)`.
    pub(crate) fn is_on_box_edge(&self, a: Pt, b: Pt) -> bool {
        let c = self.clip_bound_m;
        (a[0].abs() >= c - 1.0 && b[0].abs() >= c - 1.0 && a[0] * b[0] > 0.0)
            || (a[1].abs() >= c - 1.0 && b[1].abs() >= c - 1.0 && a[1] * b[1] > 0.0)
    }
}
