//! Candidate B stub — Rust `web-sys` WebGPU Render Bundle renderer (`BakeoffWebGpuEngine`).
//! Implemented in full by Subagent B in Stage 2 (disjoint directory `bakeoff_webgpu/`).

use wasm_bindgen::prelude::*;

use crate::bakeoff_runtime::{
    clamp_lat, init_bakeoff_scheduler_from_params, CameraState, ThemeId, TileScheduler,
};

#[wasm_bindgen]
pub struct BakeoffWebGpuEngine {
    _canvas: web_sys::OffscreenCanvas,
    scheduler: TileScheduler,
    camera: CameraState,
    theme: ThemeId,
}

#[wasm_bindgen]
impl BakeoffWebGpuEngine {
    #[wasm_bindgen(constructor)]
    pub fn new(
        canvas: web_sys::OffscreenCanvas,
        width_px: f64,
        height_px: f64,
        dpr: f64,
        params_jsb: &[u8],
        packed_glyph_metrics: &[f32],
        style_id: &str,
    ) -> Result<BakeoffWebGpuEngine, JsError> {
        let scheduler = init_bakeoff_scheduler_from_params(params_jsb, packed_glyph_metrics)
            .map_err(|e| JsError::new(&e))?;
        let [min_lon, min_lat, max_lon, max_lat] = scheduler.world_bounds();
        let camera = CameraState {
            center_lon: (min_lon + max_lon) * 0.5,
            center_lat: clamp_lat((min_lat + max_lat) * 0.5),
            zoom: 5.0,
            width_px: width_px.max(1.0),
            height_px: height_px.max(1.0),
            dpr: dpr.max(1.0),
            planet_radius_m: scheduler.planet_radius_m(),
        };
        Ok(Self { _canvas: canvas, scheduler, camera, theme: ThemeId::from_style_str(style_id) })
    }

    pub fn set_style(&mut self, style_id: &str) {
        self.theme = ThemeId::from_style_str(style_id);
    }

    pub fn set_camera(&mut self, center_lon: f64, center_lat: f64, zoom: f64) {
        self.camera.center_lon = center_lon;
        self.camera.center_lat = clamp_lat(center_lat);
        self.camera.zoom = zoom;
    }

    pub fn pump_and_render(&mut self, _now_ms: f64, _upload_budget_ms: f64) -> u32 {
        0
    }

    pub fn pending_tiles(&self) -> u32 {
        self.scheduler.pending_count() as u32
    }

    pub fn stats_json(&self) -> String {
        format!(
            "{{\"backend\":\"webgpu-stub\",\"theme\":\"{}\",\"pendingTiles\":{},\"cachedTiles\":0,\"drawCalls\":0,\"trackedGpuBytes\":0,\"tileSamples\":[]}}",
            self.theme.as_str(),
            self.scheduler.pending_count()
        )
    }

    pub fn capture_rgba(&mut self) -> Result<Vec<u8>, JsError> {
        Err(JsError::new("BakeoffWebGpuEngine::capture_rgba not yet implemented (Stage 2 stub)"))
    }

    pub fn dispose(&mut self) {
        self.scheduler.cancel_stale(&[]);
    }

    pub fn capital_coords(&self) -> Vec<f64> {
        let (lon, lat) = self.scheduler.capital_coord();
        vec![lon, lat]
    }

    pub fn bounds(&self) -> Vec<f64> {
        self.scheduler.world_bounds().to_vec()
    }
}
