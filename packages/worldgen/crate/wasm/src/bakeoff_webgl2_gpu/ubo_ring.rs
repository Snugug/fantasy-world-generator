//! Idiomatic WebGL2 Dynamic UBO Ring (`UboRing`): stages all per-draw 192-byte `TileDrawUniforms`
//! aligned to `UNIFORM_BUFFER_OFFSET_ALIGNMENT`, uploads the entire frame in ONE `STREAM_DRAW`
//! `bufferData` call (zero mid-frame `bufferSubData` stalls!), and binds slices via
//! `bindBufferRange`.

use web_sys::{WebGl2RenderingContext as GL, WebGlBuffer};

use crate::bakeoff_runtime::{FrameUniforms, TileDrawUniforms};

use super::programs::{FRAME_UBO_BINDING, TILE_UBO_BINDING};

pub const FRAME_UBO_BYTES: i32 = 128;
pub const TILE_UBO_BYTES: i32 = 192;

/// Rounds `size` up to the next multiple of `align` (power-of-two or arbitrary positive `align`).
#[inline]
pub const fn align_up(size: usize, align: usize) -> usize {
    if align <= 1 {
        return size;
    }
    size.div_ceil(align) * align
}

/// CPU-staged dynamic UBO ring + `FrameBlock` buffer.
pub struct UboRing {
    frame_ubo: WebGlBuffer,
    tile_ring_ubo: WebGlBuffer,
    slot_stride: usize,
    staging: Vec<u8>,
    last_uploaded_bytes: u64,
}

impl UboRing {
    pub fn new(gl: &GL) -> Result<Self, String> {
        let align = gl
            .get_parameter(GL::UNIFORM_BUFFER_OFFSET_ALIGNMENT)
            .ok()
            .and_then(|v| v.as_f64())
            .map(|v| (v as usize).max(16))
            .unwrap_or(256);
        let slot_stride = align_up(TILE_UBO_BYTES as usize, align);

        let frame_ubo = gl.create_buffer().ok_or("create_buffer (FrameBlock) failed")?;
        gl.bind_buffer(GL::UNIFORM_BUFFER, Some(&frame_ubo));
        gl.buffer_data_with_i32(GL::UNIFORM_BUFFER, FRAME_UBO_BYTES, GL::STREAM_DRAW);
        gl.bind_buffer_base(GL::UNIFORM_BUFFER, FRAME_UBO_BINDING, Some(&frame_ubo));

        let tile_ring_ubo = gl.create_buffer().ok_or("create_buffer (TileDrawRing) failed")?;
        let init_cap = (slot_stride * 256) as i32;
        gl.bind_buffer(GL::UNIFORM_BUFFER, Some(&tile_ring_ubo));
        gl.buffer_data_with_i32(GL::UNIFORM_BUFFER, init_cap, GL::STREAM_DRAW);
        gl.bind_buffer_range_with_i32_and_i32(
            GL::UNIFORM_BUFFER,
            TILE_UBO_BINDING,
            Some(&tile_ring_ubo),
            0,
            TILE_UBO_BYTES,
        );

        Ok(Self {
            frame_ubo,
            tile_ring_ubo,
            slot_stride,
            staging: Vec::with_capacity(slot_stride * 256),
            last_uploaded_bytes: init_cap as u64,
        })
    }

    #[inline]
    pub const fn slot_stride(&self) -> usize {
        self.slot_stride
    }

    /// Resets CPU staging for a new frame (retaining heap capacity — zero allocations).
    #[inline]
    pub fn begin_frame(&mut self) {
        self.staging.clear();
    }

    /// Appends one `TileDrawUniforms` block into the CPU ring and returns its aligned byte offset.
    #[inline]
    pub fn push_tile(&mut self, ubo: &TileDrawUniforms) -> i32 {
        let offset = self.staging.len();
        let next_len = offset + self.slot_stride;
        self.staging.resize(next_len, 0);
        self.staging[offset..offset + TILE_UBO_BYTES as usize].copy_from_slice(ubo.as_bytes());
        offset as i32
    }

    /// Uploads `FrameBlock` and the entire frame's `TileDrawBlock` ring in ONE `STREAM_DRAW`
    /// call each (orphaning previous storage so the GPU never stalls on in-flight draws).
    pub fn upload_frame_and_ring(&mut self, gl: &GL, frame: &FrameUniforms) {
        gl.bind_buffer(GL::UNIFORM_BUFFER, Some(&self.frame_ubo));
        gl.buffer_data_with_u8_array(GL::UNIFORM_BUFFER, frame.as_bytes(), GL::STREAM_DRAW);
        gl.bind_buffer_base(GL::UNIFORM_BUFFER, FRAME_UBO_BINDING, Some(&self.frame_ubo));

        if !self.staging.is_empty() {
            gl.bind_buffer(GL::UNIFORM_BUFFER, Some(&self.tile_ring_ubo));
            gl.buffer_data_with_u8_array(GL::UNIFORM_BUFFER, &self.staging, GL::STREAM_DRAW);
            self.last_uploaded_bytes = self.staging.len() as u64;
        }
    }

    /// Binds one pre-uploaded `TileDrawBlock` slice at `byte_offset` with zero data transfer.
    #[inline]
    pub fn bind_slot(&self, gl: &GL, byte_offset: i32) {
        gl.bind_buffer_range_with_i32_and_i32(
            GL::UNIFORM_BUFFER,
            TILE_UBO_BINDING,
            Some(&self.tile_ring_ubo),
            byte_offset,
            TILE_UBO_BYTES,
        );
    }

    #[inline]
    pub fn gpu_bytes(&self) -> u64 {
        FRAME_UBO_BYTES as u64 + self.last_uploaded_bytes
    }

    pub fn dispose(&self, gl: &GL) {
        gl.delete_buffer(Some(&self.frame_ubo));
        gl.delete_buffer(Some(&self.tile_ring_ubo));
    }
}
