//! Per-tile WebGPU geometry packed into ONE `mappedAtCreation` `GPUBuffer` (`VERTEX | INDEX`)
//! plus a 4× smaller `260×260` `r32float` elevation texture (`270,400 B`).

use fmg_worldgen::bakeoff_tiles::{CompiledSliceTile, SliceLayerId, SLICE_LAYER_COUNT};

use crate::bakeoff_runtime::{slice_draw_plan_ref, PassSource, ThemeId};

use super::device::{align_up, f32_slice_as_bytes, u32_slice_as_bytes};

/// Terrain texture width & height (256 interior + 2-texel skirt on every edge).
pub const TERRAIN_TEX_DIM: u32 = 260;

/// Maximum passes in the static representative-slice draw plan (actual count is 33).
pub const MAX_PLAN_PASSES: usize = 40;

/// Byte sub-ranges for one slice layer inside a tile's single packed `VERTEX | INDEX` buffer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MeshRange {
    pub vb_offset: u32,
    pub vb_size: u32,
    pub ib_offset: u32,
    pub ib_size: u32,
    pub index_count: u32,
}

/// Reusable scratch buffers for zero-allocation tile CPU prep before WebGPU upload.
#[derive(Default)]
pub struct TileUploadScratch {
    pub terrain_r32f: Vec<f32>,
    pub geom_bytes: Vec<u8>,
}

/// Extracts only the `.r` elevation channel (`260×260` f32 = `270,400 B`) from `terrain_rgba32f`.
pub fn extract_terrain_r32f(terrain_rgba32f: &[f32], out: &mut Vec<f32>) {
    let texels = (TERRAIN_TEX_DIM as usize) * (TERRAIN_TEX_DIM as usize);
    out.clear();
    if out.capacity() < texels {
        out.reserve(texels - out.len());
    }
    for chunk in terrain_rgba32f.chunks_exact(4).take(texels) {
        out.push(chunk[0]);
    }
}

/// Packs all non-empty layer vertex & index arrays of `tile` into one 4-byte-aligned byte buffer.
pub fn pack_tile_geometry(
    tile: &CompiledSliceTile,
    out_bytes: &mut Vec<u8>,
) -> ([Option<MeshRange>; SLICE_LAYER_COUNT], u32) {
    out_bytes.clear();
    let mut ranges: [Option<MeshRange>; SLICE_LAYER_COUNT] = [None; SLICE_LAYER_COUNT];
    for layer in SliceLayerId::ALL {
        let mesh = tile.mesh(layer);
        if mesh.is_empty() {
            continue;
        }
        let vb_bytes = f32_slice_as_bytes(&mesh.vertices);
        let ib_bytes = u32_slice_as_bytes(&mesh.indices);
        let vb_offset = align_up(out_bytes.len() as u32, 4);
        out_bytes.resize(vb_offset as usize, 0);
        out_bytes.extend_from_slice(vb_bytes);

        let ib_offset = align_up(out_bytes.len() as u32, 4);
        out_bytes.resize(ib_offset as usize, 0);
        out_bytes.extend_from_slice(ib_bytes);

        ranges[layer.index()] = Some(MeshRange {
            vb_offset,
            vb_size: vb_bytes.len() as u32,
            ib_offset,
            ib_size: ib_bytes.len() as u32,
            index_count: mesh.indices.len() as u32,
        });
    }
    let total = align_up(out_bytes.len() as u32, 4);
    out_bytes.resize(total as usize, 0);
    (ranges, total)
}

/// Assigns compact local dynamic UBO offsets `[0..count)` for every pass that can draw on `tile`.
pub fn compute_tile_pass_slots(
    meshes: &[Option<MeshRange>; SLICE_LAYER_COUNT],
) -> ([u8; MAX_PLAN_PASSES], u32) {
    let plan = slice_draw_plan_ref(ThemeId::CleanAtlas);
    let mut local = [u8::MAX; MAX_PLAN_PASSES];
    let mut count = 0u32;
    for (pi, pass) in plan.iter().enumerate() {
        let present = match pass.source {
            PassSource::Terrain => true,
            PassSource::Mesh(layer) => meshes[layer.index()].is_some(),
        };
        if present && pi < MAX_PLAN_PASSES {
            local[pi] = count as u8;
            count += 1;
        }
    }
    (local, count)
}

