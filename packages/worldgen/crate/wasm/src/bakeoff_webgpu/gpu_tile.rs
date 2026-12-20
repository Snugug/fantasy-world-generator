//! Per-tile WebGPU geometry buffers (`VERTEX`/`INDEX`) and `260×260` `rgba32float` terrain
//! texture uploaded directly from Rust WASM linear memory with zero JS copies.

#![cfg(web_sys_unstable_apis)]

use fmg_worldgen::bakeoff_tiles::{CompiledSliceTile, RawMesh, SliceLayerId, SLICE_LAYER_COUNT};
use wasm_bindgen::JsError;
use web_sys::{
    GpuBindGroup, GpuBindGroupDescriptor, GpuBindGroupEntry, GpuBindGroupLayout, GpuBuffer,
    GpuBufferBinding, GpuBufferDescriptor, GpuDevice, GpuExtent3dDict, GpuQueue, GpuSampler,
    GpuTexelCopyBufferLayout, GpuTexelCopyTextureInfo, GpuTexture, GpuTextureDescriptor,
    GpuTextureFormat, GpuTextureView,
};

use super::device::{
    buf_usage, f32_slice_as_bytes, js_err, pop_error_scopes, push_error_scopes, tex_usage,
    u32_slice_as_bytes, TILE_UBO_SIZE,
};

/// Terrain texture width & height (256 interior + 2-texel skirt on every edge).
pub const TERRAIN_TEX_DIM: u32 = 260;

/// Uploaded GPU vertex + index buffers for a single slice layer of one tile.
pub struct GpuMesh {
    pub vertex_buffer: GpuBuffer,
    pub index_buffer: GpuBuffer,
    pub index_count: u32,
    pub gpu_bytes: u64,
}

impl GpuMesh {
    pub fn destroy(&mut self) {
        self.vertex_buffer.destroy();
        self.index_buffer.destroy();
    }
}

/// Complete GPU-resident tile stored in `LruTileCache<GpuTile>`.
pub struct GpuTile {
    pub generation: u64,
    terrain_tex: GpuTexture,
    terrain_view: GpuTextureView,
    pub terrain_bind_group: GpuBindGroup,
    pub meshes: [Option<GpuMesh>; SLICE_LAYER_COUNT],
    pub gpu_bytes: u64,
}

fn upload_buffer_from_bytes(
    device: &GpuDevice,
    queue: &GpuQueue,
    bytes: &[u8],
    usage: u32,
    label: &str,
) -> Result<GpuBuffer, JsError> {
    let size = (bytes.len() as u32).max(4);
    let desc = GpuBufferDescriptor::new(size, usage | buf_usage::COPY_DST);
    desc.set_label(label);
    let buf = device.create_buffer(&desc).map_err(|e| js_err(label, e))?;
    if !bytes.is_empty() {
        queue
            .write_buffer_with_u32_and_u8_slice(&buf, 0, bytes)
            .map_err(|e| js_err(label, e))?;
    }
    Ok(buf)
}

