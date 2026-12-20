//! GPU-First compute terrain tile generator & LRU cache (`r32float` `260×260` textures, 4×
//! smaller than `rgba32float`, batched into ONE compute pass & ONE submit per batch, with
//! per-tile cached `GPURenderBundle`s that are NEVER globally wiped when a new tile arrives).

#![cfg(web_sys_unstable_apis)]

use fmg_worldgen::bakeoff_world_gpu::WorldTerrainGpuTables;
use js_sys::{JsString, Number};
use wasm_bindgen::JsError;
use web_sys::{
    GpuBindGroup, GpuBindGroupDescriptor, GpuBindGroupEntry, GpuBindGroupLayout, GpuBuffer,
    GpuBufferBinding, GpuBufferDescriptor, GpuComputePassDescriptor, GpuDevice, GpuExtent3dDict,
    GpuQueue, GpuRenderBundle, GpuRenderBundleEncoderDescriptor, GpuSampler, GpuTexture,
    GpuTextureDescriptor, GpuTextureFormat, GpuTextureView,
};

use crate::bakeoff_runtime::{
    LruTileCache, ThemeId, TileDrawUniforms, TileKey, DEFAULT_TILE_CACHE_CAPACITY,
};

use super::device::{
    buf_usage, create_mapped_buffer, dynamic_ubo_stride_for, f32_slice_as_bytes, js_err, js_some,
    now_ms, tex_usage, u32_slice_as_bytes, TILE_UBO_SIZE,
};
use super::layouts::{GpuFirstLayouts, TERRAIN_COMPUTE_UBO_SIZE};
use super::pipelines::GpuFirstPipelines;
use super::targets::MSAA_SAMPLE_COUNT;
use super::terrain_pack_gpu::{pack_terrain_compute_tables, TerrainUniformTemplate};

/// `260×260` `r32float` elevation tile (256 interior + 2-texel Sobel skirt, 270,400 B VRAM).
pub const TERRAIN_TILE_DIM: u32 = 260;
const TERRAIN_TILE_VRAM_BYTES: u64 = (TERRAIN_TILE_DIM as u64) * (TERRAIN_TILE_DIM as u64) * 4 + 192;
const WORKGROUPS_XY: u32 = 33; // ceil(260 / 8)
const INITIAL_COMPUTE_SLOTS: u32 = 64;

/// Cached GPU compute terrain tile with its own static 192 B UBO & per-theme `GPURenderBundle`.
pub struct TerrainTileEntry {
    texture: GpuTexture,
    pub render_bg: GpuBindGroup,
    ubo: GpuBuffer,
    bundles: [Option<GpuRenderBundle>; 2],
}

impl TerrainTileEntry {
    fn new(
        device: &GpuDevice,
        terrain_tile_bgl: &GpuBindGroupLayout,
        terrain_sampler: &GpuSampler,
    ) -> Result<(Self, GpuTextureView), JsError> {
        let size = GpuExtent3dDict::new(TERRAIN_TILE_DIM);
        size.set_height(TERRAIN_TILE_DIM);
        size.set_depth_or_array_layers(1);
        let usage = tex_usage::STORAGE_BINDING | tex_usage::TEXTURE_BINDING;
        let desc = GpuTextureDescriptor::new_with_gpu_extent_3d_dict(
            GpuTextureFormat::R32float,
            &size,
            usage,
        );
        desc.set_label("gf-terrain-r32f");
        let texture = device.create_texture(&desc).map_err(|e| js_err("terrain r32f", e))?;
        let view = texture.create_view().map_err(|e| js_err("terrain r32f view", e))?;

        let ubo_desc = GpuBufferDescriptor::new(
            TILE_UBO_SIZE,
            buf_usage::UNIFORM | buf_usage::COPY_DST,
        );
        ubo_desc.set_label("gf-terrain-tile-ubo");
        let ubo = device.create_buffer(&ubo_desc).map_err(|e| js_err("terrain tile ubo", e))?;

        let ubo_bind = GpuBufferBinding::new(&ubo);
        ubo_bind.set_offset(0);
        ubo_bind.set_size(TILE_UBO_SIZE);
        let entries = [
            GpuBindGroupEntry::new_with_gpu_buffer_binding(0, &ubo_bind),
            GpuBindGroupEntry::new_with_gpu_texture_view(1, &view),
            GpuBindGroupEntry::new(2, terrain_sampler),
        ];
        let bg_desc = GpuBindGroupDescriptor::new(&entries, terrain_tile_bgl);
        let render_bg = device.create_bind_group(&bg_desc);

        Ok((Self { texture, render_bg, ubo, bundles: [None, None] }, view))
    }

