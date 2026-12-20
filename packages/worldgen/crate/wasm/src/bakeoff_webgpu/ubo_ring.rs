//! Lean dynamic-offset uniform ring buffer with a coalescing per-tile slot free-list allocator.
//!
//! Starts at 512 slots (128 KB instead of 4096 slots = saves 1.75 MB) and gives each cached
//! `GpuTile` its own stable contiguous UBO block so arriving tiles never shift or invalidate
//! already-recorded per-tile `GPURenderBundle`s.

/// Initial dynamic UBO ring capacity in 256-byte slots (`512 * 256 B = 128 KiB`).
pub const INITIAL_UBO_RING_SLOTS: u32 = 512;

/// First-fit coalescing free-list allocator for contiguous per-tile dynamic UBO slot blocks.
#[derive(Default, Debug)]
pub struct UboSlotAllocator {
    next_free: u32,
    free_blocks: Vec<(u32, u32)>,
}

impl UboSlotAllocator {
    /// Allocates a contiguous block of `count` slots, returning `(base_slot, high_water_slots)`.
    pub fn allocate(&mut self, count: u32) -> (u32, u32) {
        if count == 0 {
            return (0, self.next_free);
        }
        if let Some(pos) = self.free_blocks.iter().position(|&(_, len)| len >= count) {
            let (base, len) = self.free_blocks[pos];
            if len == count {
                self.free_blocks.remove(pos);
            } else {
                self.free_blocks[pos] = (base + count, len - count);
            }
            return (base, self.next_free);
        }
        let base = self.next_free;
        self.next_free = self.next_free.saturating_add(count);
        (base, self.next_free)
    }

    /// Returns `[base .. base + count)` to the free list, coalescing adjacent blocks.
    pub fn free(&mut self, base: u32, count: u32) {
        if count == 0 {
            return;
        }
        let pos = self.free_blocks.partition_point(|&(b, _)| b < base);
        self.free_blocks.insert(pos, (base, count));
        if pos + 1 < self.free_blocks.len() {
            let (b0, l0) = self.free_blocks[pos];
            let (b1, l1) = self.free_blocks[pos + 1];
            if b0 + l0 == b1 {
                self.free_blocks[pos] = (b0, l0 + l1);
                self.free_blocks.remove(pos + 1);
            }
        }
        if pos > 0 {
            let (b0, l0) = self.free_blocks[pos - 1];
            let (b1, l1) = self.free_blocks[pos];
            if b0 + l0 == b1 {
                self.free_blocks[pos - 1] = (b0, l0 + l1);
                self.free_blocks.remove(pos);
            }
        }
        while let Some(&(b, l)) = self.free_blocks.last() {
            if b + l == self.next_free {
                self.next_free = b;
                self.free_blocks.pop();
            } else {
                break;
            }
        }
    }

    pub fn clear(&mut self) {
        self.next_free = 0;
        self.free_blocks.clear();
    }

    #[inline]
    pub fn high_water(&self) -> u32 {
        self.next_free
    }
}

/// Sorts and merges adjacent or overlapping `(base_slot, count)` runs in place.
pub fn coalesce_slot_runs(runs: &mut Vec<(u32, u32)>) {
    if runs.len() <= 1 {
        return;
    }
    runs.sort_unstable_by_key(|&(base, _)| base);
    let mut write = 0usize;
    for read in 1..runs.len() {
        let (b0, l0) = runs[write];
        let (b1, l1) = runs[read];
        if b1 <= b0.saturating_add(l0) {
            let end = (b0 + l0).max(b1 + l1);
            runs[write] = (b0, end - b0);
        } else {
            write += 1;
            runs[write] = (b1, l1);
        }
    }
    runs.truncate(write + 1);
}

#[cfg(web_sys_unstable_apis)]
mod gpu_impl {
    use wasm_bindgen::JsError;
    use web_sys::{
        GpuBindGroup, GpuBindGroupDescriptor, GpuBindGroupEntry, GpuBindGroupLayout, GpuBuffer,
        GpuBufferBinding, GpuBufferDescriptor, GpuDevice, GpuQueue,
    };

    use crate::bakeoff_runtime::{LayerPassSpec, LruTileCache, TileDrawUniforms, TileKey};
    use crate::bakeoff_webgpu::device::{buf_usage, js_err, TILE_UBO_SIZE};
    use crate::bakeoff_webgpu::gpu_tile::GpuTile;

