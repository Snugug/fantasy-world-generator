//! Non-blocking hardware WebGPU `timestamp-query` ring (`GpuQuerySet` + 3 `MAP_READ` buffers)
//! so `stepFrame` measures true GPU nanoseconds across compute + scene + post passes with zero
//! pipeline stalls.

#![cfg(web_sys_unstable_apis)]

use wasm_bindgen::JsError;
use web_sys::{
    GpuBuffer, GpuBufferDescriptor, GpuCommandEncoder, GpuComputePassTimestampWrites, GpuDevice,
    GpuQuerySet, GpuQuerySetDescriptor, GpuQueryType, GpuRenderPassTimestampWrites,
};

use super::device::{buf_usage, js_err};

/// 6 timestamp slots per frame: compute [0, 1], scene [2, 3], post [4, 5].
pub const TIMESTAMP_COUNT: u32 = 6;
/// Byte size of 6 resolved 64-bit GPU timestamps (`6 * 8 = 48` B).
pub const TIMESTAMP_BYTES: u32 = TIMESTAMP_COUNT * 8;
const RING_LEN: usize = 3;

/// Active timestamp recording handle for one submitted frame.
#[derive(Clone, Copy, Debug)]
pub struct PendingTimestampReadback {
    pub slot: u32,
    pub has_compute: bool,
}

/// Optional `timestamp-query` ring managing 1 `GpuQuerySet`, 1 resolve buffer, and 3 readback slots.
pub struct TimestampRing {
    query_set: GpuQuerySet,
    resolve_buf: GpuBuffer,
    readback_bufs: [GpuBuffer; RING_LEN],
    in_flight: [bool; RING_LEN],
    next_slot: usize,
    last_pending: Option<PendingTimestampReadback>,
}

impl TimestampRing {
    /// Creates a `TimestampRing` if `enabled` is true (i.e., `timestamp-query` feature enabled).
    pub fn try_new(device: &GpuDevice, enabled: bool) -> Result<Option<Self>, JsError> {
        if !enabled {
            return Ok(None);
        }
        let qs_desc = GpuQuerySetDescriptor::new(TIMESTAMP_COUNT, GpuQueryType::Timestamp);
        qs_desc.set_label("gf-timestamp-queryset");
        let query_set = device
            .create_query_set(&qs_desc)
            .map_err(|e| js_err("create_query_set", e))?;

        let r_desc = GpuBufferDescriptor::new(
            TIMESTAMP_BYTES,
            buf_usage::QUERY_RESOLVE | buf_usage::COPY_SRC,
        );
        r_desc.set_label("gf-timestamp-resolve");
        let resolve_buf = device
            .create_buffer(&r_desc)
            .map_err(|e| js_err("timestamp resolve buffer", e))?;

        let mut bufs = Vec::with_capacity(RING_LEN);
        for i in 0..RING_LEN {
            let d = GpuBufferDescriptor::new(
                TIMESTAMP_BYTES,
                buf_usage::MAP_READ | buf_usage::COPY_DST,
            );
            d.set_label(&format!("gf-timestamp-readback-{i}"));
            bufs.push(
                device
                    .create_buffer(&d)
                    .map_err(|e| js_err("timestamp readback buffer", e))?,
            );
        }
        let readback_bufs: [GpuBuffer; RING_LEN] = bufs
            .try_into()
            .map_err(|_| JsError::new("timestamp readback ring init failed"))?;

        Ok(Some(Self {
            query_set,
            resolve_buf,
            readback_bufs,
            in_flight: [false; RING_LEN],
            next_slot: 0,
            last_pending: None,
        }))
    }

    /// Reserves a free readback slot for the current frame; returns `None` if all 3 are busy.
    pub fn begin_frame(&mut self) -> Option<usize> {
        for off in 0..RING_LEN {
            let idx = (self.next_slot + off) % RING_LEN;
            if !self.in_flight[idx] {
                self.next_slot = (idx + 1) % RING_LEN;
                return Some(idx);
            }
        }
        None
    }

    pub fn compute_writes(&self) -> GpuComputePassTimestampWrites {
        let tw = GpuComputePassTimestampWrites::new(&self.query_set);
        tw.set_beginning_of_pass_write_index(0);
        tw.set_end_of_pass_write_index(1);
        tw
    }

    pub fn scene_writes(&self) -> GpuRenderPassTimestampWrites {
        let tw = GpuRenderPassTimestampWrites::new(&self.query_set);
        tw.set_beginning_of_pass_write_index(2);
        tw.set_end_of_pass_write_index(3);
        tw
    }

    pub fn post_writes(&self) -> GpuRenderPassTimestampWrites {
        let tw = GpuRenderPassTimestampWrites::new(&self.query_set);
        tw.set_beginning_of_pass_write_index(4);
        tw.set_end_of_pass_write_index(5);
        tw
    }

    /// Encodes `resolveQuerySet` + `copyBufferToBuffer` into `readback_bufs[slot]`.
    pub fn resolve_frame(
        &mut self,
        encoder: &GpuCommandEncoder,
        slot: usize,
        has_compute: bool,
    ) -> Result<(), JsError> {
        encoder
            .resolve_query_set_with_u32(&self.query_set, 0, TIMESTAMP_COUNT, &self.resolve_buf, 0);
        encoder
            .copy_buffer_to_buffer_with_u32_and_u32_and_u32(
                &self.resolve_buf,
                0,
                &self.readback_bufs[slot],
                0,
                TIMESTAMP_BYTES,
            )
            .map_err(|e| js_err("copy timestamp resolve", e))?;
        self.in_flight[slot] = true;
        self.last_pending = Some(PendingTimestampReadback {
            slot: slot as u32,
            has_compute,
        });
        Ok(())
    }

    /// Pops the most recently submitted readback `(slot, buffer, has_compute)` for non-blocking JS map.
    pub fn take_pending(&mut self) -> Option<(u32, GpuBuffer, bool)> {
        let p = self.last_pending.take()?;
        let buf = self.readback_bufs[p.slot as usize].clone();
        Some((p.slot, buf, p.has_compute))
    }

    /// Returns a completed readback slot to the ring after JS unmaps it.
    pub fn release_slot(&mut self, slot: u32) {
        if let Some(flag) = self.in_flight.get_mut(slot as usize) {
            *flag = false;
        }
    }

    pub fn tracked_gpu_bytes(&self) -> u64 {
        (TIMESTAMP_BYTES as u64) * ((RING_LEN + 1) as u64)
    }

    pub fn destroy(&mut self) {
        self.query_set.destroy();
        self.resolve_buf.destroy();
        for b in &self.readback_bufs {
            b.destroy();
        }
        self.in_flight = [false; RING_LEN];
        self.last_pending = None;
    }
}
