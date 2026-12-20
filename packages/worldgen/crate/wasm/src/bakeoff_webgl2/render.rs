//! Zero-allocation WebGL2 dynamic-UBO-ring render executor:
//! - Packs all active `(pass, slot)` `TileDrawUniforms` into `UboRing` BEFORE issuing draws
//! - Skips empty passes (0 matching tile meshes) before touching GL state
//! - Batches all ocean symbol passes then all land symbol passes (disjoint stencil masks)
//! - Tracks GL state via `GlStateCache`, uses clean per-attachment `clearBuffer*`, and avoids
//!   redundant `bindVertexArray(None)` / `bindFramebuffer(None)` calls.

use web_sys::{WebGl2RenderingContext as GL, WebGlTexture, WebGlVertexArrayObject};

use crate::bakeoff_runtime::{
    build_frame_uniforms, post_process_for_theme, theme_globals, CameraState, LayerPassSpec,
    LruTileCache, PassSource, RenderSlot, StencilMode, ThemeId, TileDrawUniforms,
};

use super::gpu_tile::{GpuTile, MeshSlice};
use super::programs::{ProgramId, ProgramSet};
use super::state::{
    stencil_spec_for_mode, symbol_stencil_spec, GlStateCache, EMPTY_VAO_ID,
};
use super::targets::MrtTargets;
use super::ubo_ring::UboRing;

const ZERO_RGBA: [f32; 4] = [0.0, 0.0, 0.0, 0.0];

#[derive(Clone, Copy, Debug)]
pub struct PlannedPass {
    pub pass: LayerPassSpec,
    pub start: usize,
    pub end: usize,
}

#[derive(Clone, Copy, Debug)]
pub struct PlannedDraw {
    pub slot_idx: usize,
    pub ubo_offset: i32,
    pub slice: Option<MeshSlice>,
    pub scissored: bool,
}

/// Reusable per-frame draw plan scratch avoiding heap allocations during pan/zoom.
#[derive(Default)]
pub struct RenderScratch {
    pub planned_passes: Vec<PlannedPass>,
    pub planned_draws: Vec<PlannedDraw>,
}

/// Mutable + immutable draw context for one frame (zero heap allocations).
pub struct FrameDrawCtx<'a> {
    pub gl: &'a GL,
    pub programs: &'a ProgramSet,
    pub ubo_ring: &'a mut UboRing,
    pub targets: &'a MrtTargets,
    pub empty_vao: &'a WebGlVertexArrayObject,
    pub glyph_atlas: Option<&'a WebGlTexture>,
    pub cache: &'a LruTileCache<GpuTile>,
    pub scratch: &'a mut RenderScratch,
}

/// Returns active passes in optimal state-minimized order: all non-symbol passes in draw-plan
/// order, followed by all ocean symbol passes, then all land symbol passes.
pub fn collect_ordered_passes(
    draw_plan: &[LayerPassSpec],
    zoom: f64,
    has_glyph_atlas: bool,
) -> Vec<LayerPassSpec> {
    let mut out = Vec::with_capacity(draw_plan.len());
    for &pass in draw_plan {
        if pass.symbol_ocean_pass.is_none() && pass.visible_at_zoom(zoom) {
            out.push(pass);
        }
    }
    if has_glyph_atlas {
        for target_ocean in [true, false] {
            for &pass in draw_plan {
                if pass.symbol_ocean_pass == Some(target_ocean) && pass.visible_at_zoom(zoom) {
                    out.push(pass);
                }
            }
        }
    }
    out
}

fn plan_symbol_pass(
    pass: LayerPassSpec,
    layer: fmg_worldgen::bakeoff_tiles::SliceLayerId,
    slots: &[RenderSlot],
    cache: &LruTileCache<GpuTile>,
    ubo_ring: &mut UboRing,
    scratch: &mut RenderScratch,
) {
    for want_exact in [true, false] {
        for (slot_idx, slot) in slots.iter().enumerate() {
            if slot.is_exact() != want_exact {
                continue;
            }
            let Some(slice) = cache.peek(slot.data).and_then(|t| t.slice(layer)) else {
                continue;
            };
            let ubo = TileDrawUniforms::from_pass(slot.matrix_gl, slot.data, &pass);
            let ubo_offset = ubo_ring.push_tile(&ubo);
            scratch.planned_draws.push(PlannedDraw {
                slot_idx,
                ubo_offset,
                slice: Some(slice),
                scissored: !want_exact,
            });
        }
    }
}