    pub fn update_ubo(&self, queue: &GpuQueue, ubo: &TileDrawUniforms) -> Result<(), JsError> {
        queue
            .write_buffer_with_u32_and_u8_slice(&self.ubo, 0, ubo.as_bytes())
            .map_err(|e| js_err("update terrain tile ubo", e))
    }

    /// Returns (and lazily records once) this tile's cached `GPURenderBundle` for `theme`.
    pub fn ensure_bundle(
        &mut self,
        device: &GpuDevice,
        pipelines: &GpuFirstPipelines,
        frame_bg: &GpuBindGroup,
        theme: ThemeId,
    ) -> Result<GpuRenderBundle, JsError> {
        let idx = theme.as_u32() as usize;
        if let Some(ref b) = self.bundles[idx] {
            return Ok(b.clone());
        }
        let fmts = [js_some(JsString::from("rgba8unorm")), js_some(JsString::from("rgba8unorm"))];
        let desc = GpuRenderBundleEncoderDescriptor::new(&fmts);
        desc.set_depth_stencil_format(GpuTextureFormat::Depth24plusStencil8);
        desc.set_sample_count(MSAA_SAMPLE_COUNT);
        let enc = device
            .create_render_bundle_encoder(&desc)
            .map_err(|e| js_err("terrain tile bundle", e))?;
        let pipe = match theme {
            ThemeId::CleanAtlas => &pipelines.terrain_hillshade,
            ThemeId::FantasyParchment => &pipelines.terrain_parchment,
        };
        enc.set_pipeline(pipe);
        enc.set_bind_group(0, Some(frame_bg));
        enc.set_bind_group(1, Some(&self.render_bg));
        enc.draw(6);
        let bundle = enc.finish();
        self.bundles[idx] = Some(bundle.clone());
        Ok(bundle)
    }

    fn destroy(&mut self) {
        self.texture.destroy();
        self.ubo.destroy();
        self.bundles = [None, None];
    }
}

/// Upload-once world terrain tables + batched compute dispatcher + `LruTileCache` (cap 384).
pub struct TerrainGpuSystem {
    world_bufs: [GpuBuffer; 7],
    world_bg: GpuBindGroup,
    world_bytes: u64,
    template: TerrainUniformTemplate,
    compute_ubo: GpuBuffer,
    compute_ubo_stride: u32,
    compute_ubo_cap: u32,
    compute_staging: Vec<u8>,
    cache: LruTileCache<TerrainTileEntry>,
    cached_bytes: u64,
}

