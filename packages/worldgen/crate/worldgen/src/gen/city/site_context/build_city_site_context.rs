//! Port of packages/generator/src/city/site-context/build-city-site-context.ts.

use super::build_city_site_context_args::SiteBuild;
use super::get_world_water_index::{CityCaches, CitySiteContext};
use crate::core::{Settlement, WorldState};

/// `buildCitySiteContext(state, settlement)`; the TS per-settlement context cache is not needed
/// (each settlement's context is built once per synthesis).
pub fn build_city_site_context<'a>(
    state: &'a WorldState,
    settlement: &'a Settlement,
    caches: &'a CityCaches,
) -> CitySiteContext<'a> {
    let mut b = SiteBuild::city_site_context_is_in_river(state, settlement, caches);
    b.resolve_dry_center_and_banks();
    b.city_site_context_scan_shore_rings();
    b.city_site_context_water_bearing_rad();
    b.city_site_context_push_gate_entry();
    if b.has_rail_hub {
        b.city_site_context_road_conflict_at();
    }
    b.city_site_context_deflect_local_rail_polyline();
    b.detect_spring_sanctuary();
    let transit_hubs = b.city_site_context_transit_hubs();
    let q = b.q;
    CitySiteContext {
        state,
        settlement,
        style: b.style,
        style_index: b.style_index,
        style_spec: b.style_spec,
        palimpsest: b.palimpsest,
        scale_band: b.scale_band,
        biome: b.biome,
        base_radius_m: b.base_radius_m,
        max_extent_m: b.max_extent_m,
        envelope: b.envelope,
        dry_envelope: b.dry_envelope,
        center: q.center,
        landmass_rings: q.landmass_rings.clone(),
        lake_rings: q.lake_rings.clone(),
        local_rivers: b.local_rivers,
        local_river_runs: q.local_river_runs.clone(),
        incoming_roads: b.incoming_roads,
        road_gate_entries: b.road_gate_entries,
        rail_corridors: b.rail_corridors,
        deflected_rail_corridors: b.deflected_rail_corridors,
        rail_station_mode: b.rail_topology.station_mode,
        rail_branch_count: b.rail_topology.branch_count,
        rail_service_count: b.rail_topology.service_count,
        rail_hub_angle_rad: b.rail_hub_angle_rad,
        rail_side_normal: b.rail_side_normal,
        station: b.station_layout,
        harbor_waterfront: b.harbor_waterfront,
        transit_hubs,
        land_bearings: b.bearings.land,
        rail_bearings: b.bearings.rail,
        water_bearings: b.bearings.water,
        primary_axis_rad: b.primary_axis_rad,
        water_bearing_rad: b.water_bearing_rad,
        shoreline_points: b.shoreline_points,
        uphill_angle_rad: b.uphill_angle_rad,
        contour_angle_rad: b.contour_angle_rad,
        all_dry: b.all_dry,
        has_ocean_or_lake_water: !q.full_box_dry_land,
        spring_sanctuary: b.spring_sanctuary,
        queries: q,
    }
}