#[cfg(web_sys_unstable_apis)]
mod gpu_impl {
    use fmg_worldgen::bakeoff_tiles::{CompiledSliceTile, SliceLayerId, SLICE_LAYER_COUNT};
    use wasm_bindgen::JsError;
    use web_sys::{
        GpuBindGroup, GpuBindGroupDescriptor, GpuBindGroupEntry, GpuBindGroupLayout, GpuBuffer,
        GpuBufferBinding, GpuBufferDescriptor, GpuDevice, GpuExtent3dDict, GpuQueue, GpuSampler,
        GpuTexelCopyBufferLayout, GpuTexelCopyTextureInfo, GpuTexture, GpuTextureDescriptor,
        GpuTextureFormat, GpuTextureView,
    };

    use crate::bakeoff_runtime::ThemeId;
    use crate::bakeoff_webgpu::bundles::CachedTileBundles;
    use crate::bakeoff_webgpu::device::{
        buf_usage, f32_slice_as_bytes, js_err, tex_usage, TILE_UBO_SIZE,
    };

    use super::{
        extract_terrain_r32f, pack_tile_geometry, MeshRange, TileUploadScratch, MAX_PLAN_PASSES,
        TERRAIN_TEX_DIM,
    };

    /// Complete GPU-resident tile stored in `LruTileCache<GpuTile>`.
    pub struct GpuTile {
        pub generation: u64,
        terrain_tex: GpuTexture,
        terrain_view: GpuTextureView,
        pub terrain_bind_group: GpuBindGroup,
        pub geom_buffer: Option<GpuBuffer>,
        pub meshes: [Option<MeshRange>; SLICE_LAYER_COUNT],
        pub ubo_base: u32,
        pub ubo_count: u32,
        pub pass_local: [u8; MAX_PLAN_PASSES],
        pub cached_bundles: Option<CachedTileBundles>,
        pub gpu_bytes: u64,
    }

    fn create_terrain_bind_group(
        device: &GpuDevice,
        terrain_tile_bgl: &GpuBindGroupLayout,
        tile_ubo_ring: &GpuBuffer,
        terrain_view: &GpuTextureView,
        terrain_sampler: &GpuSampler,
    ) -> GpuBindGroup {
        let ubo_binding = GpuBufferBinding::new(tile_ubo_ring);
        ubo_binding.set_offset(0);
        ubo_binding.set_size(TILE_UBO_SIZE);
        let entries = [
            GpuBindGroupEntry::new_with_gpu_buffer_binding(0, &ubo_binding),
            GpuBindGroupEntry::new_with_gpu_texture_view(1, terrain_view),
            GpuBindGroupEntry::new(2, terrain_sampler),
        ];
        let desc = GpuBindGroupDescriptor::new(&entries, terrain_tile_bgl);
        device.create_bind_group(&desc)
    }

    fn upload_terrain_r32f_texture(
        device: &GpuDevice,
        queue: &GpuQueue,
        terrain_r32f: &[f32],
    ) -> Result<(GpuTexture, GpuTextureView, u64), JsError> {
        let dim = TERRAIN_TEX_DIM;
        let size = GpuExtent3dDict::new(dim);
        size.set_height(dim);
        size.set_depth_or_array_layers(1);
        let usage = tex_usage::TEXTURE_BINDING | tex_usage::COPY_DST;
        let desc = GpuTextureDescriptor::new_with_gpu_extent_3d_dict(
            GpuTextureFormat::R32float,
            &size,
            usage,
        );
        desc.set_label("tile-terrain-r32f");
        let tex = device
            .create_texture(&desc)
            .map_err(|e| js_err("tile terrain r32f texture", e))?;
        let view = match tex.create_view() {
            Ok(v) => v,
            Err(e) => {
                tex.destroy();
                return Err(js_err("tile terrain view", e));
            }
        };
        let expected_bytes = (dim as usize) * (dim as usize) * 4;
        let bytes = f32_slice_as_bytes(terrain_r32f);
        if bytes.len() >= expected_bytes {
            let dst = GpuTexelCopyTextureInfo::new(&tex);
            let layout = GpuTexelCopyBufferLayout::new();
            layout.set_bytes_per_row(dim * 4);
            layout.set_rows_per_image(dim);
            if let Err(e) = queue.write_texture_with_u8_slice_and_gpu_extent_3d_dict(
                &dst,
                &bytes[..expected_bytes],
                &layout,
                &size,
            ) {
                tex.destroy();
                return Err(js_err("write tile terrain r32f", e));
            }
        }
        Ok((tex, view, expected_bytes as u64))
    }

