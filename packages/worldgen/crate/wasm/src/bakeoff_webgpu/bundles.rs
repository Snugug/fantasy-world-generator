//! Per-tile immutable `GPURenderBundle` recording for Candidate B (`bakeoff_webgpu`).
//!
//! Each `GpuTile` owns its own cached `CachedTileBundles` keyed by `(theme, zoom_mask,
//! ubo_ring_gen)`, so arriving tiles NEVER invalidate or re-record already-cached visible tiles.
//! Redundant `set_pipeline` / `set_vertex_buffer` / `set_index_buffer` calls are skipped across
//! consecutive passes sharing the same packed tile buffer and pipeline, `@group(2)` is bound once
//! per symbol bundle, and color-format `JsString`s are cached once.

use crate::bakeoff_runtime::LayerPassSpec;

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

#[cfg(web_sys_unstable_apis)]
mod gpu_impl {
    use js_sys::{JsNullable, JsString, Number};
    use wasm_bindgen::JsError;
    use web_sys::{
        GpuBindGroup, GpuDevice, GpuIndexFormat, GpuRenderBundle, GpuRenderBundleEncoder,
        GpuRenderBundleEncoderDescriptor, GpuTextureFormat,
    };

    use crate::bakeoff_runtime::{LayerPassSpec, PassSource, ShaderFamily, StencilMode, ThemeId};
    use crate::bakeoff_webgpu::device::{js_err, js_some};
    use crate::bakeoff_webgpu::gpu_tile::GpuTile;
    use crate::bakeoff_webgpu::pipelines::{PipelineCache, ScenePipelineKey};
    use crate::bakeoff_webgpu::targets::MSAA_SAMPLE_COUNT;

    /// Cached per-tile `GPURenderBundle`s + active `(ubo_slot, pass_index)` list.
    pub struct CachedTileBundles {
        pub theme: ThemeId,
        pub zoom_mask: u64,
        pub ubo_ring_gen: u64,
        pub non_symbol: Option<GpuRenderBundle>,
        pub symbol_ocean: Option<GpuRenderBundle>,
        pub symbol_land: Option<GpuRenderBundle>,
        pub active_ubo_passes: Vec<(u32, u16)>,
        pub non_symbol_draws: u32,
        pub symbol_draws: u32,
    }

    /// Reusable `rgba8unorm` format descriptor array cached once to avoid per-bundle JS string allocs.
    pub struct BundleEncoderTemplates {
        mrt_formats: [JsNullable<JsString>; 2],
    }

    impl BundleEncoderTemplates {
        pub fn new() -> Self {
            let fmt = JsString::from("rgba8unorm");
            Self { mrt_formats: [js_some(fmt.clone()), js_some(fmt)] }
        }

        fn create_encoder(
            &self,
            device: &GpuDevice,
            label: &str,
        ) -> Result<GpuRenderBundleEncoder, JsError> {
            let desc = GpuRenderBundleEncoderDescriptor::new(&self.mrt_formats);
            desc.set_depth_stencil_format(GpuTextureFormat::Depth24plusStencil8);
            desc.set_sample_count(MSAA_SAMPLE_COUNT);
            desc.set_label(label);
            device
                .create_render_bundle_encoder(&desc)
                .map_err(|e| js_err(label, e))
        }
    }

    #[derive(Default)]
    struct BundleDrawState {
        last_pipe: Option<ScenePipelineKey>,
        last_vb: Option<(u32, u32)>,
        last_ib: Option<(u32, u32)>,
    }

