//! Non-blocking 3-slot WebGPU `timestamp-query` ring measuring true hardware GPU execution time
//! across the MRT scene pass + full-screen post-process pass.

#![cfg(web_sys_unstable_apis)]

use wasm_bindgen::JsError;
use web_sys::{
    GpuBuffer, GpuBufferDescriptor, GpuCommandEncoder, GpuDevice, GpuQuerySet,
    GpuQuerySetDescriptor, GpuQueryType, GpuRenderPassTimestampWrites,
};

use super::device::{buf_usage, js_err};

/// Number of pipelined timestamp readback slots (allows frame `N` to write while `N-1`/`N-2` map).
pub const TIMESTAMP_RING_SLOTS: usize = 3;
const QUERIES_PER_FRAME: u32 = 4;
const RESOLVE_SLOT_STRIDE: u32 = 256;
const READBACK_BYTES: u32 = QUERIES_PER_FRAME * 8;

/// Timestamp write descriptors attached to a single frame's scene and post render passes.
pub struct FrameTimestampWrites {
    pub slot: usize,
    pub scene: GpuRenderPassTimestampWrites,
    pub post: GpuRenderPassTimestampWrites,
}

/// Pipelined 3-slot `GpuQuerySet` + `MAP_READ` buffer ring for hardware GPU timing.
pub struct GpuTimestampRing {
    query_set: GpuQuerySet,
    resolve_buf: GpuBuffer,
    read_bufs: [GpuBuffer; TIMESTAMP_RING_SLOTS],
    in_use: [bool; TIMESTAMP_RING_SLOTS],
    cursor: usize,
    last_submitted_slot: Option<usize>,
}

fn create_read_buf(device: &GpuDevice, idx: usize) -> Result<GpuBuffer, JsError> {
    let desc = GpuBufferDescriptor::new(READBACK_BYTES, buf_usage::COPY_DST | buf_usage::MAP_READ);
    desc.set_label(&format!("gpu-ts-read-{idx}"));
    device
        .create_buffer(&desc)
        .map_err(|e| js_err("gpu-ts-read buffer", e))
}

fn make_pass_writes(query_set: &GpuQuerySet, begin: u32, end: u32) -> GpuRenderPassTimestampWrites {
    let w = GpuRenderPassTimestampWrites::new(query_set);
    w.set_beginning_of_pass_write_index(begin);
    w.set_end_of_pass_write_index(end);
    w
}

impl GpuTimestampRing {
    pub fn new(device: &GpuDevice) -> Result<Self, JsError> {
        let total_queries = QUERIES_PER_FRAME * (TIMESTAMP_RING_SLOTS as u32);
        let qs_desc = GpuQuerySetDescriptor::new(total_queries, GpuQueryType::Timestamp);
        qs_desc.set_label("bakeoff-gpu-timestamps");
        let query_set = device
            .create_query_set(&qs_desc)
            .map_err(|e| js_err("create_query_set", e))?;

        let resolve_bytes = RESOLVE_SLOT_STRIDE * (TIMESTAMP_RING_SLOTS as u32);
        let r_desc =
            GpuBufferDescriptor::new(resolve_bytes, buf_usage::QUERY_RESOLVE | buf_usage::COPY_SRC);
        r_desc.set_label("gpu-ts-resolve");
        let resolve_buf = match device.create_buffer(&r_desc) {
            Ok(b) => b,
            Err(e) => {
                query_set.destroy();
                return Err(js_err("gpu-ts-resolve buffer", e));
            }
        };

        let mut bufs: Vec<GpuBuffer> = Vec::with_capacity(TIMESTAMP_RING_SLOTS);
        for i in 0..TIMESTAMP_RING_SLOTS {
            match create_read_buf(device, i) {
                Ok(b) => bufs.push(b),
                Err(e) => {
                    for b in bufs {
                        b.destroy();
                    }
                    resolve_buf.destroy();
                    query_set.destroy();
                    return Err(e);
                }
            }
        }
        let read_bufs: [GpuBuffer; TIMESTAMP_RING_SLOTS] =
            bufs.try_into().map_err(|_| JsError::new("timestamp read buffer count mismatch"))?;
        Ok(Self {
            query_set,
            resolve_buf,
            read_bufs,
            in_use: [false; TIMESTAMP_RING_SLOTS],
            cursor: 0,
            last_submitted_slot: None,
        })
    }

    /// Acquires an idle slot for the current frame; returns `None` if all 3 slots are busy mapping.
    pub fn begin_frame(&mut self) -> Option<FrameTimestampWrites> {
        self.last_submitted_slot = None;
        for step in 0..TIMESTAMP_RING_SLOTS {
            let slot = (self.cursor + step) % TIMESTAMP_RING_SLOTS;
            if !self.in_use[slot] {
                self.cursor = (slot + 1) % TIMESTAMP_RING_SLOTS;
                let base = (slot as u32) * QUERIES_PER_FRAME;
                return Some(FrameTimestampWrites {
                    slot,
                    scene: make_pass_writes(&self.query_set, base, base + 1),
                    post: make_pass_writes(&self.query_set, base + 2, base + 3),
                });
            }
        }
        None
    }

    /// Resolves queries for `slot` and copies the 32-byte timestamp block into its `MAP_READ` buffer.
    pub fn resolve_frame(&mut self, encoder: &GpuCommandEncoder, slot: usize) {
        let first_query = (slot as u32) * QUERIES_PER_FRAME;
        let resolve_off = (slot as u32) * RESOLVE_SLOT_STRIDE;
        encoder.resolve_query_set_with_u32(
            &self.query_set,
            first_query,
            QUERIES_PER_FRAME,
            &self.resolve_buf,
            resolve_off,
        );
        let _ = encoder.copy_buffer_to_buffer_with_u32_and_u32_and_u32(
            &self.resolve_buf,
            resolve_off,
            &self.read_bufs[slot],
            0,
            READBACK_BYTES,
        );
        self.in_use[slot] = true;
        self.last_submitted_slot = Some(slot);
    }

    /// Returns and clears the slot submitted on the most recent frame (`-1` if none).
    pub fn take_submitted_slot(&mut self) -> i32 {
        self.last_submitted_slot.take().map_or(-1, |s| s as i32)
    }

    /// Returns a cloned handle to `read_bufs[slot]` for async JS `mapAsync(READ)` readback.
    pub fn readback_buffer(&self, slot: usize) -> Option<GpuBuffer> {
        self.read_bufs.get(slot).cloned()
    }

    /// Marks `slot` idle again once JS finishes reading and unmapping its `MAP_READ` buffer.
    pub fn release_slot(&mut self, slot: usize) {
        if let Some(flag) = self.in_use.get_mut(slot) {
            *flag = false;
        }
    }

    #[inline]
    pub fn gpu_bytes(&self) -> u64 {
        (RESOLVE_SLOT_STRIDE as u64 + READBACK_BYTES as u64) * (TIMESTAMP_RING_SLOTS as u64)
    }

    pub fn destroy(&mut self) {
        self.query_set.destroy();
        self.resolve_buf.destroy();
        for buf in &self.read_bufs {
            buf.destroy();
        }
        self.in_use = [false; TIMESTAMP_RING_SLOTS];
        self.last_submitted_slot = None;
    }
}