fn plan_single_pass(
    pass: LayerPassSpec,
    slots: &[RenderSlot],
    cache: &LruTileCache<GpuTile>,
    ubo_ring: &mut UboRing,
    scratch: &mut RenderScratch,
) {
    let start = scratch.planned_draws.len();
    match (pass.source, pass.symbol_ocean_pass) {
        (PassSource::Terrain, _) => {
            for (slot_idx, slot) in slots.iter().enumerate() {
                if cache.peek(slot.data).is_none() {
                    continue;
                }
                let ubo = TileDrawUniforms::from_pass(slot.matrix_gl, slot.data, &pass);
                let ubo_offset = ubo_ring.push_tile(&ubo);
                scratch.planned_draws.push(PlannedDraw {
                    slot_idx,
                    ubo_offset,
                    slice: None,
                    scissored: true,
                });
            }
        }
        (PassSource::Mesh(layer), None) => {
            for (slot_idx, slot) in slots.iter().enumerate() {
                let Some(slice) = cache.peek(slot.data).and_then(|t| t.slice(layer)) else {
                    continue;
                };
                let ubo = TileDrawUniforms::from_pass(slot.matrix_gl, slot.data, &pass);
                let ubo_offset = ubo_ring.push_tile(&ubo);
                scratch.planned_draws.push(PlannedDraw {
                    slot_idx,
                    ubo_offset,
                    slice: Some(slice),
                    scissored: true,
                });
            }
        }
        (PassSource::Mesh(layer), Some(_)) => {
            plan_symbol_pass(pass, layer, slots, cache, ubo_ring, scratch);
        }
    }
    let end = scratch.planned_draws.len();
    if end > start {
        scratch.planned_passes.push(PlannedPass { pass, start, end });
    }
}

fn prepare_frame_draws(
    ctx: &mut FrameDrawCtx<'_>,
    draw_plan: &[LayerPassSpec],
    slots: &[RenderSlot],
    zoom: f64,
) {
    ctx.ubo_ring.begin_frame();
    ctx.scratch.planned_passes.clear();
    ctx.scratch.planned_draws.clear();
    if slots.is_empty() {
        return;
    }
    for &pass in draw_plan {
        if pass.symbol_ocean_pass.is_none() && pass.visible_at_zoom(zoom) {
            plan_single_pass(pass, slots, ctx.cache, ctx.ubo_ring, ctx.scratch);
        }
    }
    if ctx.glyph_atlas.is_some() {
        for target_ocean in [true, false] {
            for &pass in draw_plan {
                if pass.symbol_ocean_pass == Some(target_ocean) && pass.visible_at_zoom(zoom) {
                    plan_single_pass(pass, slots, ctx.cache, ctx.ubo_ring, ctx.scratch);
                }
            }
        }
    }
}

fn begin_scene_pass(
    gl: &GL,
    targets: &MrtTargets,
    theme: ThemeId,
    fb_w: i32,
    fb_h: i32,
    state: &mut GlStateCache,
) {
    targets.bind_scene_fbo(gl);
    gl.viewport(0, 0, fb_w, fb_h);
    state.set_scissor_enabled(gl, false);
    let bg = theme_globals(theme).background_color;
    gl.stencil_mask(0xff);
    gl.clear_bufferfv_with_f32_array(GL::COLOR, 0, &bg);
    gl.clear_bufferfv_with_f32_array(GL::COLOR, 1, &ZERO_RGBA);
    gl.clear_bufferiv_with_i32_array(GL::STENCIL, 0, &[0]);
    gl.enable(GL::BLEND);
}

fn setup_pass_state(
    ctx: &FrameDrawCtx<'_>,
    pass: &LayerPassSpec,
    state: &mut GlStateCache,
    symbol_atlas_bound: &mut bool,
) -> bool {
    let gl = ctx.gl;
    let prog_id = ProgramId::from_shader_family(pass.shader);
    if !state.use_program(gl, ctx.programs, prog_id) {
        return false;
    }
    match pass.symbol_ocean_pass {
        Some(is_ocean) => {
            state.set_stencil(gl, symbol_stencil_spec(is_ocean));
            state.set_aux_write_enabled(gl, ctx.targets, is_ocean);
            if !*symbol_atlas_bound {
                gl.active_texture(GL::TEXTURE0);
                gl.bind_texture(GL::TEXTURE_2D, ctx.glyph_atlas);
                *symbol_atlas_bound = true;
            }
        }
        None => {
            state.set_stencil(gl, stencil_spec_for_mode(pass.stencil));
            state.set_aux_write_enabled(gl, ctx.targets, true);
            if matches!(pass.source, PassSource::Terrain) {
                gl.active_texture(GL::TEXTURE0);
                state.bind_vao(gl, EMPTY_VAO_ID, ctx.empty_vao);
                *symbol_atlas_bound = false;
            }
        }
    }
    true
}