    #[allow(clippy::too_many_arguments)]
    fn record_non_symbol_pass(
        enc: &GpuRenderBundleEncoder,
        pipelines: &PipelineCache,
        tile: &GpuTile,
        mesh_tile_bg: &GpuBindGroup,
        pass: &LayerPassSpec,
        ubo_slot: u32,
        ubo_stride: u32,
        st: &mut BundleDrawState,
    ) -> Result<bool, JsError> {
        let key = ScenePipelineKey { shader: pass.shader, stencil: pass.stencil, symbol_ocean: None };
        let dyn_off = [Number::from(ubo_slot * ubo_stride)];
        match pass.source {
            PassSource::Terrain => {
                if st.last_pipe != Some(key) {
                    enc.set_pipeline(pipelines.scene_pipeline(key)?);
                    st.last_pipe = Some(key);
                }
                enc.set_bind_group_with_u32_sequence(1, Some(&tile.terrain_bind_group), &dyn_off);
                enc.draw(6);
            }
            PassSource::Mesh(layer_id) => {
                let (Some(geom_buf), Some(range)) = (&tile.geom_buffer, tile.mesh(layer_id)) else {
                    return Ok(false);
                };
                if st.last_pipe != Some(key) {
                    enc.set_pipeline(pipelines.scene_pipeline(key)?);
                    st.last_pipe = Some(key);
                }
                enc.set_bind_group_with_u32_sequence(1, Some(mesh_tile_bg), &dyn_off);
                let vb_key = (range.vb_offset, range.vb_size);
                if st.last_vb != Some(vb_key) {
                    enc.set_vertex_buffer_with_u32_and_u32(
                        0, Some(geom_buf), range.vb_offset, range.vb_size,
                    );
                    st.last_vb = Some(vb_key);
                }
                let ib_key = (range.ib_offset, range.ib_size);
                if st.last_ib != Some(ib_key) {
                    enc.set_index_buffer_with_u32_and_u32(
                        geom_buf, GpuIndexFormat::Uint32, range.ib_offset, range.ib_size,
                    );
                    st.last_ib = Some(ib_key);
                }
                enc.draw_indexed(range.index_count);
            }
        }
        Ok(true)
    }

    #[allow(clippy::too_many_arguments)]
    fn record_non_symbol_bundle(
        device: &GpuDevice,
        templates: &BundleEncoderTemplates,
        pipelines: &PipelineCache,
        tile: &GpuTile,
        frame_bg: &GpuBindGroup,
        mesh_tile_bg: &GpuBindGroup,
        plan: &[LayerPassSpec],
        zoom_mask: u64,
        ubo_stride: u32,
        active_ubo_passes: &mut Vec<(u32, u16)>,
    ) -> Result<(Option<GpuRenderBundle>, u32), JsError> {
        let enc = templates.create_encoder(device, "tile-scene-bundle")?;
        enc.set_bind_group(0, Some(frame_bg));
        let mut st = BundleDrawState::default();
        let mut draws = 0u32;

        for (pi, pass) in plan.iter().enumerate() {
            if (zoom_mask & (1u64 << pi)) == 0 || pass.symbol_ocean_pass.is_some() {
                continue;
            }
            let Some(ubo_slot) = tile.ubo_slot_for_pass(pi) else {
                continue;
            };
            if record_non_symbol_pass(
                &enc, pipelines, tile, mesh_tile_bg, pass, ubo_slot, ubo_stride, &mut st,
            )? {
                active_ubo_passes.push((ubo_slot, pi as u16));
                draws += 1;
            }
        }
        Ok((if draws > 0 { Some(enc.finish()) } else { None }, draws))
    }

