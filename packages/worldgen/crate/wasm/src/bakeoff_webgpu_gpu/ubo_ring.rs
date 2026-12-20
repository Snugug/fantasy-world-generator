//! Contiguous dynamic-offset `TileDrawUniforms` ring buffer (`@group(1)`) updated in ONE
//! `queue.writeBuffer` per frame for all world chunks, visible cities, and label passes.

#![cfg(web_sys_unstable_apis)]

use wasm_bindgen::JsError;
use web_sys::{
    GpuBindGroup, GpuBindGroupDescriptor, GpuBindGroupEntry, GpuBindGroupLayout, GpuBuffer,
    GpuBufferBinding, GpuBufferDescriptor, GpuDevice, GpuQueue,
};

use crate::bakeoff_runtime::TileDrawUniforms;

use super::device::{buf_usage, js_err, TILE_UBO_SIZE};

const INITIAL_SLOTS: u32 = 4096;

fn make_bind_group(device: &GpuDevice, bgl: &GpuBindGroupLayout, buf: &GpuBuffer) -> GpuBindGroup {
    let binding = GpuBufferBinding::new(buf);
    binding.set_offset(0);
    binding.set_size(TILE_UBO_SIZE);
    let entries = [GpuBindGroupEntry::new_with_gpu_buffer_binding(0, &binding)];
    let desc = GpuBindGroupDescriptor::new(&entries, bgl);
    desc.set_label("gf-tile-ubo-ring-bg");
    device.create_bind_group(&desc)
}

/// Shared dynamic-offset `@group(1)` uniform ring buffer for all non-terrain draw calls.
pub struct DynamicUboRing {
    pub buffer: GpuBuffer,
    pub bind_group: GpuBindGroup,
    pub stride: u32,
    pub capacity_slots: u32,
    staging: Vec<u8>,
    written_slots: u32,
}

impl DynamicUboRing {
    pub fn new(
        device: &GpuDevice,
        tile_ubo_bgl: &GpuBindGroupLayout,
        stride: u32,
    ) -> Result<Self, JsError> {
        let bytes = INITIAL_SLOTS * stride;
        let desc = GpuBufferDescriptor::new(bytes, buf_usage::UNIFORM | buf_usage::COPY_DST);
        desc.set_label("gf-tile-ubo-ring");
        let buffer = device.create_buffer(&desc).map_err(|e| js_err("gf-tile-ubo-ring", e))?;
        let bind_group = make_bind_group(device, tile_ubo_bgl, &buffer);
        Ok(Self {
            buffer,
            bind_group,
            stride,
            capacity_slots: INITIAL_SLOTS,
            staging: vec![0u8; bytes as usize],
            written_slots: 0,
        })
    }

    /// Ensures the ring holds at least `needed_slots`. Returns `true` if reallocated (caller must
    /// invalidate cached `GPURenderBundle`s that reference `self.bind_group`).
    pub fn ensure_capacity(
        &mut self,
        device: &GpuDevice,
        tile_ubo_bgl: &GpuBindGroupLayout,
        needed_slots: u32,
    ) -> Result<bool, JsError> {
        if needed_slots <= self.capacity_slots {
            return Ok(false);
        }
        let mut next_cap = self.capacity_slots.max(512);
        while next_cap < needed_slots {
            next_cap = next_cap.saturating_mul(2);
        }
        let bytes = next_cap * self.stride;
        let desc = GpuBufferDescriptor::new(bytes, buf_usage::UNIFORM | buf_usage::COPY_DST);
        desc.set_label("gf-tile-ubo-ring-grown");
        let new_buf = device.create_buffer(&desc).map_err(|e| js_err("gf-tile-ubo-ring grow", e))?;
        self.buffer.destroy();
        self.buffer = new_buf;
        self.bind_group = make_bind_group(device, tile_ubo_bgl, &self.buffer);
        self.capacity_slots = next_cap;
        self.staging.resize(bytes as usize, 0);
        Ok(true)
    }

    /// Resets per-frame high-water mark before writing slots.
    #[inline]
    pub fn begin_frame(&mut self) {
        self.written_slots = 0;
    }

    /// Writes `ubo` into `slot` in the CPU staging slice (must be `< capacity_slots`).
    #[inline]
    pub fn write_slot(&mut self, slot: u32, ubo: &TileDrawUniforms) {
        let off = (slot as usize) * (self.stride as usize);
        let end = off + TILE_UBO_SIZE as usize;
        if end <= self.staging.len() {
            self.staging[off..end].copy_from_slice(ubo.as_bytes());
            if slot + 1 > self.written_slots {
                self.written_slots = slot + 1;
            }
        }
    }

    /// Flushes slots `0..written_slots` in ONE single `queue.writeBuffer` call.
    pub fn flush(&self, queue: &GpuQueue) -> Result<(), JsError> {
        if self.written_slots == 0 {
            return Ok(());
        }
        let bytes = (self.written_slots as usize) * (self.stride as usize);
        queue
            .write_buffer_with_u32_and_u8_slice(&self.buffer, 0, &self.staging[..bytes])
            .map_err(|e| js_err("flush tile ubo ring", e))
    }

    #[inline]
    pub fn gpu_bytes(&self) -> u64 {
        (self.capacity_slots as u64) * (self.stride as u64)
    }

    pub fn destroy(&mut self) {
        self.buffer.destroy();
    }
}
