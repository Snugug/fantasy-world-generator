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
use super::label_cull::upload_visible_label_indices;
use super::programs::{ProgramBank, ProgramId};
use super::render_plan::{CityLineKind, DrawCmd, FrameScratch};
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

fn begin_scene_fbo(gl: &GL, targets: &MrtTargets, theme: ThemeId, fb_w: i32, fb_h: i32) {
    targets.bind_scene_fbo(gl);
    gl.viewport(0, 0, fb_w, fb_h);
    gl.disable(GL::SCISSOR_TEST);
    gl.disable(GL::DEPTH_TEST);
    let bg = theme_globals(theme).background_color;
    gl.stencil_mask(0xff);
    gl.clear_stencil(0);
    gl.clear_color(bg[0], bg[1], bg[2], bg[3]);
    gl.clear(GL::COLOR_BUFFER_BIT | GL::STENCIL_BUFFER_BIT);
    gl.clear_bufferfv_with_f32_array(GL::COLOR, 1, &[0.0, 0.0, 0.0, 0.0]);
    gl.enable(GL::BLEND);
    gl.blend_func_separate(GL::SRC_ALPHA, GL::ONE_MINUS_SRC_ALPHA, GL::ONE, GL::ONE_MINUS_SRC_ALPHA);
}

fn exec_terrain(
    ctx: &ExecCtx<'_>,
    ubos: &UboRing,
    state: &mut GlStateCache,
    prog: ProgramId,
    ubo_off: i32,
    tile_key: TileKey,
    scissor: [i32; 4],
) -> u32 {
    let Some(tile) = ctx.terrain_cache.peek(tile_key) else { return 0 };
    if !state.use_program(ctx.gl, ctx.programs, prog) { return 0; }
    state.set_aux_write(ctx.gl, ctx.targets, true);
    state.set_stencil_mode(ctx.gl, StencilMode::TestMask);
    state.set_scissor(ctx.gl, Some(scissor));
    state.bind_vao(ctx.gl, ctx.empty_vao_tag, Some(ctx.empty_vao));
    state.bind_tex0(ctx.gl, tile.tag, &tile.tex);
    ubos.bind_slot(ctx.gl, ubo_off);
    ctx.gl.draw_arrays(GL::TRIANGLES, 0, 6);
    1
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
) -> u32 {
    let Some(mesh) = ctx.world_bufs.world_poly(layer).and_then(|p| p.mesh.as_ref()) else { return 0 };
    if !state.use_program(ctx.gl, ctx.programs, prog) { return 0; }
    state.set_aux_write(ctx.gl, ctx.targets, true);
    state.set_stencil_mode(ctx.gl, stencil);
    state.set_scissor(ctx.gl, None);
    state.bind_vao(ctx.gl, mesh.vao_tag, Some(&mesh.vao));
    ubos.bind_slot(ctx.gl, ubo_off);
    ctx.gl.draw_elements_with_i32(GL::TRIANGLES, index_count, GL::UNSIGNED_INT, first_index * 4);
    1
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
    use_overrides: bool,
) -> u32 {
    let Some(chunk) = ctx.world_bufs.world_line_for_zoom(layer, zoom).and_then(|l| l.chunks.get(chunk_slot)) else { return 0 };
    if !state.use_program(ctx.gl, ctx.programs, prog) { return 0; }
    state.set_aux_write(ctx.gl, ctx.targets, true);
    state.set_stencil_mode(ctx.gl, stencil);
    state.set_scissor(ctx.gl, None);
    if prog == ProgramId::LinePull {
        let cnt = if use_overrides { scratch.override_count } else { 0 };
        state.set_line_overrides(ctx.gl, ctx.programs, cnt, &scratch.override_boxes_fb);
    }
    state.bind_vao(ctx.gl, chunk.vao_tag, Some(&chunk.vao));
    ubos.bind_slot(ctx.gl, ubo_off);
    ctx.gl.draw_arrays_instanced(GL::TRIANGLES, 0, 6, chunk.seg_count);
    1
}

#[allow(clippy::too_many_arguments)]
fn exec_city_poly(
    ctx: &ExecCtx<'_>,
    ubos: &UboRing,
    state: &mut GlStateCache,
    prog: ProgramId,
    stencil: StencilMode,
    ubo_off: i32,
    city_idx: usize,
    layer: StudioLayerId,
    first_index: i32,
    index_count: i32,
) -> u32 {
    let Some(city) = ctx.cities.get(city_idx) else { return 0 };
    let mesh = match layer {
        StudioLayerId::CityGround => city.city_ground.as_ref(),
        StudioLayerId::CityRailGround => city.city_rail_ground.as_ref(),
        StudioLayerId::CityWater => city.city_water.as_ref(),
        StudioLayerId::CityBuildings => city.city_buildings.as_ref(),
        _ => None,
    };
    let Some(mesh) = mesh else { return 0 };
    if !state.use_program(ctx.gl, ctx.programs, prog) { return 0; }
    state.set_aux_write(ctx.gl, ctx.targets, true);
    state.set_stencil_mode(ctx.gl, stencil);
    state.set_scissor(ctx.gl, None);
    state.bind_vao(ctx.gl, mesh.vao_tag, Some(&mesh.vao));
    ubos.bind_slot(ctx.gl, ubo_off);
    ctx.gl.draw_elements_with_i32(GL::TRIANGLES, index_count, GL::UNSIGNED_INT, first_index * 4);
    1
}

