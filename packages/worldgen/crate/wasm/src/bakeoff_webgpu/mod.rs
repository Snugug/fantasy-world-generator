//! Candidate B — Pure Rust/WASM (`web-sys`) WASM-Tiles + WebGPU Render Engine
//! (`GPURenderBundle` per-tile cache + non-blocking `rayon::spawn` `TileScheduler` +
//! overlapped async pipeline pre-compilation + hardware `timestamp-query`).

#![allow(unexpected_cfgs)]

pub mod bundles;
pub mod device;
#[cfg(web_sys_unstable_apis)]
pub mod engine;
pub mod gpu_tile;
#[cfg(web_sys_unstable_apis)]
pub mod gpu_timer;
#[cfg(web_sys_unstable_apis)]
pub mod layouts;
pub mod pipelines;
#[cfg(web_sys_unstable_apis)]
pub mod render;
#[cfg(web_sys_unstable_apis)]
pub mod render_pass;
#[cfg(web_sys_unstable_apis)]
pub mod shaders;
#[cfg(web_sys_unstable_apis)]
pub mod targets;
pub mod ubo_ring;

#[cfg(test)]
mod tests;

#[cfg(web_sys_unstable_apis)]
pub use engine::BakeoffWebGpuEngine;
#[cfg(web_sys_unstable_apis)]
pub use pipelines::BakeoffWebGpuPrecompile;
