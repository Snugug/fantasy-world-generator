//! Phase-2 WebGL2 command executor (`execute_frame_draws`): uploads the entire frame's UBO ring
//! in ONE `STREAM_DRAW` call, streams culled label EBOs, executes all recorded `DrawCmd`s through
//! `GlStateCache`, resolves 4x MSAA MRT with `invalidateFramebuffer`, and runs post-process.

use fmg_worldgen::bakeoff_world_gpu::StudioLayerId;
use web_sys::{WebGl2RenderingContext as GL, WebGlTexture, WebGlVertexArrayObject};

use crate::bakeoff_runtime::{
    build_frame_uniforms, post_process_for_theme, theme_globals, CameraState, LruTileCache,
    StencilMode, ThemeId, TileKey,
};

use super::cities::CityGpuManager;
use super::highlight_gpu::HighlightRingGpu;
use super::label_cull::LabelIndexStreams;
use super::programs::{ProgramBank, ProgramId};
use super::render_exec_city::{exec_city_line, exec_city_poly, exec_highlight_ring};
use super::render_plan::{DrawCmd, FrameScratch};
use super::state_cache::GlStateCache;
use super::targets::MrtTargets;
use super::terrain_rtt::TerrainTileTex;
use super::ubo_ring::UboRing;
use super::world_gpu::GpuWorldBuffers;

pub struct ExecCtx<'a> {
    pub gl: &'a GL,
    pub programs: &'a ProgramBank,
    pub targets: &'a MrtTargets,
    pub empty_vao: &'a WebGlVertexArrayObject,
    pub empty_vao_tag: u64,
    pub glyph_atlas: Option<(&'a WebGlTexture, u64)>,
    pub terrain_cache: &'a LruTileCache<TerrainTileTex>,
    pub world_bufs: &'a GpuWorldBuffers,
    pub cities: &'a CityGpuManager,
    pub highlight_ring: &'a HighlightRingGpu,
}

/// Binds and clears the scene targets. Whatever ran since the last frame (terrain RTT, buffer
/// uploads) left the pipeline in a state the cache did not see, so the cache starts over here.
/// The depth test is never enabled, the stencil clear value is never changed from `0`, and the
/// blend function is set once at context creation, so none of them is touched per frame.
fn begin_scene_fbo(ctx: &ExecCtx<'_>, state: &mut GlStateCache, theme: ThemeId, fb_w: i32, fb_h: i32) {
    let gl = ctx.gl;
    state.reset();
    ctx.targets.bind_scene_fbo(gl);
    state.set_aux_write(gl, ctx.targets, true);
    gl.viewport(0, 0, fb_w, fb_h);
    state.set_scissor(gl, None);
    let bg = theme_globals(theme).background_color;
    gl.stencil_mask(0xff);
    gl.clear_color(bg[0], bg[1], bg[2], bg[3]);
    gl.clear(GL::COLOR_BUFFER_BIT | GL::STENCIL_BUFFER_BIT);
    gl.clear_bufferfv_with_f32_array(GL::COLOR, 1, &[0.0, 0.0, 0.0, 0.0]);
    state.set_blend(gl, true);
}

fn exec_terrain(
    ctx: &ExecCtx<'_>,
    ubos: &UboRing,
    state: &mut GlStateCache,
    prog: ProgramId,
    ubo_off: i32,
    tile_key: TileKey,
    scissor: [i32; 4],
) {
    let Some(tile) = ctx.terrain_cache.peek(tile_key) else { return };
    if !state.use_program(ctx.gl, ctx.programs, prog) { return; }
    state.set_aux_write(ctx.gl, ctx.targets, true);
    state.set_stencil_mode(ctx.gl, StencilMode::TestMask);
    state.set_scissor(ctx.gl, Some(scissor));
    state.bind_vao(ctx.gl, ctx.empty_vao_tag, Some(ctx.empty_vao));
    state.bind_tex0(ctx.gl, tile.tag, &tile.tex);
    ubos.bind_slot(ctx.gl, ubo_off);
    ctx.gl.draw_arrays(GL::TRIANGLES, 0, 6);
}