    #[allow(clippy::too_many_arguments)]
    fn record_symbol_bundle(
        device: &GpuDevice,
        templates: &BundleEncoderTemplates,
        pipelines: &PipelineCache,
        tile: &GpuTile,
        frame_bg: &GpuBindGroup,
        mesh_tile_bg: &GpuBindGroup,
        glyph_atlas_bg: &GpuBindGroup,
        plan: &[LayerPassSpec],
        zoom_mask: u64,
        ubo_stride: u32,
        ocean_pass: bool,
        active_ubo_passes: &mut Vec<(u32, u16)>,
    ) -> Result<(Option<GpuRenderBundle>, u32), JsError> {
        let Some(geom_buf) = tile.geom_buffer.as_ref() else {
            return Ok((None, 0));
        };
        let mut enc_opt: Option<GpuRenderBundleEncoder> = None;
        let mut draws = 0u32;
        for (pi, pass) in plan.iter().enumerate() {
            if (zoom_mask & (1u64 << pi)) == 0 || pass.symbol_ocean_pass != Some(ocean_pass) {
                continue;
            }
            let PassSource::Mesh(layer_id) = pass.source else {
                continue;
            };
            let (Some(range), Some(ubo_slot)) = (tile.mesh(layer_id), tile.ubo_slot_for_pass(pi))
            else {
                continue;
            };
            let enc = match enc_opt.as_ref() {
                Some(e) => e,
                None => {
                    let label = if ocean_pass { "tile-sym-ocean" } else { "tile-sym-land" };
                    let e = templates.create_encoder(device, label)?;
                    let key = ScenePipelineKey {
                        shader: ShaderFamily::Symbol,
                        stencil: StencilMode::None,
                        symbol_ocean: Some(ocean_pass),
                    };
                    e.set_pipeline(pipelines.scene_pipeline(key)?);
                    e.set_bind_group(0, Some(frame_bg));
                    e.set_bind_group(2, Some(glyph_atlas_bg));
                    enc_opt.insert(e)
                }
            };
            let dyn_off = [Number::from(ubo_slot * ubo_stride)];
            enc.set_bind_group_with_u32_sequence(1, Some(mesh_tile_bg), &dyn_off);
            enc.set_vertex_buffer_with_u32_and_u32(
                0, Some(geom_buf), range.vb_offset, range.vb_size,
            );
            enc.set_index_buffer_with_u32_and_u32(
                geom_buf, GpuIndexFormat::Uint32, range.ib_offset, range.ib_size,
            );
            enc.draw_indexed(range.index_count);
            active_ubo_passes.push((ubo_slot, pi as u16));
            draws += 1;
        }
        Ok((enc_opt.map(|e| e.finish()), draws))
    }

    /// Records the immutable per-tile `GPURenderBundle`s for a single `GpuTile`.
    #[allow(clippy::too_many_arguments)]
    pub fn record_tile_bundles(
        device: &GpuDevice,
        templates: &BundleEncoderTemplates,
        pipelines: &PipelineCache,
        tile: &GpuTile,
        frame_bg: &GpuBindGroup,
        mesh_tile_bg: &GpuBindGroup,
        glyph_atlas_bg: &GpuBindGroup,
        plan: &[LayerPassSpec],
        theme: ThemeId,
        zoom_mask: u64,
        ubo_ring_gen: u64,
        ubo_stride: u32,
    ) -> Result<CachedTileBundles, JsError> {
        let mut active_ubo_passes = Vec::with_capacity(tile.ubo_count as usize);
        let (non_symbol, non_symbol_draws) = record_non_symbol_bundle(
            device, templates, pipelines, tile, frame_bg, mesh_tile_bg,
            plan, zoom_mask, ubo_stride, &mut active_ubo_passes,
        )?;
        let (symbol_ocean, sym_o_draws) = record_symbol_bundle(
            device, templates, pipelines, tile, frame_bg, mesh_tile_bg, glyph_atlas_bg,
            plan, zoom_mask, ubo_stride, true, &mut active_ubo_passes,
        )?;
        let (symbol_land, sym_l_draws) = record_symbol_bundle(
            device, templates, pipelines, tile, frame_bg, mesh_tile_bg, glyph_atlas_bg,
            plan, zoom_mask, ubo_stride, false, &mut active_ubo_passes,
        )?;
        Ok(CachedTileBundles {
            theme,
            zoom_mask,
            ubo_ring_gen,
            non_symbol,
            symbol_ocean,
            symbol_land,
            active_ubo_passes,
            non_symbol_draws,
            symbol_draws: sym_o_draws + sym_l_draws,
        })
    }
}

#[cfg(web_sys_unstable_apis)]
pub use gpu_impl::{record_tile_bundles, BundleEncoderTemplates, CachedTileBundles};
