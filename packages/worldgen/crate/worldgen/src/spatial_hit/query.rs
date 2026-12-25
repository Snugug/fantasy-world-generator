//! Top-level spatial hit-testing query mirroring `spatialQueryEngineQueryFeaturesAt`.

use super::deflected_rail::{hit_test_deflected_city_rail, DeflectedRailHit};
use super::demographics::{
    resolve_culture_shares, resolve_language_shares, resolve_religion_shares, resolve_substrate_culture,
};
use super::query_assemble::{
    build_out_of_bounds_ocean_result, classify_water, resolve_admin_ids, resolve_rail_extras,
    resolve_terrain_extras,
};
use super::query_features::{
    MarkerTolerance, find_best_route, find_best_rural_site, find_closest_marker, find_hit_river,
    find_nearest_cell_mercator, find_settlement_hit, resolve_hit_elevation, LineTolerances, HitPoint,
};
use super::settlement_details::SettlementDetailHits;
use super::surface::reconcile_cell_with_surface_masks;
use super::types::HitTestResult;
use super::SpatialHitIndex;
use crate::core::{
    lon_lat_to_mercator_normalized, Biome, River, Route, RuralSite, Settlement, Volcano, Waterfall,
};
use crate::loaded_world::LoadedWorld;

struct PointFeatureHits<'a> {
    volcano: Option<&'a Volcano>,
    waterfall: Option<&'a Waterfall>,
    rural_site: Option<&'a RuralSite>,
}

fn resolve_point_features<'a>(
    index: &'a SpatialHitIndex,
    world: &'a LoadedWorld,
    [lon, lat]: [f64; 2],
    zoom: f64,
    tol: &LineTolerances,
    has_settlement: bool,
    details: &mut SettlementDetailHits,
) -> PointFeatureHits<'a> {
    let state = &world.state;
    let marker_tol_lat = (tol.px_deg_lat * 10.0).max(1e-5);
    let marker_tol_lon = marker_tol_lat / tol.cos_lat;
    let marker_tol_sq = marker_tol_lat * marker_tol_lat;
    let marker_tol = MarkerTolerance { lon: marker_tol_lon, lat: marker_tol_lat, sq: marker_tol_sq };
    let volcano = find_closest_marker(
        &index.volcano_tree, lon, lat, tol, marker_tol,
        |i| (state.volcanoes[i].lon, state.volcanoes[i].lat),
    )
    .map(|i| &state.volcanoes[i]);
    let waterfall = state.waterfalls.as_deref().and_then(|wfs| {
        find_closest_marker(
            &index.waterfall_tree, lon, lat, tol, marker_tol,
            |i| (wfs[i].lon, wfs[i].lat),
        )
        .map(|i| &wfs[i])
    });
    let rural_site = find_best_rural_site(
        index, world, HitPoint { lon, lat, zoom }, tol,
        MarkerTolerance { lon: marker_tol_lon, lat: marker_tol_lat, sq: marker_tol_sq }, has_settlement, details,
    );
    PointFeatureHits { volcano, waterfall, rural_site }
}

/// Executes a full spatial hit-test against `world` using the prebuilt `index`.
pub fn query_features_at<'a>(
    index: &'a SpatialHitIndex,
    world: &'a LoadedWorld,
    lon: f64,
    lat: f64,
    zoom: f64,
) -> HitTestResult<'a> {
    let state = &world.state;
    let bounds = &state.meta.bounds;
    let [q_nx, q_ny] = lon_lat_to_mercator_normalized(lon, lat);
    let mut cell_id = find_nearest_cell_mercator(index, state, q_nx, q_ny);
    let in_bounds =
        lon >= bounds.min_lon && lon <= bounds.max_lon && lat >= bounds.min_lat && lat <= bounds.max_lat;
    if !in_bounds {
        return build_out_of_bounds_ocean_result(index, state, cell_id, q_nx, q_ny, lon, lat);
    }

    let mut surface_override =
        reconcile_cell_with_surface_masks(index, state, &mut cell_id, lon, lat, q_nx, q_ny);
    let deg_tol = 0.015_f64.max(2.5 / 2.0_f64.powf(zoom.clamp(2.0, 12.0)));
    let (s_hits, best_s_idx, mut details) = find_settlement_hit(index, world, lon, lat, zoom, deg_tol);
    let best_settlement = best_s_idx.map(|i| &state.settlements[i]);
    if let Some(s) = best_settlement {
        if (s.cell_id as usize) < state.mesh.cell_count as usize
            && (state.cells.elevation_meters[cell_id] < 0.0 || surface_override == Some(Biome::Ocean))
        {
            cell_id = s.cell_id as usize;
            surface_override = None;
        }
    }

    let tol = LineTolerances::compute(lon, lat, zoom, state.meta.planet_radius_meters);
    let best_river = find_hit_river(index, state, lon, lat, &tol);
    let deflected = if zoom >= 11.0 && !s_hits.is_empty() {
        hit_test_deflected_city_rail(index, world, &s_hits, lon, lat, tol.line_tol_meters)
    } else {
        DeflectedRailHit {
            best_rail_idx: None,
            best_dist_sq_m: tol.line_tol_meters * tol.line_tol_meters,
            suppressed_rail_ids: Default::default(),
            suppressed_land_cities: Vec::new(),
        }
    };
    let best_route = find_best_route(index, state, lon, lat, &tol, &deflected);
    assemble_in_bounds_result(
        index, world, HitPoint { lon, lat, zoom }, HitCell { cell_id, surface_override },
        BestFeatures { best_settlement, best_river, best_route }, &tol, &mut details,
    )
}