#[allow(clippy::too_many_arguments)]
fn exec_world_poly(
    ctx: &ExecCtx<'_>,
    ubos: &UboRing,
    state: &mut GlStateCache,
    prog: ProgramId,
    stencil: StencilMode,
    ubo_off: i32,
    layer: StudioLayerId,
    first_index: i32,
    index_count: i32,
) {
    let Some(mesh) = ctx.world_bufs.world_poly(layer).and_then(|p| p.mesh.as_ref()) else { return };
    if !state.use_program(ctx.gl, ctx.programs, prog) { return; }
    state.set_aux_write(ctx.gl, ctx.targets, true);
    state.set_stencil_mode(ctx.gl, stencil);
    state.set_scissor(ctx.gl, None);
    state.bind_vao(ctx.gl, mesh.vao_tag, Some(&mesh.vao));
    ubos.bind_slot(ctx.gl, ubo_off);
    ctx.gl.draw_elements_with_i32(GL::TRIANGLES, index_count, GL::UNSIGNED_INT, first_index * 4);
}

#[allow(clippy::too_many_arguments)]
fn exec_world_line(
    ctx: &ExecCtx<'_>,
    ubos: &UboRing,
    state: &mut GlStateCache,
    scratch: &FrameScratch,
    zoom: f64,
    prog: ProgramId,
    stencil: StencilMode,
    ubo_off: i32,
    layer: StudioLayerId,
    chunk_slot: usize,
    override_start: u32,
    override_count: u8,
) {
    let Some(chunk) = ctx.world_bufs.world_line_for_zoom(layer, zoom).and_then(|l| l.chunks.get(chunk_slot)) else { return };
    if !state.use_program(ctx.gl, ctx.programs, prog) { return; }
    state.set_aux_write(ctx.gl, ctx.targets, true);
    state.set_stencil_mode(ctx.gl, stencil);
    state.set_scissor(ctx.gl, None);
    if prog == ProgramId::LinePull {
        let s = override_start as usize;
        let e = s + usize::from(override_count) * 4;
        let boxes = scratch.chunk_override_boxes_fb.get(s..e).unwrap_or(&[]);
        state.set_line_overrides(ctx.gl, ctx.programs, boxes);
    }
    state.bind_vao(ctx.gl, chunk.vao_tag, Some(&chunk.vao));
    ubos.bind_slot(ctx.gl, ubo_off);
    ctx.gl.draw_arrays_instanced(GL::TRIANGLES, 0, 6, chunk.seg_count);
}

#[allow(clippy::too_many_arguments)]
fn exec_symbol(
    ctx: &ExecCtx<'_>,
    ubos: &UboRing,
    state: &mut GlStateCache,
    ubo_off: i32,
    is_ocean: bool,
    vao_tag: u64,
    vao: &WebGlVertexArrayObject,
    first_index: i32,
    index_count: i32,
) {
    let Some((atlas, atlas_tag)) = ctx.glyph_atlas else { return };
    if !state.use_program(ctx.gl, ctx.programs, ProgramId::Symbol) { return; }
    state.set_symbol_stencil(ctx.gl, is_ocean);
    state.set_aux_write(ctx.gl, ctx.targets, is_ocean);
    state.set_scissor(ctx.gl, None);
    state.bind_tex0(ctx.gl, atlas_tag, atlas);
    state.bind_vao(ctx.gl, vao_tag, Some(vao));
    ubos.bind_slot(ctx.gl, ubo_off);
    ctx.gl.draw_elements_with_i32(GL::TRIANGLES, index_count, GL::UNSIGNED_INT, first_index * 4);
}

