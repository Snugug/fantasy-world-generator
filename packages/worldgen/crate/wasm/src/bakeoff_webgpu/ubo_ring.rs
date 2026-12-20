//! Contiguous dynamic-offset uniform ring buffer for per-(slot, pass) `TileDrawUniforms`.

#![cfg(web_sys_unstable_apis)]

use wasm_bindgen::JsError;
use web_sys::{
    GpuBindGroup, GpuBindGroupDescriptor, GpuBindGroupEntry, GpuBindGroupLayout, GpuBuffer,
    GpuBufferBinding, GpuBufferDescriptor, GpuDevice, GpuQueue,
};

use crate::bakeoff_runtime::{LayerPassSpec, RenderSlot, TileDrawUniforms};

use super::bundles::UboWriteEntry;
use super::device::{buf_usage, js_err, TILE_UBO_SIZE};

const INITIAL_UBO_RING_SLOTS: u32 = 4096;

/// Shared dynamic-offset `@group(1)` uniform ring buffer updated in a single `writeBuffer` per frame.
pub struct DynamicUboRing {
    pub buffer: GpuBuffer,
    pub stride: u32,
    pub capacity_slots: u32,
    pub mesh_tile_bg: GpuBindGroup,
    staging: Vec<u8>,
}

fn create_mesh_tile_bg(
    device: &GpuDevice,
    bgl: &GpuBindGroupLayout,
    buf: &GpuBuffer,
) -> GpuBindGroup {
    let binding = GpuBufferBinding::new(buf);
    binding.set_offset(0);
    binding.set_size(TILE_UBO_SIZE);
    let entries = [GpuBindGroupEntry::new_with_gpu_buffer_binding(0, &binding)];
    let desc = GpuBindGroupDescriptor::new(&entries, bgl);
    desc.set_label("mesh-tile-dynamic-bg");
    device.create_bind_group(&desc)
}

impl DynamicUboRing {
    pub fn new(
        device: &GpuDevice,
        mesh_tile_bgl: &GpuBindGroupLayout,
        stride: u32,
    ) -> Result<Self, JsError> {
        let cap = INITIAL_UBO_RING_SLOTS;
        let bytes = cap * stride;
        let desc = GpuBufferDescriptor::new(bytes, buf_usage::UNIFORM | buf_usage::COPY_DST);
        desc.set_label("tile-ubo-ring");
        let buffer = device.create_buffer(&desc).map_err(|e| js_err("tile-ubo-ring", e))?;
        let mesh_tile_bg = create_mesh_tile_bg(device, mesh_tile_bgl, &buffer);
        Ok(Self {
            buffer,
            stride,
            capacity_slots: cap,
            mesh_tile_bg,
            staging: vec![0u8; bytes as usize],
        })
    }

    /// Grows the UBO ring if `needed_slots` exceeds current capacity; returns `true` if reallocated.
    pub fn ensure_capacity(
        &mut self,
        device: &GpuDevice,
        mesh_tile_bgl: &GpuBindGroupLayout,
        needed_slots: u32,
    ) -> Result<bool, JsError> {
        if needed_slots <= self.capacity_slots {
            return Ok(false);
        }
        let mut next_cap = self.capacity_slots.max(256);
        while next_cap < needed_slots {
            next_cap = next_cap.saturating_mul(2);
        }
        let bytes = next_cap * self.stride;
        let desc = GpuBufferDescriptor::new(bytes, buf_usage::UNIFORM | buf_usage::COPY_DST);
        desc.set_label("tile-ubo-ring-grown");
        let new_buf = device
            .create_buffer(&desc)
            .map_err(|e| js_err("tile-ubo-ring grow", e))?;
        self.buffer.destroy();
        self.buffer = new_buf;
        self.capacity_slots = next_cap;
        self.mesh_tile_bg = create_mesh_tile_bg(device, mesh_tile_bgl, &self.buffer);
        self.staging.resize(bytes as usize, 0);
        Ok(true)
    }

    /// Packs all active `(slot, pass)` `TileDrawUniforms` into `staging` and uploads in one call.
    pub fn upload_frame_slots(
        &mut self,
        queue: &GpuQueue,
        slots: &[RenderSlot],
        plan: &[LayerPassSpec],
        writes: &[UboWriteEntry],
    ) -> Result<(), JsError> {
        if writes.is_empty() {
            return Ok(());
        }
        let stride = self.stride as usize;
        let total_bytes = writes.len() * stride;
        if self.staging.len() < total_bytes {
            self.staging.resize(total_bytes, 0);
        }
        for w in writes {
            let slot = &slots[w.slot_index as usize];
            let pass = &plan[w.pass_index as usize];
            let ubo = TileDrawUniforms::from_pass(slot.matrix_wgpu, slot.data, pass);
            let off = (w.ubo_slot as usize) * stride;
            self.staging[off..off + TILE_UBO_SIZE as usize].copy_from_slice(ubo.as_bytes());
        }
        queue
            .write_buffer_with_u32_and_u8_slice(&self.buffer, 0, &self.staging[..total_bytes])
            .map_err(|e| js_err("upload tile ubo ring", e))
    }

    #[inline]
    pub fn gpu_bytes(&self) -> u64 {
        (self.capacity_slots as u64) * (self.stride as u64)
    }

    pub fn destroy(&mut self) {
        self.buffer.destroy();
    }
}