#[allow(clippy::too_many_arguments)]
fn exec_city_line(
    ctx: &ExecCtx<'_>,
    ubos: &UboRing,
    state: &mut GlStateCache,
    prog: ProgramId,
    stencil: StencilMode,
    ubo_off: i32,
    city_idx: usize,
    kind: CityLineKind,
) -> u32 {
    let Some(city) = ctx.cities.get(city_idx) else { return 0 };
    let buf = match kind {
        CityLineKind::Streets => city.city_streets.as_ref(),
        CityLineKind::RailTracks => city.city_rail_tracks.as_ref(),
        CityLineKind::Walls => city.city_walls.as_ref(),
        CityLineKind::Details => city.city_details.as_ref(),
        CityLineKind::RailDetails => city.city_rail_details.as_ref(),
        CityLineKind::Routes => city.city_routes.as_ref(),
        CityLineKind::Rails => city.city_rails.as_ref(),
        CityLineKind::RailsThrough => city.city_rails_through.as_ref(),
    };
    let Some(buf) = buf else { return 0 };
    if !state.use_program(ctx.gl, ctx.programs, prog) { return 0; }
    state.set_aux_write(ctx.gl, ctx.targets, true);
    state.set_stencil_mode(ctx.gl, stencil);
    state.set_scissor(ctx.gl, None);
    if prog == ProgramId::LinePull {
        state.set_line_overrides(ctx.gl, ctx.programs, 0, &[]);
    }
    state.bind_vao(ctx.gl, buf.vao_tag, Some(&buf.vao));
    ubos.bind_slot(ctx.gl, ubo_off);
    ctx.gl.draw_arrays_instanced(GL::TRIANGLES, 0, 6, buf.seg_count);
    1
}

fn exec_highlight_ring(
    ctx: &ExecCtx<'_>,
    ubos: &UboRing,
    state: &mut GlStateCache,
    fill_ubo: i32,
    casing_ubo: i32,
    line_ubo: i32,
) -> u32 {
    let mut draws = 0u32;
    state.set_aux_write(ctx.gl, ctx.targets, true);
    state.set_stencil_mode(ctx.gl, StencilMode::None);
    state.set_scissor(ctx.gl, None);
    if let Some(fill) = ctx.highlight_ring.fill.as_ref() {
        if state.use_program(ctx.gl, ctx.programs, ProgramId::Polygon) {
            state.bind_vao(ctx.gl, fill.vao_tag, Some(&fill.vao));
            ubos.bind_slot(ctx.gl, fill_ubo);
            ctx.gl.draw_elements_with_i32(GL::TRIANGLES, fill.index_count, GL::UNSIGNED_INT, 0);
            draws += 1;
        }
    }
    if let Some(stroke) = ctx.highlight_ring.stroke.as_ref() {
        if state.use_program(ctx.gl, ctx.programs, ProgramId::LinePull) {
            state.set_line_overrides(ctx.gl, ctx.programs, 0, &[]);
            state.bind_vao(ctx.gl, stroke.vao_tag, Some(&stroke.vao));
            ubos.bind_slot(ctx.gl, casing_ubo);
            ctx.gl.draw_arrays_instanced(GL::TRIANGLES, 0, 6, stroke.seg_count);
            ubos.bind_slot(ctx.gl, line_ubo);
            ctx.gl.draw_arrays_instanced(GL::TRIANGLES, 0, 6, stroke.seg_count);
            draws += 2;
        }
    }
    draws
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
) -> u32 {
    let Some((atlas, atlas_tag)) = ctx.glyph_atlas else { return 0 };
    if !state.use_program(ctx.gl, ctx.programs, ProgramId::Symbol) { return 0; }
    state.set_symbol_stencil(ctx.gl, is_ocean);
    state.set_aux_write(ctx.gl, ctx.targets, is_ocean);
    state.set_scissor(ctx.gl, None);
    state.bind_tex0(ctx.gl, atlas_tag, atlas);
    state.bind_vao(ctx.gl, vao_tag, Some(vao));
    ubos.bind_slot(ctx.gl, ubo_off);
    ctx.gl.draw_elements_with_i32(GL::TRIANGLES, index_count, GL::UNSIGNED_INT, first_index * 4);
    1
}