    fn upload_packed_geom_buffer(
        device: &GpuDevice,
        geom_bytes: &[u8],
    ) -> Result<Option<GpuBuffer>, JsError> {
        if geom_bytes.is_empty() {
            return Ok(None);
        }
        let desc =
            GpuBufferDescriptor::new(geom_bytes.len() as u32, buf_usage::VERTEX | buf_usage::INDEX);
        desc.set_mapped_at_creation(true);
        desc.set_label("tile-geom-packed");
        let buf = device
            .create_buffer(&desc)
            .map_err(|e| js_err("tile-geom-packed create", e))?;
        let ab = match buf.get_mapped_range() {
            Ok(ab) => ab,
            Err(e) => {
                buf.destroy();
                return Err(js_err("tile-geom-packed getMappedRange", e));
            }
        };
        js_sys::Uint8Array::new(&ab).copy_from(geom_bytes);
        buf.unmap();
        Ok(Some(buf))
    }

    impl GpuTile {
        /// Prepares CPU scratch buffers (`.r` terrain extraction + packed geometry bytes).
        pub fn prepare_cpu(
            tile: &CompiledSliceTile,
            scratch: &mut TileUploadScratch,
        ) -> ([Option<MeshRange>; SLICE_LAYER_COUNT], u32) {
            extract_terrain_r32f(&tile.terrain_rgba32f, &mut scratch.terrain_r32f);
            pack_tile_geometry(tile, &mut scratch.geom_bytes)
        }

        /// Uploads prepared terrain (`r32float`) + 1 packed `mappedAtCreation` geometry buffer.
        #[allow(clippy::too_many_arguments)]
        pub fn upload_prepared(
            device: &GpuDevice,
            queue: &GpuQueue,
            terrain_tile_bgl: &GpuBindGroupLayout,
            tile_ubo_ring: &GpuBuffer,
            terrain_sampler: &GpuSampler,
            scratch: &TileUploadScratch,
            meshes: [Option<MeshRange>; SLICE_LAYER_COUNT],
            ubo_base: u32,
            ubo_count: u32,
            pass_local: [u8; MAX_PLAN_PASSES],
            generation: u64,
        ) -> Result<Self, JsError> {
            let (terrain_tex, terrain_view, terrain_bytes) =
                upload_terrain_r32f_texture(device, queue, &scratch.terrain_r32f)?;
            let geom_buffer = match upload_packed_geom_buffer(device, &scratch.geom_bytes) {
                Ok(b) => b,
                Err(e) => {
                    terrain_tex.destroy();
                    return Err(e);
                }
            };
            let terrain_bind_group = create_terrain_bind_group(
                device,
                terrain_tile_bgl,
                tile_ubo_ring,
                &terrain_view,
                terrain_sampler,
            );
            let gpu_bytes = terrain_bytes + (scratch.geom_bytes.len() as u64);
            Ok(Self {
                generation,
                terrain_tex,
                terrain_view,
                terrain_bind_group,
                geom_buffer,
                meshes,
                ubo_base,
                ubo_count,
                pass_local,
                cached_bundles: None,
                gpu_bytes,
            })
        }

        /// Rebinds `@group(1)` if the dynamic tile UBO ring buffer was reallocated to a larger size.
        pub fn rebuild_terrain_bind_group(
            &mut self,
            device: &GpuDevice,
            terrain_tile_bgl: &GpuBindGroupLayout,
            tile_ubo_ring: &GpuBuffer,
            terrain_sampler: &GpuSampler,
        ) {
            self.terrain_bind_group = create_terrain_bind_group(
                device,
                terrain_tile_bgl,
                tile_ubo_ring,
                &self.terrain_view,
                terrain_sampler,
            );
        }

        #[inline]
        pub fn mesh(&self, id: SliceLayerId) -> Option<MeshRange> {
            self.meshes[id.index()]
        }

        #[inline]
        pub fn ubo_slot_for_pass(&self, pass_index: usize) -> Option<u32> {
            let local = *self.pass_local.get(pass_index)?;
            if local == u8::MAX {
                None
            } else {
                Some(self.ubo_base + local as u32)
            }
        }

        #[inline]
        pub fn bundles_match(&self, theme: ThemeId, zoom_mask: u64, ubo_ring_gen: u64) -> bool {
            self.cached_bundles.as_ref().is_some_and(|b| {
                b.theme == theme && b.zoom_mask == zoom_mask && b.ubo_ring_gen == ubo_ring_gen
            })
        }

        pub fn destroy(&mut self) {
            self.cached_bundles = None;
            self.terrain_tex.destroy();
            if let Some(buf) = self.geom_buffer.take() {
                buf.destroy();
            }
        }
    }
}

#[cfg(web_sys_unstable_apis)]
pub use gpu_impl::GpuTile;
