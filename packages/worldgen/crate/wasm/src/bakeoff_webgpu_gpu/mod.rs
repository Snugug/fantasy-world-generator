//! Contender A — Pure Rust/WASM (`web-sys`) GPU-First WebGPU engine (`BakeoffWebGpuGpuEngine`):
//! overlapped async pipeline pre-compilation, batched `r32float` compute terrain tiles, upload-once
//! 16×16 RTC world polygons & direct vertex-pulled lines, GPU compute frustum culling & atomic
//! bitmask label collision, lazy on-demand Rayon-synthesized cities, hardware `timestamp-query`,
//! and standalone post-process directly to the swapchain.

#![allow(unexpected_cfgs)]

#[cfg(web_sys_unstable_apis)]
pub mod city_gpu;
#[cfg(web_sys_unstable_apis)]
pub mod city_manager;
#[cfg(web_sys_unstable_apis)]
pub mod city_pass;
#[cfg(web_sys_unstable_apis)]
pub mod compute_pass;
pub mod device;
#[cfg(web_sys_unstable_apis)]
pub mod engine;
#[cfg(web_sys_unstable_apis)]
pub mod engine_frame;
#[cfg(web_sys_unstable_apis)]
pub mod layouts;
#[cfg(web_sys_unstable_apis)]
pub mod pipelines;
#[cfg(web_sys_unstable_apis)]
pub mod pipelines_desc;
#[cfg(web_sys_unstable_apis)]
pub mod render_pass;
#[cfg(web_sys_unstable_apis)]
pub mod targets;
#[cfg(web_sys_unstable_apis)]
pub mod terrain_gpu;
pub mod terrain_pack_gpu;
#[cfg(web_sys_unstable_apis)]
pub mod timestamps;
#[cfg(web_sys_unstable_apis)]
pub mod ubo_ring;
#[cfg(web_sys_unstable_apis)]
pub mod world_bundles;
#[cfg(web_sys_unstable_apis)]
pub mod world_gpu;
pub mod world_pack;

#[cfg(test)]
mod tests;

#[cfg(web_sys_unstable_apis)]
pub use engine::BakeoffWebGpuGpuEngine;
#[cfg(web_sys_unstable_apis)]
pub use pipelines::BakeoffWebGpuGpuPrecompile;