impl TerrainGpuSystem {
    pub fn upload(
        device: &GpuDevice,
        layouts: &GpuFirstLayouts,
        tables: &WorldTerrainGpuTables,
    ) -> Result<Self, JsError> {
        let packed = pack_terrain_compute_tables(tables);
        let s = buf_usage::STORAGE;
        let (b0, n0) = create_mapped_buffer(device, f32_slice_as_bytes(&tables.cell_pos), 8, s, "t-cell-pos")?;
        let (b1, n1) = create_mapped_buffer(device, f32_slice_as_bytes(&packed.cell_attrs), 16, s, "t-cell-attrs")?;
        let (b2, n2) = create_mapped_buffer(device, u32_slice_as_bytes(&tables.tri_indices), 4, s, "t-tri-idx")?;
        let (b3, n3) = create_mapped_buffer(device, u32_slice_as_bytes(&tables.ground_cand_offsets), 4, s, "t-cand-off")?;
        let (b4, n4) = create_mapped_buffer(device, u32_slice_as_bytes(&tables.ground_cand_ids), 4, s, "t-cand-ids")?;
        let (b5, n5) = create_mapped_buffer(device, u32_slice_as_bytes(&packed.spatial_grid), 4, s, "t-grid")?;
        let (b6, n6) = create_mapped_buffer(device, f32_slice_as_bytes(&packed.relief_records), 16, s, "t-relief")?;
        let world_bufs = [b0, b1, b2, b3, b4, b5, b6];
        let world_bytes = n0 + n1 + n2 + n3 + n4 + n5 + n6;

        let bindings: Vec<GpuBufferBinding> = world_bufs.iter().map(GpuBufferBinding::new).collect();
        let entries: Vec<GpuBindGroupEntry> = bindings
            .iter()
            .enumerate()
            .map(|(i, b)| GpuBindGroupEntry::new_with_gpu_buffer_binding(i as u32, b))
            .collect();
        let bg_desc = GpuBindGroupDescriptor::new(&entries, &layouts.compute_terrain_world_bgl);
        bg_desc.set_label("gf-terrain-world-bg");
        let world_bg = device.create_bind_group(&bg_desc);

        let min_align = device.limits().min_uniform_buffer_offset_alignment();
        let compute_ubo_stride = dynamic_ubo_stride_for(TERRAIN_COMPUTE_UBO_SIZE, min_align);
        let ubo_bytes = INITIAL_COMPUTE_SLOTS * compute_ubo_stride;
        let ubo_desc = GpuBufferDescriptor::new(
            ubo_bytes,
            buf_usage::UNIFORM | buf_usage::COPY_DST,
        );
        ubo_desc.set_label("gf-terrain-compute-ubo");
        let compute_ubo = device.create_buffer(&ubo_desc).map_err(|e| js_err("terrain compute ubo", e))?;

        Ok(Self {
            world_bufs,
            world_bg,
            world_bytes,
            template: packed.template,
            compute_ubo,
            compute_ubo_stride,
            compute_ubo_cap: INITIAL_COMPUTE_SLOTS,
            compute_staging: vec![0u8; ubo_bytes as usize],
            cache: LruTileCache::new(DEFAULT_TILE_CACHE_CAPACITY),
            cached_bytes: 0,
        })
    }

    #[inline]
    pub fn has_tile(&self, key: TileKey) -> bool {
        self.cache.contains(key)
    }

    #[inline]
    pub fn cached_count(&self) -> usize {
        self.cache.len()
    }

    #[inline]
    pub fn get_mut(&mut self, key: TileKey) -> Option<&mut TerrainTileEntry> {
        self.cache.get_mut(key)
    }

    pub fn tracked_gpu_bytes(&self) -> u64 {
        self.world_bytes
            + self.cached_bytes
            + (self.compute_ubo_cap as u64) * (self.compute_ubo_stride as u64)
    }

    fn ensure_compute_ubo(&mut self, device: &GpuDevice, needed: u32) -> Result<(), JsError> {
        if needed <= self.compute_ubo_cap {
            return Ok(());
        }
        let mut cap = self.compute_ubo_cap.max(64);
        while cap < needed {
            cap = cap.saturating_mul(2);
        }
        let bytes = cap * self.compute_ubo_stride;
        let desc = GpuBufferDescriptor::new(bytes, buf_usage::UNIFORM | buf_usage::COPY_DST);
        desc.set_label("gf-terrain-compute-ubo-grown");
        let next = device.create_buffer(&desc).map_err(|e| js_err("terrain compute ubo grow", e))?;
        self.compute_ubo.destroy();
        self.compute_ubo = next;
        self.compute_ubo_cap = cap;
        self.compute_staging.resize(bytes as usize, 0);
        Ok(())
    }

