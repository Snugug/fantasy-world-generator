//! WASM entry points. Every world crosses the boundary as JSB bytes (`fmg_js::jsb`), decoded on the
//! JS side by `packages/worldgen/src/jsb.ts`, so the JS objects are exactly the ones the TypeScript
//! generator builds: same keys in the same order, same typed arrays, same numbers.
//!
//! The functions mirror the `@fantasy-maps/generator` API; `packages/worldgen/src/index.ts` wraps
//! them with the same signatures.

use fmg_worldgen::pipeline;
use wasm_bindgen::prelude::*;

fn err(e: impl std::fmt::Display) -> JsError {
    JsError::new(&e.to_string())
}

/// Turns the deliberate fixes off (`true`: output byte-identical to the TypeScript generator) or
/// on (`false`, the default). For the differential checks; the app never calls it.
#[wasm_bindgen]
pub fn set_ts_compat(on: bool) {
    fmg_worldgen::compat::set_ts_compat(on);
}

/// `generateWorld({ worldSeed, ...overrides }, { stopBeforeTransport, onProgress })`.
/// `params` is the JSB of the options object; `on_progress(stageIndex, isEnd)` is called around each
/// stage (may be undefined).
#[wasm_bindgen]
pub fn generate_world(params: &[u8], stop_before_transport: bool, on_progress: Option<js_sys::Function>) -> Result<Vec<u8>, JsError> {
    let mut progress = |index: usize, end: bool| {
        if let Some(f) = &on_progress {
            let _ = f.call2(&JsValue::NULL, &JsValue::from(index as u32), &JsValue::from(end));
        }
    };
    pipeline::generate_world_jsb(params, stop_before_transport, &mut progress).map_err(err)
}

/// `completeTransportNetworks(state)`: returns the finished world.
#[wasm_bindgen]
pub fn complete_transport_networks(state: &[u8]) -> Result<Vec<u8>, JsError> {
    pipeline::complete_transport_networks_jsb(state).map_err(err)
}

/// `rescaleWorldState(state, mapWidthKm)`.
#[wasm_bindgen]
pub fn rescale_world_state(state: &[u8], map_width_km: f64) -> Result<Vec<u8>, JsError> {
    pipeline::rescale_world_state_jsb(state, map_width_km).map_err(err)
}

/// `recomputeWorldClimate(state, { climateBand, temperatureOffsetC })`; `options` is its JSB.
#[wasm_bindgen]
pub fn recompute_world_climate(state: &[u8], options: &[u8]) -> Result<Vec<u8>, JsError> {
    pipeline::recompute_world_climate_jsb(state, options).map_err(err)
}

/// `rotateWorldState(state, quarterTurnsCw)`.
#[wasm_bindgen]
pub fn rotate_world_state(state: &[u8], quarter_turns_cw: u32) -> Result<Vec<u8>, JsError> {
    pipeline::rotate_world_state_jsb(state, quarter_turns_cw).map_err(err)
}

/// A decoded world kept in WASM memory, for the many per-settlement calls of city synthesis
/// (decoding the whole world for every city would cost more than synthesizing it).
#[wasm_bindgen]
pub struct WorldHandle {
    world: pipeline::LoadedWorld,
}

#[wasm_bindgen]
impl WorldHandle {
    #[wasm_bindgen(constructor)]
    pub fn new(state: &[u8]) -> Result<WorldHandle, JsError> {
        Ok(WorldHandle { world: pipeline::LoadedWorld::from_jsb(state).map_err(err)? })
    }

    /// `synthesizeSettlementGeometry(state, state.settlements[index])` as JSB.
    pub fn synthesize_settlement_geometry(&mut self, settlement_index: usize) -> Result<Vec<u8>, JsError> {
        self.world.synthesize_settlement_geometry_jsb(settlement_index).map_err(err)
    }

    /// `synthesizeRuralSiteGeometry(state, state.ruralSites[index])` as JSB.
    pub fn synthesize_rural_site_geometry(&mut self, site_index: usize) -> Result<Vec<u8>, JsError> {
        self.world.synthesize_rural_site_geometry_jsb(site_index).map_err(err)
    }
}
