//! Recompute world climate helpers (`rescale_world_state`, `recompute_world_climate`) for world.

use super::remap_world_geometry::{bounds_equal, remap_world_geometry};
use crate::core::{
    compute_world_bounds, decompose_aspect_id, resolve_aspect_id, AspectParam, ClimateBandId, GeoBounds, MapAspectId,
    MapOrientation, SettlementCountParam, WorldBoundsOptions, WorldGenerationParams, WorldState,
    DEFAULT_MAP_WIDTH_KM, MAX_MAP_WIDTH_KM, MIN_MAP_WIDTH_KM,
};
use crate::gen::biomes::generate_biomes;
use crate::gen::climate::generate_climate;
use crate::gen::edits::set_finish_edits;
use crate::gen::polities::generate_settlements_and_polities;
use crate::gen::routes::polyline_length_meters;
use crate::gen::rural_economy::generate_rural_economy;
use crate::gen::settlement_ontology::generate_routes_and_economies;


/// `state.meta.params.formatId ?? decomposeAspectId(state.meta.params.aspectPreset ?? '16:9').format`.
fn format_id_of(params: &WorldGenerationParams) -> crate::core::MapFormatId {
    params.format_id.unwrap_or_else(|| decompose_aspect_id(params.aspect_preset.unwrap_or(MapAspectId::R16x9)).0)
}

fn orientation_of(params: &WorldGenerationParams) -> MapOrientation {
    params.orientation.unwrap_or_else(|| decompose_aspect_id(params.aspect_preset.unwrap_or(MapAspectId::R16x9)).1)
}

fn bounds_for(aspect: MapAspectId, map_width_km: f64, climate_band: ClimateBandId, planet_radius_meters: f64) -> GeoBounds {
    compute_world_bounds(WorldBoundsOptions {
        aspect: Some(AspectParam::Id(aspect)),
        map_width_km: Some(map_width_km),
        climate_band: Some(climate_band),
        planet_radius_meters: Some(planet_radius_meters),
        ..Default::default()
    })
}

fn set_route_length(route: &mut crate::core::Route, radius: f64) {
    route.length_meters = Some(polyline_length_meters(&route.coordinates, radius));
}

/// Names given by hand never enter a generation re-run: a world that carries finish edits gets
/// its generated names back first (the caller names the result again).
fn strip_finish_edits(state: &mut WorldState) {
    if state.meta.finish_edits.is_some() {
        set_finish_edits(state, &[]);
    }
}

/// Non-destructively rescales `state` to a new physical `mapWidthKm`, remapping all geometry into
/// the new Mercator bounds and recomputing route lengths.
pub fn rescale_world_state(state: &mut WorldState, map_width_km: f64) {
    strip_finish_edits(state);
    let old_bounds = state.meta.bounds.clone();
    let params = &state.meta.params;
    let prev_width_km = params.map_width_km.unwrap_or(DEFAULT_MAP_WIDTH_KM);
    let clamped_width_km = crate::math::clamp_nan_hi(map_width_km, MIN_MAP_WIDTH_KM, MAX_MAP_WIDTH_KM);
    let format_id = format_id_of(params);
    let orientation = orientation_of(params);
    let aspect_preset = params.aspect_preset.unwrap_or_else(|| resolve_aspect_id(format_id, orientation));
    let climate_band = params.climate_band.unwrap_or(ClimateBandId::Temperate);

    let new_bounds = bounds_for(aspect_preset, clamped_width_km, climate_band, state.meta.planet_radius_meters);

    let params = &mut state.meta.params;
    params.map_width_km = Some(clamped_width_km);
    params.aspect_preset = Some(aspect_preset);
    params.bounds = new_bounds.clone();
    state.meta.bounds = new_bounds.clone();

    if !bounds_equal(&old_bounds, &new_bounds) {
        remap_world_geometry(state, &old_bounds, &new_bounds);
    } else {
        let radius = state.meta.planet_radius_meters;
        for route in state.routes.iter_mut() {
            set_route_length(route, radius);
        }
    }

    if state.meta.params.settlement_count == SettlementCountParam::Auto && (clamped_width_km - prev_width_km).abs() >= 1.0 {
        crate::pipeline::clear_generation_caches();
        generate_settlements_and_polities(state);
        generate_routes_and_economies(state);
        crate::pipeline::clear_generation_caches();
    }
}

/// `recomputeWorldClimate(state, updates)`: `updates.climateBand` / `updates.temperatureOffsetC`
/// (`None` = absent).
pub fn recompute_world_climate(state: &mut WorldState, climate_band_update: Option<ClimateBandId>, temperature_offset_c_update: Option<f64>) {
    strip_finish_edits(state);
    let old_bounds = state.meta.bounds.clone();
    let params = &mut state.meta.params;
    if let Some(band) = climate_band_update {
        params.climate_band = Some(band);
    }
    if let Some(off) = temperature_offset_c_update {
        params.temperature_offset_c = Some(off);
    }

    let format_id = format_id_of(params);
    let orientation = orientation_of(params);
    let aspect_preset = params.aspect_preset.unwrap_or_else(|| resolve_aspect_id(format_id, orientation));
    let map_width_km = params.map_width_km.unwrap_or(DEFAULT_MAP_WIDTH_KM);
    let climate_band = params.climate_band.unwrap_or(ClimateBandId::Temperate);

    let new_bounds = bounds_for(aspect_preset, map_width_km, climate_band, state.meta.planet_radius_meters);

    let params = &mut state.meta.params;
    params.aspect_preset = Some(aspect_preset);
    params.bounds = new_bounds.clone();
    state.meta.bounds = new_bounds.clone();

    if !bounds_equal(&old_bounds, &new_bounds) {
        remap_world_geometry(state, &old_bounds, &new_bounds);
    } else {
        let radius = state.meta.planet_radius_meters;
        for route in state.routes.iter_mut() {
            if route.length_meters.is_none() {
                set_route_length(route, radius);
            }
        }
    }

    generate_climate(state);
    generate_biomes(state);
    generate_rural_economy(state);
}