fn upload_mesh(
    device: &GpuDevice,
    queue: &GpuQueue,
    mesh: &RawMesh,
    label: &str,
) -> Result<Option<GpuMesh>, JsError> {
    if mesh.is_empty() {
        return Ok(None);
    }
    let vb_bytes = f32_slice_as_bytes(&mesh.vertices);
    let ib_bytes = u32_slice_as_bytes(&mesh.indices);
    let vertex_buffer = upload_buffer_from_bytes(device, queue, vb_bytes, buf_usage::VERTEX, label)?;
    let index_buffer = upload_buffer_from_bytes(device, queue, ib_bytes, buf_usage::INDEX, label)?;
    let gpu_bytes = (vb_bytes.len() + ib_bytes.len()) as u64;
    Ok(Some(GpuMesh {
        vertex_buffer,
        index_buffer,
        index_count: mesh.indices.len() as u32,
        gpu_bytes,
    }))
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

fn upload_terrain_texture(
    device: &GpuDevice,
    queue: &GpuQueue,
    terrain_rgba32f: &[f32],
) -> Result<(GpuTexture, GpuTextureView, u64), JsError> {
    let dim = TERRAIN_TEX_DIM;
    let size = GpuExtent3dDict::new(dim);
    size.set_height(dim);
    size.set_depth_or_array_layers(1);
    let usage = tex_usage::TEXTURE_BINDING | tex_usage::COPY_DST;
    let desc = GpuTextureDescriptor::new_with_gpu_extent_3d_dict(
        GpuTextureFormat::Rgba32float, &size, usage,
    );
    desc.set_label("tile-terrain-rgba32f");
    let tex = device.create_texture(&desc).map_err(|e| js_err("tile terrain texture", e))?;
    let view = tex.create_view().map_err(|e| js_err("tile terrain view", e))?;
    let bytes = f32_slice_as_bytes(terrain_rgba32f);
    let expected = (dim as usize) * (dim as usize) * 16;
    if bytes.len() >= expected {
        let dst = GpuTexelCopyTextureInfo::new(&tex);
        let layout = GpuTexelCopyBufferLayout::new();
        layout.set_bytes_per_row(dim * 16);
        layout.set_rows_per_image(dim);
        queue
            .write_texture_with_u8_slice_and_gpu_extent_3d_dict(&dst, &bytes[..expected], &layout, &size)
            .map_err(|e| js_err("write tile terrain texture", e))?;
    }
    Ok((tex, view, expected as u64))
}

impl GpuTile {
    /// Uploads all non-empty layer meshes and the `260×260` RGBA32F terrain field directly from WASM.
    pub fn upload(
        device: &GpuDevice,
        queue: &GpuQueue,
        terrain_tile_bgl: &GpuBindGroupLayout,
        tile_ubo_ring: &GpuBuffer,
        terrain_sampler: &GpuSampler,
        tile: &CompiledSliceTile,
        generation: u64,
    ) -> Result<Self, JsError> {
        push_error_scopes(device);
        let res = Self::upload_inner(
            device, queue, terrain_tile_bgl, tile_ubo_ring, terrain_sampler, tile, generation,
        );
        pop_error_scopes(device);
        res
    }

    fn upload_inner(
        device: &GpuDevice,
        queue: &GpuQueue,
        terrain_tile_bgl: &GpuBindGroupLayout,
        tile_ubo_ring: &GpuBuffer,
        terrain_sampler: &GpuSampler,
        tile: &CompiledSliceTile,
        generation: u64,
    ) -> Result<Self, JsError> {
        let (terrain_tex, terrain_view, terrain_bytes) =
            upload_terrain_texture(device, queue, &tile.terrain_rgba32f)?;
        let terrain_bind_group = create_terrain_bind_group(
            device, terrain_tile_bgl, tile_ubo_ring, &terrain_view, terrain_sampler,
        );
        let mut meshes: [Option<GpuMesh>; SLICE_LAYER_COUNT] = std::array::from_fn(|_| None);
        let mut gpu_bytes = terrain_bytes;
        for layer in SliceLayerId::ALL {
            if let Some(m) = upload_mesh(device, queue, tile.mesh(layer), layer.as_str())? {
                gpu_bytes += m.gpu_bytes;
                meshes[layer.index()] = Some(m);
            }
        }
        Ok(Self { generation, terrain_tex, terrain_view, terrain_bind_group, meshes, gpu_bytes })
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
            device, terrain_tile_bgl, tile_ubo_ring, &self.terrain_view, terrain_sampler,
        );
    }

    #[inline]
    pub fn mesh(&self, id: SliceLayerId) -> Option<&GpuMesh> {
        self.meshes[id.index()].as_ref()
    }

    pub fn destroy(&mut self) {
        self.terrain_tex.destroy();
        for slot in &mut self.meshes {
            if let Some(mut m) = slot.take() {
                m.destroy();
            }
        }
    }
}
