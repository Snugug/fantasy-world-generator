//! `GPURenderBundle` recording and invalidation cache for Candidate B (`bakeoff_webgpu`).
//!
//! Records one `GpuRenderBundle` per visible tile slot (covering all visible non-symbol passes in
//! exact `slice_draw_plan` order) plus shared ocean/land symbol bundles for exact tiles and per-slot
//! fallback symbol bundles. Pan/zoom frames with an unchanged visible tile set & zoom-visibility
//! mask replay cached bundles directly via `execute_bundles(...)` while updating only uniforms.

use crate::bakeoff_runtime::{LayerPassSpec, RenderSlot, ThemeId, TileKey};

/// Bitmask of `LayerPassSpec::visible_at_zoom(zoom)` across the 33-pass draw plan.
pub fn zoom_visibility_mask(plan: &[LayerPassSpec], zoom: f64) -> u64 {
    let mut mask = 0u64;
    for (i, pass) in plan.iter().enumerate() {
        if i < 64 && pass.visible_at_zoom(zoom) {
            mask |= 1u64 << i;
        }
    }
    mask
}

/// Cache key governing whether recorded `GpuRenderBundle`s can be replayed as-is on the next frame.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct BundleCacheKey {
    pub theme: ThemeId,
    pub zoom_mask: u64,
    /// Ordered `(data_tile_key, tile_generation, is_exact)` tuples matching the frame's `RenderSlot`s.
    pub slots: Vec<(TileKey, u64, bool)>,
}

impl BundleCacheKey {
    pub fn build(
        theme: ThemeId,
        zoom_mask: u64,
        slots: &[RenderSlot],
        tile_gen: impl Fn(TileKey) -> u64,
    ) -> Self {
        let entries = slots
            .iter()
            .map(|s| (s.data, tile_gen(s.data), s.is_exact()))
            .collect();
        Self { theme, zoom_mask, slots: entries }
    }
}

/// Maps one recorded dynamic UBO slot to the frame's `(RenderSlot, LayerPassSpec)` pair.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct UboWriteEntry {
    pub ubo_slot: u32,
    pub slot_index: u32,
    pub pass_index: u16,
}

#[cfg(web_sys_unstable_apis)]
mod gpu_impl {
    use js_sys::{JsString, Number};
    use wasm_bindgen::JsError;
    use web_sys::{
        GpuBindGroup, GpuDevice, GpuIndexFormat, GpuRenderBundle, GpuRenderBundleEncoder,
        GpuRenderBundleEncoderDescriptor, GpuTextureFormat,
    };

    use crate::bakeoff_runtime::{
        LayerPassSpec, LruTileCache, PassSource, RenderSlot, ShaderFamily, TileKey,
    };

    use super::{BundleCacheKey, UboWriteEntry};
    use crate::bakeoff_webgpu::device::{js_err, js_some, pop_error_scopes, push_error_scopes};
    use crate::bakeoff_webgpu::gpu_tile::GpuTile;
    use crate::bakeoff_webgpu::pipelines::{PipelineCache, ScenePipelineKey};
    use crate::bakeoff_webgpu::targets::MSAA_SAMPLE_COUNT;

    /// Pre-recorded `GpuRenderBundle` set ready for zero-overhead replay across pan/zoom frames.
    pub struct CachedFrameBundles {
        pub key: BundleCacheKey,
        pub slot_bundles: Vec<Option<GpuRenderBundle>>,
        pub exact_symbol_ocean: Option<GpuRenderBundle>,
        pub exact_symbol_land: Option<GpuRenderBundle>,
        pub fallback_symbol_bundles: Vec<(usize, Option<GpuRenderBundle>, Option<GpuRenderBundle>)>,
        pub ubo_writes: Vec<UboWriteEntry>,
        pub scene_draw_calls: u32,
    }

    /// Owns the currently cached `CachedFrameBundles` and invalidates when resources change.
    #[derive(Default)]
    pub struct BundleCache {
        cached: Option<CachedFrameBundles>,
    }

    impl BundleCache {
        #[inline]
        pub fn invalidate(&mut self) {
            self.cached = None;
        }

        #[inline]
        pub fn matches(&self, key: &BundleCacheKey) -> bool {
            self.cached.as_ref().is_some_and(|c| c.key == *key)
        }

        #[inline]
        pub fn current(&self) -> Option<&CachedFrameBundles> {
            self.cached.as_ref()
        }

        pub fn set(&mut self, bundles: CachedFrameBundles) {
            self.cached = Some(bundles);
        }
    }

