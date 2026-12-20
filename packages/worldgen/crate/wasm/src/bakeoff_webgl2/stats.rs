//! WASM linear-memory telemetry and `BakeoffFrameStats` JSON formatting for Candidate C.

use std::fmt::Write as _;

#[cfg(target_arch = "wasm32")]
pub fn wasm_memory_bytes() -> u64 {
    use wasm_bindgen::{JsCast, JsValue};
    let Ok(mem) = wasm_bindgen::memory().dyn_into::<js_sys::WebAssembly::Memory>() else {
        return 0;
    };
    let buf = mem.buffer();
    js_sys::Reflect::get(&buf, &JsValue::from_str("byteLength"))
        .ok()
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0) as u64
}

#[cfg(not(target_arch = "wasm32"))]
pub fn wasm_memory_bytes() -> u64 {
    0
}

#[derive(Clone, Copy, Debug)]
pub struct TileTimingSample {
    pub z: u32,
    pub x: u32,
    pub y: u32,
    pub total_ms: f64,
    pub queue_wait_ms: f64,
    pub compile_ms: f64,
    pub cpu_prep_ms: f64,
    pub upload_ms: f64,
}

/// Formats `BakeoffFrameStats` JSON matching `packages/app/src/bakeoff/types.ts`.
pub fn format_stats_json(
    pending_tiles: usize,
    cached_tiles: usize,
    draw_calls: u32,
    wasm_memory_bytes: u64,
    tracked_gpu_bytes: u64,
    samples: &[TileTimingSample],
) -> String {
    let mut out = String::with_capacity(160 + samples.len() * 128);
    let _ = write!(
        out,
        "{{\"pendingTiles\":{pending_tiles},\"cachedTiles\":{cached_tiles},\"drawCalls\":{draw_calls},\"wasmMemoryBytes\":{wasm_memory_bytes},\"trackedGpuBytes\":{tracked_gpu_bytes},\"tileSamples\":["
    );
    for (i, s) in samples.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        let _ = write!(
            out,
            "{{\"z\":{},\"x\":{},\"y\":{},\"totalMs\":{:.3},\"queueWaitMs\":{:.3},\"compileMs\":{:.3},\"cpuPrepMs\":{:.3},\"uploadMs\":{:.3}}}",
            s.z, s.x, s.y, s.total_ms, s.queue_wait_ms, s.compile_ms, s.cpu_prep_ms, s.upload_ms
        );
    }
    out.push_str("]}");
    out
}