fn exec_draw_cmd(
    ctx: &ExecCtx<'_>,
    ubos: &UboRing,
    state: &mut GlStateCache,
    scratch: &FrameScratch,
    zoom: f64,
    cmd: DrawCmd,
) {
    match cmd {
        DrawCmd::Terrain { prog, ubo_off, tile_key, scissor } => {
            exec_terrain(ctx, ubos, state, prog, ubo_off, tile_key, scissor);
        }
        DrawCmd::WorldPoly { prog, stencil, ubo_off, layer, first_index, index_count } => {
            exec_world_poly(ctx, ubos, state, prog, stencil, ubo_off, layer, first_index, index_count);
        }
        DrawCmd::WorldLine { prog, stencil, ubo_off, layer, chunk_slot, override_start, override_count } => {
            exec_world_line(ctx, ubos, state, scratch, zoom, prog, stencil, ubo_off, layer, chunk_slot, override_start, override_count);
        }
        DrawCmd::CityPoly { prog, stencil, ubo_off, city_idx, is_rural, layer, first_index, index_count } => {
            exec_city_poly(ctx, ubos, state, prog, stencil, ubo_off, city_idx, is_rural, layer, first_index, index_count);
        }
        DrawCmd::CityLine { prog, stencil, ubo_off, city_idx, is_rural, kind } => {
            exec_city_line(ctx, ubos, state, prog, stencil, ubo_off, city_idx, is_rural, kind);
        }
        DrawCmd::HighlightRing { fill_ubo, casing_ubo, line_ubo } => {
            exec_highlight_ring(ctx, ubos, state, fill_ubo, casing_ubo, line_ubo);
        }
        DrawCmd::WorldSymbols { ubo_off, is_ocean, first_index, index_count } => {
            let Some(vao) = ctx.world_bufs.world_labels.vao.as_ref() else { return };
            exec_symbol(ctx, ubos, state, ubo_off, is_ocean, ctx.world_bufs.world_labels.vao_tag, vao, first_index, index_count);
        }
        DrawCmd::CitySymbols { ubo_off, is_ocean, city_idx, is_rural, first_index, index_count } => {
            let (vao, tag) = if is_rural {
                let Some(r) = ctx.cities.get_rural(city_idx) else { return };
                let Some(v) = r.micro_label_vao.as_ref() else { return };
                (v, r.micro_label_vao_tag)
            } else {
                let Some(c) = ctx.cities.get(city_idx) else { return };
                let Some(v) = c.micro_label_vao.as_ref() else { return };
                (v, c.micro_label_vao_tag)
            };
            exec_symbol(ctx, ubos, state, ubo_off, is_ocean, tag, vao, first_index, index_count);
        }
    }
}

fn draw_post_process(
    ctx: &ExecCtx<'_>,
    state: &mut GlStateCache,
    theme: ThemeId,
    fb_w: i32,
    fb_h: i32,
) {
    let gl = ctx.gl;
    state.set_scissor(gl, None);
    state.set_stencil_mode(gl, StencilMode::None);
    ctx.targets.resolve_and_invalidate(gl);

    gl.bind_framebuffer(GL::FRAMEBUFFER, None);
    gl.viewport(0, 0, fb_w, fb_h);
    state.set_blend(gl, false);
    let post_id = ProgramId::from_post_process(post_process_for_theme(theme));
    if state.use_program(gl, ctx.programs, post_id) {
        gl.active_texture(GL::TEXTURE0);
        gl.bind_texture(GL::TEXTURE_2D, ctx.targets.color_tex());
        gl.active_texture(GL::TEXTURE1);
        gl.bind_texture(GL::TEXTURE_2D, ctx.targets.aux_tex());
        state.bind_vao(gl, ctx.empty_vao_tag, Some(ctx.empty_vao));
        gl.draw_arrays(GL::TRIANGLES, 0, 3);
    }
    state.bind_vao(gl, 0, None);
}

/// The engine's GL-side bookkeeping that a frame updates as it draws.
pub struct FrameGlState<'a> {
    pub ubos: &'a mut UboRing,
    pub state: &'a mut GlStateCache,
    pub label_streams: &'a mut LabelIndexStreams,
}

/// Uploads the frame UBO ring + culled label EBOs, runs all recorded draws, and post-processes.
pub fn execute_frame_draws(
    ctx: &ExecCtx<'_>,
    theme: ThemeId,
    cam: &CameraState,
    glst: FrameGlState<'_>,
    scratch: &FrameScratch,
) {
    let FrameGlState { ubos, state, label_streams } = glst;
    let (fb_w, fb_h) = (cam.fb_width() as i32, cam.fb_height() as i32);
    ubos.upload_frame_and_ring(ctx.gl, &build_frame_uniforms(theme, cam));

    let world_labels = &ctx.world_bufs.world_labels;
    label_streams.world.upload(ctx.gl, &world_labels.ebo, world_labels.ebo_tag, &scratch.world_label_indices);
    label_streams.city.upload(
        ctx.gl,
        &ctx.cities.shared_label_ebo,
        ctx.cities.shared_label_ebo_tag,
        &scratch.city_label_indices,
    );

    begin_scene_fbo(ctx, state, theme, fb_w, fb_h);
    for &cmd in &scratch.commands {
        exec_draw_cmd(ctx, ubos, state, scratch, cam.zoom, cmd);
    }
    draw_post_process(ctx, state, theme, fb_w, fb_h);
}