    /// Dispatches ALL `missing` terrain tiles in ONE batched `GPUCommandEncoder` + ONE
    /// `GPUComputePassEncoder` + ONE `queue.submit`, returning `(dispatched_keys, cpu_prep_ms)`.
    pub fn dispatch_missing_batch(
        &mut self,
        device: &GpuDevice,
        queue: &GpuQueue,
        pipelines: &GpuFirstPipelines,
        missing: &[TileKey],
    ) -> Result<(Vec<TileKey>, f64), JsError> {
        let to_build: Vec<TileKey> = missing
            .iter()
            .copied()
            .filter(|k| !self.cache.contains(*k))
            .collect();
        if to_build.is_empty() {
            return Ok((Vec::new(), 0.0));
        }
        let t0 = now_ms();
        self.ensure_compute_ubo(device, to_build.len() as u32)?;

        let compute_bgs = self.prepare_tile_batch(device, &pipelines.layouts, &to_build)?;
        let total_ubo_bytes = to_build.len() * (self.compute_ubo_stride as usize);
        queue
            .write_buffer_with_u32_and_u8_slice(
                &self.compute_ubo,
                0,
                &self.compute_staging[..total_ubo_bytes],
            )
            .map_err(|e| js_err("write terrain compute ubos", e))?;

        let encoder = device.create_command_encoder();
        let pass_desc = GpuComputePassDescriptor::new();
        let pass = encoder.begin_compute_pass_with_descriptor(&pass_desc);
        pass.set_pipeline(&pipelines.cs_terrain);
        pass.set_bind_group(1, Some(&self.world_bg));
        for (i, bg) in compute_bgs.iter().enumerate() {
            let dyn_off = [Number::from((i as u32) * self.compute_ubo_stride)];
            pass.set_bind_group_with_u32_sequence(0, Some(bg), &dyn_off);
            pass.dispatch_workgroups_with_workgroup_count_y_and_workgroup_count_z(
                WORKGROUPS_XY,
                WORKGROUPS_XY,
                1,
            );
        }
        pass.end();
        queue.submit(&[encoder.finish()]);
        Ok((to_build, (now_ms() - t0).max(0.0)))
    }

    fn prepare_tile_batch(
        &mut self,
        device: &GpuDevice,
        layouts: &GpuFirstLayouts,
        to_build: &[TileKey],
    ) -> Result<Vec<GpuBindGroup>, JsError> {
        let stride = self.compute_ubo_stride as usize;
        let mut compute_bgs = Vec::with_capacity(to_build.len());
        for (i, &key) in to_build.iter().enumerate() {
            let u = self.template.for_tile(key);
            let off = i * stride;
            self.compute_staging[off..off + TERRAIN_COMPUTE_UBO_SIZE as usize]
                .copy_from_slice(u.as_bytes());
            let (entry, view) = TerrainTileEntry::new(
                device,
                &layouts.terrain_tile_bgl,
                &layouts.terrain_sampler,
            )?;
            let ubo_bind = GpuBufferBinding::new(&self.compute_ubo);
            ubo_bind.set_offset(0);
            ubo_bind.set_size(TERRAIN_COMPUTE_UBO_SIZE);
            let entries = [
                GpuBindGroupEntry::new_with_gpu_buffer_binding(0, &ubo_bind),
                GpuBindGroupEntry::new_with_gpu_texture_view(1, &view),
            ];
            let bg_desc = GpuBindGroupDescriptor::new(&entries, &layouts.compute_terrain_tile_bgl);
            compute_bgs.push(device.create_bind_group(&bg_desc));

            self.cached_bytes += TERRAIN_TILE_VRAM_BYTES;
            for (_, mut old) in self.cache.insert_default_pinned(key, entry) {
                self.cached_bytes = self.cached_bytes.saturating_sub(TERRAIN_TILE_VRAM_BYTES);
                old.destroy();
            }
        }
        Ok(compute_bgs)
    }

    pub fn destroy(&mut self) {
        for (_, mut e) in self.cache.clear() {
            e.destroy();
        }
        self.cached_bytes = 0;
        self.compute_ubo.destroy();
        for b in &self.world_bufs {
            b.destroy();
        }
    }
}