/// The settlement, river and route nearest the hit, where one is within reach.
#[derive(Clone, Copy)]
struct BestFeatures<'a> {
    best_settlement: Option<&'a Settlement>,
    best_river: Option<&'a River>,
    best_route: Option<&'a Route>,
}

/// The cell under the hit, and the surface drawn there when it differs from the cell's own.
#[derive(Clone, Copy)]
struct HitCell {
    cell_id: usize,
    surface_override: Option<Biome>,
}

fn assemble_in_bounds_result<'a>(
    index: &'a SpatialHitIndex,
    world: &'a LoadedWorld,
    at: HitPoint,
    cell: HitCell,
    best: BestFeatures<'a>,
    tol: &LineTolerances,
    details: &mut SettlementDetailHits,
) -> HitTestResult<'a> {
    let HitCell { cell_id, surface_override } = cell;
    let BestFeatures { best_settlement, best_river, best_route } = best;
    let HitPoint { lon, lat, zoom } = at;
    let state = &world.state;
    let cells = &state.cells;
    let water = classify_water(index, state, cell_id, surface_override);
    let is_dry = !water.is_water;
    let admin = resolve_admin_ids(state, cell_id, best_settlement, &water);
    let extra = resolve_terrain_extras(index, state, cell_id, is_dry, admin);
    let cultures = resolve_culture_shares(index, state, cell_id, best_settlement, is_dry, admin.3);
    let substrate_culture = resolve_substrate_culture(index, state, cell_id, is_dry);
    let (religion, secondary_religion, religions) =
        resolve_religion_shares(index, state, cell_id, best_settlement, water.biome);
    let languages = resolve_language_shares(index, state, cell_id, best_settlement, water.biome);
    let pts = resolve_point_features(index, world, [lon, lat], zoom, tol, best_settlement.is_some(), details);
    let (route_service_kinds, route_has_express, rail_services) = resolve_rail_extras(index, state, best_route);

    HitTestResult {
        lon,
        lat,
        cell_id: cell_id as u32,
        elevation_meters: resolve_hit_elevation(index, state, cell_id, lon, lat, water.biome, surface_override),
        temp_mean_c: cells.temp_mean_c[cell_id] as f64,
        precip_mm: cells.precip_mm[cell_id] as f64,
        biome: water.biome,
        waterbody_kind: water.waterbody_kind,
        waterbody_id: water.waterbody_id,
        polity: extra.polity,
        province: extra.province,
        municipality: extra.municipality,
        culture: extra.culture,
        cultures,
        substrate_culture,
        religion,
        secondary_religion,
        religions,
        languages,
        settlement: best_settlement,
        ward: details.ward.take(),
        landmark: details.landmark.take(),
        building: details.building.take(),
        river: best_river,
        river_meta: best_river.and_then(|r| index.river_meta_by_id.get(&r.id)),
        waterfall: pts.waterfall,
        route: best_route,
        volcano: pts.volcano,
        rural_land_use: extra.rural_land_use,
        rural_site: pts.rural_site,
        peri_urban_kind: details.peri_urban_kind.take(),
        peri_urban_label: details.peri_urban_label.take(),
        peri_urban_form: details.peri_urban_form.take(),
        peri_urban_good: details.peri_urban_good.take(),
        peri_urban_produces: details.peri_urban_produces.take(),
        seismic_hazard: extra.seismic_hazard,
        seismic_hazard_level: extra.seismic_hazard_level,
        tectonic_plate_name: extra.tectonic_plate_name,
        route_service_kinds,
        route_has_express,
        rail_services,
    }
}