    use super::{coalesce_slot_runs, UboSlotAllocator, INITIAL_UBO_RING_SLOTS};

    /// Shared dynamic-offset `@group(1)` uniform ring buffer with coalesced range uploads.
    pub struct DynamicUboRing {
        pub buffer: GpuBuffer,
        pub stride: u32,
        pub capacity_slots: u32,
        pub generation: u64,
        pub mesh_tile_bg: GpuBindGroup,
        allocator: UboSlotAllocator,
        staging: Vec<u8>,
        dirty_runs: Vec<(u32, u32)>,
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
            let buffer = device
                .create_buffer(&desc)
                .map_err(|e| js_err("tile-ubo-ring", e))?;
            let mesh_tile_bg = create_mesh_tile_bg(device, mesh_tile_bgl, &buffer);
            Ok(Self {
                buffer,
                stride,
                capacity_slots: cap,
                generation: 1,
                mesh_tile_bg,
                allocator: UboSlotAllocator::default(),
                staging: vec![0u8; bytes as usize],
                dirty_runs: Vec::with_capacity(32),
            })
        }

        #[inline]
        pub fn allocate_slots(&mut self, count: u32) -> (u32, u32) {
            self.allocator.allocate(count)
        }

        #[inline]
        pub fn free_slots(&mut self, base: u32, count: u32) {
            self.allocator.free(base, count);
        }

        /// Grows the UBO ring if `needed_slots` exceeds capacity; returns `true` if reallocated.
        pub fn ensure_capacity(
            &mut self,
            device: &GpuDevice,
            mesh_tile_bgl: &GpuBindGroupLayout,
            needed_slots: u32,
        ) -> Result<bool, JsError> {
            if needed_slots <= self.capacity_slots {
                return Ok(false);
            }
            let mut next_cap = self.capacity_slots.max(INITIAL_UBO_RING_SLOTS);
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
            self.generation = self.generation.wrapping_add(1).max(1);
            self.mesh_tile_bg = create_mesh_tile_bg(device, mesh_tile_bgl, &self.buffer);
            self.staging.resize(bytes as usize, 0);
            Ok(true)
        }

        /// Packs active `TileDrawUniforms` for each unique visible tile and uploads coalesced runs.
        pub fn upload_visible_tiles(
            &mut self,
            queue: &GpuQueue,
            tile_cache: &LruTileCache<GpuTile>,
            visible_tiles: &[(TileKey, [f32; 16])],
            plan: &[LayerPassSpec],
        ) -> Result<(), JsError> {
            self.dirty_runs.clear();
            let stride = self.stride as usize;
            for &(data_key, matrix_wgpu) in visible_tiles {
                let Some(tile) = tile_cache.peek(data_key) else {
                    continue;
                };
                let Some(cached) = tile.cached_bundles.as_ref() else {
                    continue;
                };
                if cached.active_ubo_passes.is_empty() {
                    continue;
                }
                let mut min_slot = u32::MAX;
                let mut max_slot = 0u32;
                for &(ubo_slot, pass_idx) in &cached.active_ubo_passes {
                    let pass = &plan[pass_idx as usize];
                    let ubo = TileDrawUniforms::from_pass(matrix_wgpu, data_key, pass);
                    let off = (ubo_slot as usize) * stride;
                    self.staging[off..off + TILE_UBO_SIZE as usize].copy_from_slice(ubo.as_bytes());
                    min_slot = min_slot.min(ubo_slot);
                    max_slot = max_slot.max(ubo_slot);
                }
                self.dirty_runs.push((min_slot, max_slot - min_slot + 1));
            }
            coalesce_slot_runs(&mut self.dirty_runs);
            for &(base, count) in &self.dirty_runs {
                let byte_off = base * self.stride;
                let byte_end = (base + count) * self.stride;
                queue
                    .write_buffer_with_u32_and_u8_slice(
                        &self.buffer,
                        byte_off,
                        &self.staging[byte_off as usize..byte_end as usize],
                    )
                    .map_err(|e| js_err("upload tile ubo ring", e))?;
            }
            Ok(())
        }

        #[inline]
        pub fn gpu_bytes(&self) -> u64 {
            (self.capacity_slots as u64) * (self.stride as u64)
        }

        pub fn destroy(&mut self) {
            self.allocator.clear();
            self.buffer.destroy();
        }
    }
}

#[cfg(web_sys_unstable_apis)]
pub use gpu_impl::DynamicUboRing;
