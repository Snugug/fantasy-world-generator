//! Port of packages/generator/src/world/recompute-world-climate.ts.

use super::remap_world_geometry::{bounds_equal, remap_world_geometry};
use crate::core::{
    compute_world_bounds, decompose_aspect_id, resolve_aspect_id, AspectParam, ClimateBandId, GeoBounds, MapAspectId, MapOrientation,
    RouteKey, SettlementCountParam, WorldBoundsOptions, WorldGenerationParams, WorldGenerationParamsKey as K, WorldState,
    DEFAULT_MAP_WIDTH_KM, MAX_MAP_WIDTH_KM, MIN_MAP_WIDTH_KM,
};
use crate::gen::biomes::generate_biomes;
use crate::gen::climate::generate_climate;
use crate::gen::polities::generate_settlements_and_polities;
use crate::gen::routes::polyline_length_meters;
use fmg_js::{max, min};

/// Stands in for a later-stage function whose port has not reached this branch yet: stops the op
/// rather than return a world that differs from the TS one.
fn unported(name: &str) -> ! {
    panic!("{name} is not ported yet (it belongs to the routes-and-economies port)");
}

/// `generateRoutesAndEconomies(state)` (settlement-ontology/rebuild-transport-networks.ts).
fn generate_routes_and_economies(_state: &mut WorldState) {
    unported("generateRoutesAndEconomies");
}

/// `generateRuralEconomy(state)` (rural-economy/generate-rural-economy.ts).
fn generate_rural_economy(_state: &mut WorldState) {
    unported("generateRuralEconomy");
}

/// Sets an optional param, recording a newly added key last (JS property order).
fn set_param<T>(params: &mut WorldGenerationParams, key: K, slot: impl FnOnce(&mut WorldGenerationParams) -> &mut Option<T>, value: T) {
    let was = params.has_key(key);
    *slot(params) = Some(value);
    if !was {
        params.note_added(key);
    }
}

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
    let had = route.length_meters.is_some();
    route.length_meters = Some(polyline_length_meters(&route.coordinates, radius));
    if !had {
        route.note_added(RouteKey::length_meters);
    }
}

/// Non-destructively rescales `state` to a new physical `mapWidthKm`, remapping all geometry into
/// the new Mercator bounds and recomputing route lengths.
pub fn rescale_world_state(state: &mut WorldState, map_width_km: f64) {
    let old_bounds = state.meta.bounds.clone();
    let params = &state.meta.params;
    let prev_width_km = params.map_width_km.unwrap_or(DEFAULT_MAP_WIDTH_KM);
    let clamped_width_km = max(MIN_MAP_WIDTH_KM, min(MAX_MAP_WIDTH_KM, map_width_km));
    let format_id = format_id_of(params);
    let orientation = orientation_of(params);
    let aspect_preset = params.aspect_preset.unwrap_or_else(|| resolve_aspect_id(format_id, orientation));
    let climate_band = params.climate_band.unwrap_or(ClimateBandId::Temperate);

    let new_bounds = bounds_for(aspect_preset, clamped_width_km, climate_band, state.meta.planet_radius_meters);

    let params = &mut state.meta.params;
    set_param(params, K::map_width_km, |p| &mut p.map_width_km, clamped_width_km);
    set_param(params, K::aspect_preset, |p| &mut p.aspect_preset, aspect_preset);
    params.bounds = new_bounds.clone();
    state.meta.bounds = new_bounds.clone();

    if !bounds_equal(&old_bounds, &new_bounds) {
        remap_world_geometry(state, &old_bounds, &new_bounds, 0);
    } else {
        let radius = state.meta.planet_radius_meters;
        for route in state.routes.iter_mut() {
            set_route_length(route, radius);
        }
    }

    if state.meta.params.settlement_count == SettlementCountParam::Auto && (clamped_width_km - prev_width_km).abs() >= 1.0 {
        generate_settlements_and_polities(state);
        generate_routes_and_economies(state);
    }
}

/// `recomputeWorldClimate(state, updates)`: `updates.climateBand` / `updates.temperatureOffsetC`
/// (`None` = absent).
pub fn recompute_world_climate(state: &mut WorldState, climate_band_update: Option<ClimateBandId>, temperature_offset_c_update: Option<f64>) {
    let old_bounds = state.meta.bounds.clone();
    let params = &mut state.meta.params;
    if let Some(band) = climate_band_update {
        set_param(params, K::climate_band, |p| &mut p.climate_band, band);
    }
    if let Some(off) = temperature_offset_c_update {
        set_param(params, K::temperature_offset_c, |p| &mut p.temperature_offset_c, off);
    }

    let format_id = format_id_of(params);
    let orientation = orientation_of(params);
    let aspect_preset = params.aspect_preset.unwrap_or_else(|| resolve_aspect_id(format_id, orientation));
    let map_width_km = params.map_width_km.unwrap_or(DEFAULT_MAP_WIDTH_KM);
    let climate_band = params.climate_band.unwrap_or(ClimateBandId::Temperate);

    let new_bounds = bounds_for(aspect_preset, map_width_km, climate_band, state.meta.planet_radius_meters);

    let params = &mut state.meta.params;
    set_param(params, K::aspect_preset, |p| &mut p.aspect_preset, aspect_preset);
    params.bounds = new_bounds.clone();
    state.meta.bounds = new_bounds.clone();

    if !bounds_equal(&old_bounds, &new_bounds) {
        remap_world_geometry(state, &old_bounds, &new_bounds, 0);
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

/// Non-destructively rotates `state` by `quarterTurnsCw` 90 degree clockwise turns in Mercator
/// sheet space, flipping `orientation` and `aspectPreset` between landscape and portrait as needed.
pub fn rotate_world_state(state: &mut WorldState, quarter_turns_cw: i32) {
    let old_bounds = state.meta.bounds.clone();
    let params = &state.meta.params;
    let prev_rot: i32 = match params.rotation_quarter_turns {
        Some(r) => r as i32,
        None => {
            if params.orientation == Some(MapOrientation::Portrait) {
                1
            } else {
                0
            }
        }
    };
    let turns = ((quarter_turns_cw % 4) + 4) % 4;
    let rot = (prev_rot + turns) % 4;

    let format_id = format_id_of(params);
    let orientation = if rot % 2 == 1 { MapOrientation::Portrait } else { MapOrientation::Landscape };
    let aspect_preset = resolve_aspect_id(format_id, orientation);
    let map_width_km = params.map_width_km.unwrap_or(DEFAULT_MAP_WIDTH_KM);
    let climate_band = params.climate_band.unwrap_or(ClimateBandId::Temperate);

    let new_bounds = bounds_for(aspect_preset, map_width_km, climate_band, state.meta.planet_radius_meters);

    let params = &mut state.meta.params;
    set_param(params, K::format_id, |p| &mut p.format_id, format_id);
    set_param(params, K::rotation_quarter_turns, |p| &mut p.rotation_quarter_turns, rot as u8);
    set_param(params, K::orientation, |p| &mut p.orientation, orientation);
    set_param(params, K::aspect_preset, |p| &mut p.aspect_preset, aspect_preset);
    params.bounds = new_bounds.clone();
    state.meta.bounds = new_bounds.clone();

    remap_world_geometry(state, &old_bounds, &new_bounds, turns as u8);
}