fn execute_planned_pass(
    ctx: &FrameDrawCtx<'_>,
    planned: &PlannedPass,
    slots: &[RenderSlot],
    state: &mut GlStateCache,
    symbol_atlas_bound: &mut bool,
) -> u32 {
    if !setup_pass_state(ctx, &planned.pass, state, symbol_atlas_bound) {
        return 0;
    }
    let gl = ctx.gl;
    let mut draws = 0u32;
    for draw in &ctx.scratch.planned_draws[planned.start..planned.end] {
        let slot = &slots[draw.slot_idx];
        let Some(tile) = ctx.cache.peek(slot.data) else { continue };
        if draw.scissored {
            state.set_scissor_rect(gl, slot.scissor_gl);
        } else {
            state.set_scissor_enabled(gl, false);
        }
        ctx.ubo_ring.bind_tile_range(gl, draw.ubo_offset);
        if let Some(slice) = draw.slice {
            let Some((vao_id, vao)) = tile.vao_for(slice.is_wide) else { continue };
            state.bind_vao(gl, vao_id, vao);
            gl.draw_elements_with_i32(
                GL::TRIANGLES,
                slice.index_count,
                GL::UNSIGNED_INT,
                slice.index_offset_bytes,
            );
        } else {
            gl.bind_texture(GL::TEXTURE_2D, Some(&tile.terrain_tex));
            gl.draw_arrays(GL::TRIANGLES, 0, 6);
        }
        draws += 1;
    }
    draws
}

fn draw_post_process(
    ctx: &FrameDrawCtx<'_>,
    theme: ThemeId,
    fb_w: i32,
    fb_h: i32,
    state: &mut GlStateCache,
) -> u32 {
    let gl = ctx.gl;
    state.set_scissor_enabled(gl, false);
    state.set_stencil(gl, stencil_spec_for_mode(StencilMode::None));
    ctx.targets.resolve_msaa(gl);

    gl.bind_framebuffer(GL::FRAMEBUFFER, None);
    gl.viewport(0, 0, fb_w, fb_h);
    gl.disable(GL::BLEND);
    let post_id = ProgramId::from_post_process(post_process_for_theme(theme));
    if !state.use_program(gl, ctx.programs, post_id) {
        return 0;
    }
    gl.active_texture(GL::TEXTURE0);
    gl.bind_texture(GL::TEXTURE_2D, ctx.targets.color_tex());
    gl.active_texture(GL::TEXTURE1);
    gl.bind_texture(GL::TEXTURE_2D, ctx.targets.aux_tex());
    state.bind_vao(gl, EMPTY_VAO_ID, ctx.empty_vao);
    gl.draw_arrays(GL::TRIANGLES, 0, 3);
    1
}

/// Executes the full scene + post-process frame and returns total WebGL2 draw calls issued.
pub fn render_frame_passes(
    ctx: &mut FrameDrawCtx<'_>,
    theme: ThemeId,
    cam: &CameraState,
    draw_plan: &[LayerPassSpec],
    slots: &[RenderSlot],
    now_ms: f64,
) -> u32 {
    let (fb_w, fb_h) = (cam.fb_width() as i32, cam.fb_height() as i32);
    prepare_frame_draws(ctx, draw_plan, slots, cam.zoom);

    let frame_ubo = build_frame_uniforms(theme, cam, (now_ms * 0.001) as f32);
    ctx.ubo_ring.upload_frame(ctx.gl, &frame_ubo);
    ctx.ubo_ring.upload_tiles(ctx.gl);

    let mut state = GlStateCache::default();
    begin_scene_pass(ctx.gl, ctx.targets, theme, fb_w, fb_h, &mut state);

    let mut draws = 0u32;
    let mut symbol_atlas_bound = false;
    let pass_count = ctx.scratch.planned_passes.len();
    for i in 0..pass_count {
        let planned = ctx.scratch.planned_passes[i];
        draws += execute_planned_pass(ctx, &planned, slots, &mut state, &mut symbol_atlas_bound);
    }
    draws + draw_post_process(ctx, theme, fb_w, fb_h, &mut state)
}