fn exec_draw_cmd(
    ctx: &ExecCtx<'_>,
    ubos: &UboRing,
    state: &mut GlStateCache,
    scratch: &FrameScratch,
    zoom: f64,
    cmd: DrawCmd,
) -> u32 {
    match cmd {
        DrawCmd::Terrain { prog, ubo_off, tile_key, scissor } => {
            exec_terrain(ctx, ubos, state, prog, ubo_off, tile_key, scissor)
        }
        DrawCmd::WorldPoly { prog, stencil, ubo_off, layer, first_index, index_count } => {
            exec_world_poly(ctx, ubos, state, prog, stencil, ubo_off, layer, first_index, index_count)
        }
        DrawCmd::WorldLine { prog, stencil, ubo_off, layer, chunk_slot, use_overrides } => {
            exec_world_line(ctx, ubos, state, scratch, zoom, prog, stencil, ubo_off, layer, chunk_slot, use_overrides)
        }
        DrawCmd::CityPoly { prog, stencil, ubo_off, city_idx, layer, first_index, index_count } => {
            exec_city_poly(ctx, ubos, state, prog, stencil, ubo_off, city_idx, layer, first_index, index_count)
        }
        DrawCmd::CityLine { prog, stencil, ubo_off, city_idx, kind } => {
            exec_city_line(ctx, ubos, state, prog, stencil, ubo_off, city_idx, kind)
        }
        DrawCmd::HighlightRing { fill_ubo, casing_ubo, line_ubo } => {
            exec_highlight_ring(ctx, ubos, state, fill_ubo, casing_ubo, line_ubo)
        }
        DrawCmd::WorldSymbols { ubo_off, is_ocean, first_index, index_count } => {
            let Some(vao) = ctx.world_bufs.world_labels.vao.as_ref() else { return 0 };
            exec_symbol(ctx, ubos, state, ubo_off, is_ocean, ctx.world_bufs.world_labels.vao_tag, vao, first_index, index_count)
        }
        DrawCmd::CitySymbols { ubo_off, is_ocean, city_idx, first_index, index_count } => {
            let Some(city) = ctx.cities.get(city_idx) else { return 0 };
            let Some(vao) = city.micro_label_vao.as_ref() else { return 0 };
            exec_symbol(ctx, ubos, state, ubo_off, is_ocean, city.micro_label_vao_tag, vao, first_index, index_count)
        }
    }
}

fn draw_post_process(ctx: &ExecCtx<'_>, theme: ThemeId, fb_w: i32, fb_h: i32) -> u32 {
    let gl = ctx.gl;
    gl.disable(GL::SCISSOR_TEST);
    gl.disable(GL::STENCIL_TEST);
    ctx.targets.resolve_and_invalidate(gl);

    gl.bind_framebuffer(GL::FRAMEBUFFER, None);
    gl.viewport(0, 0, fb_w, fb_h);
    gl.disable(GL::BLEND);
    let post_id = ProgramId::from_post_process(post_process_for_theme(theme));
    let Some(prog) = ctx.programs.get(post_id) else { return 0 };
    gl.use_program(Some(prog));
    gl.active_texture(GL::TEXTURE0);
    gl.bind_texture(GL::TEXTURE_2D, ctx.targets.color_tex());
    gl.active_texture(GL::TEXTURE1);
    gl.bind_texture(GL::TEXTURE_2D, ctx.targets.aux_tex());
    gl.bind_vertex_array(Some(ctx.empty_vao));
    gl.draw_arrays(GL::TRIANGLES, 0, 3);
    gl.bind_vertex_array(None);
    1
}

/// Uploads the frame UBO ring + culled label EBOs, runs all recorded draws, and post-processes.
pub fn execute_frame_draws(
    ctx: &ExecCtx<'_>,
    theme: ThemeId,
    cam: &CameraState,
    ubos: &mut UboRing,
    state: &mut GlStateCache,
    scratch: &FrameScratch,
    now_ms: f64,
) -> u32 {
    let (fb_w, fb_h) = (cam.fb_width() as i32, cam.fb_height() as i32);
    let frame_ubo = build_frame_uniforms(theme, cam, (now_ms * 0.001) as f32);
    ubos.upload_frame_and_ring(ctx.gl, &frame_ubo);

    ctx.gl.bind_vertex_array(None);
    upload_visible_label_indices(ctx.gl, &ctx.world_bufs.world_labels.ebo, &scratch.world_label_indices);
    upload_visible_label_indices(ctx.gl, &ctx.cities.shared_label_ebo, &scratch.city_label_indices);

    begin_scene_fbo(ctx.gl, ctx.targets, theme, fb_w, fb_h);
    state.reset();

    let mut draws = 0u32;
    for &cmd in &scratch.commands {
        draws += exec_draw_cmd(ctx, ubos, state, scratch, cam.zoom, cmd);
    }
    state.set_aux_write(ctx.gl, ctx.targets, true);
    state.bind_vao(ctx.gl, 0, None);
    draws + draw_post_process(ctx, theme, fb_w, fb_h)
}
