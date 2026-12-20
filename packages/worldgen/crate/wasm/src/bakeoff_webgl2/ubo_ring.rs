//! WebGL2 Dynamic UBO Ring (`UboRing`):
//! - Queries `UNIFORM_BUFFER_OFFSET_ALIGNMENT` once at init (`stride = align_up(192, align)`).
//! - Packs all active `(pass, slot)` `TileDrawUniforms` into a reusable Rust staging buffer before
//!   issuing any draws, then orphans + uploads the entire frame in ONE `bufferData(..., STREAM_DRAW)`
//!   call per frame and selects each draw's slice via `bindBufferRange` (zero mid-frame `bufferSubData`).

use web_sys::{WebGl2RenderingContext as GL, WebGlBuffer};

use crate::bakeoff_runtime::{FrameUniforms, TileDrawUniforms};

use super::programs::{FRAME_UBO_BINDING, TILE_UBO_BINDING};

pub const FRAME_UBO_SIZE: usize = std::mem::size_of::<FrameUniforms>();
pub const TILE_UBO_SIZE: usize = std::mem::size_of::<TileDrawUniforms>();

const DEFAULT_UBO_ALIGNMENT: usize = 256;

/// Rounds `size` up to the nearest multiple of `align` (safe for any `align >= 1`).
#[inline]
pub const fn align_up(size: usize, align: usize) -> usize {
    let a = if align == 0 { 1 } else { align };
    size.div_ceil(a) * a
}

/// Reusable `FrameBlock` UBO + dynamic `TileDrawBlock` UBO ring for zero mid-frame stalls.
pub struct UboRing {
    frame_ubo: WebGlBuffer,
    tile_ring_ubo: WebGlBuffer,
    tile_stride: usize,
    staging: Vec<u8>,
    tile_gpu_bytes: usize,
}

impl UboRing {
    pub fn new(gl: &GL) -> Result<Self, String> {
        let align = gl
            .get_parameter(GL::UNIFORM_BUFFER_OFFSET_ALIGNMENT)
            .ok()
            .and_then(|v| v.as_f64())
            .map(|v| v.round().max(16.0) as usize)
            .unwrap_or(DEFAULT_UBO_ALIGNMENT);
        let tile_stride = align_up(TILE_UBO_SIZE, align);

        let frame_ubo = gl.create_buffer().ok_or("create_buffer (FrameBlock) failed")?;
        let Some(tile_ring_ubo) = gl.create_buffer() else {
            gl.delete_buffer(Some(&frame_ubo));
            return Err("create_buffer (TileDrawBlock ring) failed".to_string());
        };

        gl.bind_buffer(GL::UNIFORM_BUFFER, Some(&frame_ubo));
        gl.buffer_data_with_i32(GL::UNIFORM_BUFFER, FRAME_UBO_SIZE as i32, GL::STREAM_DRAW);
        gl.bind_buffer_base(GL::UNIFORM_BUFFER, FRAME_UBO_BINDING, Some(&frame_ubo));

        gl.bind_buffer(GL::UNIFORM_BUFFER, Some(&tile_ring_ubo));
        gl.buffer_data_with_i32(GL::UNIFORM_BUFFER, tile_stride as i32, GL::STREAM_DRAW);
        gl.bind_buffer_range_with_i32_and_i32(
            GL::UNIFORM_BUFFER,
            TILE_UBO_BINDING,
            Some(&tile_ring_ubo),
            0,
            TILE_UBO_SIZE as i32,
        );
        gl.bind_buffer(GL::UNIFORM_BUFFER, None);

        Ok(Self {
            frame_ubo,
            tile_ring_ubo,
            tile_stride,
            staging: Vec::with_capacity(tile_stride * 256),
            tile_gpu_bytes: tile_stride,
        })
    }

    /// Resets the staging cursor for a new frame (retaining allocated capacity).
    #[inline]
    pub fn begin_frame(&mut self) {
        self.staging.clear();
    }

    /// Appends one `TileDrawUniforms` block padded to `tile_stride` and returns its byte offset.
    #[inline]
    pub fn push_tile(&mut self, tile: &TileDrawUniforms) -> i32 {
        let offset = self.staging.len();
        self.staging.extend_from_slice(tile.as_bytes());
        let pad = self.tile_stride - TILE_UBO_SIZE;
        if pad > 0 {
            self.staging.resize(offset + self.tile_stride, 0);
        }
        offset as i32
    }

    /// Orphans and uploads `FrameUniforms` in one `STREAM_DRAW` `bufferData` call.
    #[inline]
    pub fn upload_frame(&self, gl: &GL, frame: &FrameUniforms) {
        gl.bind_buffer(GL::UNIFORM_BUFFER, Some(&self.frame_ubo));
        gl.buffer_data_with_u8_array(GL::UNIFORM_BUFFER, frame.as_bytes(), GL::STREAM_DRAW);
        gl.bind_buffer_base(GL::UNIFORM_BUFFER, FRAME_UBO_BINDING, Some(&self.frame_ubo));
    }

    /// Orphans and uploads all staged `TileDrawUniforms` in ONE `STREAM_DRAW` `bufferData` call.
    pub fn upload_tiles(&mut self, gl: &GL) {
        if self.staging.is_empty() {
            return;
        }
        gl.bind_buffer(GL::UNIFORM_BUFFER, Some(&self.tile_ring_ubo));
        gl.buffer_data_with_u8_array(GL::UNIFORM_BUFFER, &self.staging, GL::STREAM_DRAW);
        self.tile_gpu_bytes = self.staging.len();
    }

    /// Binds one aligned `TileDrawUniforms` slice for the upcoming draw call (zero uploads).
    #[inline]
    pub fn bind_tile_range(&self, gl: &GL, byte_offset: i32) {
        gl.bind_buffer_range_with_i32_and_i32(
            GL::UNIFORM_BUFFER,
            TILE_UBO_BINDING,
            Some(&self.tile_ring_ubo),
            byte_offset,
            TILE_UBO_SIZE as i32,
        );
    }

    #[inline]
    pub fn tracked_gpu_bytes(&self) -> u64 {
        (FRAME_UBO_SIZE + self.tile_gpu_bytes) as u64
    }

    pub fn dispose(&self, gl: &GL) {
        gl.delete_buffer(Some(&self.frame_ubo));
        gl.delete_buffer(Some(&self.tile_ring_ubo));
    }
}