    struct BundleRecordCtx<'a> {
        device: &'a GpuDevice,
        pipelines: &'a mut PipelineCache,
        tiles: &'a LruTileCache<GpuTile>,
        frame_bg: &'a GpuBindGroup,
        mesh_tile_bg: &'a GpuBindGroup,
        glyph_atlas_bg: &'a GpuBindGroup,
        plan: &'a [LayerPassSpec],
        zoom_mask: u64,
        ubo_stride: u32,
        ubo_writes: &'a mut Vec<UboWriteEntry>,
        scene_draw_calls: &'a mut u32,
    }

    fn new_bundle_encoder(device: &GpuDevice, label: &str) -> Result<GpuRenderBundleEncoder, JsError> {
        let fmts = [js_some(JsString::from("rgba8unorm")), js_some(JsString::from("rgba8unorm"))];
        let desc = GpuRenderBundleEncoderDescriptor::new(&fmts);
        desc.set_depth_stencil_format(GpuTextureFormat::Depth24plusStencil8);
        desc.set_sample_count(MSAA_SAMPLE_COUNT);
        desc.set_label(label);
        device
            .create_render_bundle_encoder(&desc)
            .map_err(|e| js_err(label, e))
    }

    fn record_single_draw(
        enc: &GpuRenderBundleEncoder,
        ctx: &mut BundleRecordCtx<'_>,
        tile: &GpuTile,
        slot_index: usize,
        pass_index: usize,
        pass: &LayerPassSpec,
    ) -> Result<bool, JsError> {
        let key = ScenePipelineKey {
            shader: pass.shader,
            stencil: pass.stencil,
            symbol_ocean: pass.symbol_ocean_pass,
        };
        let ubo_slot = ctx.ubo_writes.len() as u32;
        let dyn_off = [Number::from(ubo_slot * ctx.ubo_stride)];

        match pass.source {
            PassSource::Terrain => {
                let pipe = ctx.pipelines.get_or_create_scene(ctx.device, key)?;
                enc.set_pipeline(pipe);
                enc.set_bind_group_with_u32_sequence(1, Some(&tile.terrain_bind_group), &dyn_off);
                enc.draw(6);
            }
            PassSource::Mesh(layer_id) => {
                let Some(mesh) = tile.mesh(layer_id) else {
                    return Ok(false);
                };
                let pipe = ctx.pipelines.get_or_create_scene(ctx.device, key)?;
                enc.set_pipeline(pipe);
                enc.set_bind_group_with_u32_sequence(1, Some(ctx.mesh_tile_bg), &dyn_off);
                if pass.shader == ShaderFamily::Symbol {
                    enc.set_bind_group(2, Some(ctx.glyph_atlas_bg));
                }
                enc.set_vertex_buffer(0, Some(&mesh.vertex_buffer));
                enc.set_index_buffer(&mesh.index_buffer, GpuIndexFormat::Uint32);
                enc.draw_indexed(mesh.index_count);
            }
        }
        ctx.ubo_writes.push(UboWriteEntry {
            ubo_slot,
            slot_index: slot_index as u32,
            pass_index: pass_index as u16,
        });
        *ctx.scene_draw_calls += 1;
        Ok(true)
    }

    fn record_slot_non_symbol_bundle(
        ctx: &mut BundleRecordCtx<'_>,
        slot_index: usize,
        data_key: TileKey,
    ) -> Result<Option<GpuRenderBundle>, JsError> {
        let Some(tile) = ctx.tiles.peek(data_key) else {
            return Ok(None);
        };
        let enc = new_bundle_encoder(ctx.device, "slot-scene-bundle")?;
        enc.set_bind_group(0, Some(ctx.frame_bg));
        let mut drew = false;
        for (pi, pass) in ctx.plan.iter().enumerate() {
            if (ctx.zoom_mask & (1u64 << pi)) == 0 || pass.symbol_ocean_pass.is_some() {
                continue;
            }
            if record_single_draw(&enc, ctx, tile, slot_index, pi, pass)? {
                drew = true;
            }
        }
        Ok(if drew { Some(enc.finish()) } else { None })
    }

    fn record_symbol_bundle_for_slots(
        ctx: &mut BundleRecordCtx<'_>,
        target_slots: &[(usize, TileKey)],
        ocean_pass: bool,
        label: &str,
    ) -> Result<Option<GpuRenderBundle>, JsError> {
        if target_slots.is_empty() {
            return Ok(None);
        }
        let enc = new_bundle_encoder(ctx.device, label)?;
        enc.set_bind_group(0, Some(ctx.frame_bg));
        let mut drew = false;
        for (pi, pass) in ctx.plan.iter().enumerate() {
            if (ctx.zoom_mask & (1u64 << pi)) == 0 || pass.symbol_ocean_pass != Some(ocean_pass) {
                continue;
            }
            for &(slot_idx, data_key) in target_slots {
                let Some(tile) = ctx.tiles.peek(data_key) else {
                    continue;
                };
                if record_single_draw(&enc, ctx, tile, slot_idx, pi, pass)? {
                    drew = true;
                }
            }
        }
        Ok(if drew { Some(enc.finish()) } else { None })
    }

    /// Records all `GpuRenderBundle`s for the current frame's visible slots & active style.
    #[allow(clippy::too_many_arguments)]
    pub fn record_frame_bundles(
        device: &GpuDevice,
        pipelines: &mut PipelineCache,
        tiles: &LruTileCache<GpuTile>,
        frame_bg: &GpuBindGroup,
        mesh_tile_bg: &GpuBindGroup,
        glyph_atlas_bg: &GpuBindGroup,
        plan: &[LayerPassSpec],
        slots: &[RenderSlot],
        key: BundleCacheKey,
        ubo_stride: u32,
    ) -> Result<CachedFrameBundles, JsError> {
        push_error_scopes(device);
        let res = record_frame_bundles_inner(
            device, pipelines, tiles, frame_bg, mesh_tile_bg, glyph_atlas_bg,
            plan, slots, key, ubo_stride,
        );
        pop_error_scopes(device);
        res
    }

    #[allow(clippy::too_many_arguments)]
    fn record_frame_bundles_inner(
        device: &GpuDevice,
        pipelines: &mut PipelineCache,
        tiles: &LruTileCache<GpuTile>,
        frame_bg: &GpuBindGroup,
        mesh_tile_bg: &GpuBindGroup,
        glyph_atlas_bg: &GpuBindGroup,
        plan: &[LayerPassSpec],
        slots: &[RenderSlot],
        key: BundleCacheKey,
        ubo_stride: u32,
    ) -> Result<CachedFrameBundles, JsError> {
        let mut ubo_writes = Vec::with_capacity(slots.len() * 16);
        let mut scene_draw_calls = 0u32;
        let mut ctx = BundleRecordCtx {
            device, pipelines, tiles, frame_bg, mesh_tile_bg, glyph_atlas_bg,
            plan, zoom_mask: key.zoom_mask, ubo_stride,
            ubo_writes: &mut ubo_writes, scene_draw_calls: &mut scene_draw_calls,
        };

        let mut slot_bundles = Vec::with_capacity(slots.len());
        let mut exact_sym_slots: Vec<(usize, TileKey)> = Vec::new();
        let mut fallback_slots: Vec<(usize, TileKey)> = Vec::new();

        for (idx, slot) in slots.iter().enumerate() {
            slot_bundles.push(record_slot_non_symbol_bundle(&mut ctx, idx, slot.data)?);
            if slot.is_exact() {
                if !exact_sym_slots.iter().any(|(_, k)| *k == slot.data) {
                    exact_sym_slots.push((idx, slot.data));
                }
            } else {
                fallback_slots.push((idx, slot.data));
            }
        }

        let exact_symbol_ocean =
            record_symbol_bundle_for_slots(&mut ctx, &exact_sym_slots, true, "exact-sym-ocean")?;
        let exact_symbol_land =
            record_symbol_bundle_for_slots(&mut ctx, &exact_sym_slots, false, "exact-sym-land")?;
        let mut fallback_symbol_bundles = Vec::with_capacity(fallback_slots.len());
        for (slot_idx, data_key) in fallback_slots {
            let pair = [(slot_idx, data_key)];
            let ocean = record_symbol_bundle_for_slots(&mut ctx, &pair, true, "fb-sym-ocean")?;
            let land = record_symbol_bundle_for_slots(&mut ctx, &pair, false, "fb-sym-land")?;
            if ocean.is_some() || land.is_some() {
                fallback_symbol_bundles.push((slot_idx, ocean, land));
            }
        }

        Ok(CachedFrameBundles {
            key,
            slot_bundles,
            exact_symbol_ocean,
            exact_symbol_land,
            fallback_symbol_bundles,
            ubo_writes,
            scene_draw_calls,
        })
    }
}

#[cfg(web_sys_unstable_apis)]
pub use gpu_impl::{record_frame_bundles, BundleCache, CachedFrameBundles};
