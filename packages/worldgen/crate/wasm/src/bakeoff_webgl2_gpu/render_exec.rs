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
use super::draw_cmd::{DrawCmd, IndexRange, OverrideSpan, PassState};
use super::highlight_gpu::HighlightRingGpu;
use super::label_cull::LabelIndexStreams;
use super::programs::{ProgramBank, ProgramId};
use super::render_plan::FrameScratch;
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

/// The engine's GL-side bookkeeping that a frame updates as it draws.
pub struct FrameGlState<'a> {
    pub ubos: &'a mut UboRing,
    pub state: &'a mut GlStateCache,
    pub label_streams: &'a mut LabelIndexStreams,
}

/// A vertex array with the tag `GlStateCache` knows it by.
pub(super) type TaggedVao<'a> = (u64, &'a WebGlVertexArrayObject);

/// Executes one frame's recorded draws against the GL context.
pub(super) struct Painter<'a> {
    pub(super) ctx: &'a ExecCtx<'a>,
    pub(super) ubos: &'a UboRing,
    pub(super) state: &'a mut GlStateCache,
    pub(super) scratch: &'a FrameScratch,
    pub(super) zoom: f64,
}

impl<'a> Painter<'a> {
    /// Binds and clears the scene targets. Whatever ran since the last frame (terrain RTT,
    /// buffer uploads) left the pipeline in a state the cache did not see, so the cache starts
    /// over here. The depth test is never enabled, the stencil clear value is never changed
    /// from `0`, and the blend function is set once at context creation, so none of them is
    /// touched per frame.
    fn begin_scene(&mut self, theme: ThemeId, fb_w: i32, fb_h: i32) {
        let (ctx, gl) = (self.ctx, self.ctx.gl);
        self.state.reset();
        ctx.targets.bind_scene_fbo(gl);
        self.state.set_aux_write(gl, ctx.targets, true);
        gl.viewport(0, 0, fb_w, fb_h);
        self.state.set_scissor(gl, None);
        let bg = theme_globals(theme).background_color;
        gl.stencil_mask(0xff);
        gl.clear_color(bg[0], bg[1], bg[2], bg[3]);
        gl.clear(GL::COLOR_BUFFER_BIT | GL::STENCIL_BUFFER_BIT);
        gl.clear_bufferfv_with_f32_array(GL::COLOR, 1, &[0.0, 0.0, 0.0, 0.0]);
        self.state.set_blend(gl, true);
    }

    /// Selects a mesh pass's program and the state every unscissored mesh draw shares;
    /// `false` when the program is not linked.
    pub(super) fn begin_mesh_pass(&mut self, pass: PassState) -> bool {
        let ctx = self.ctx;
        if !self.state.use_program(ctx.gl, ctx.programs, pass.prog) {
            return false;
        }
        self.state.set_aux_write(ctx.gl, ctx.targets, true);
        self.state.set_stencil_mode(ctx.gl, pass.stencil);
        self.state.set_scissor(ctx.gl, None);
        true
    }

    fn terrain(&mut self, prog: ProgramId, ubo_off: i32, tile_key: TileKey, scissor: [i32; 4]) {
        let ctx = self.ctx;
        let Some(tile) = ctx.terrain_cache.peek(tile_key) else { return };
        if !self.state.use_program(ctx.gl, ctx.programs, prog) {
            return;
        }
        self.state.set_aux_write(ctx.gl, ctx.targets, true);
        self.state.set_stencil_mode(ctx.gl, StencilMode::TestMask);
        self.state.set_scissor(ctx.gl, Some(scissor));
        self.state.bind_vao(ctx.gl, ctx.empty_vao_tag, Some(ctx.empty_vao));
        self.state.bind_tex0(ctx.gl, tile.tag, &tile.tex);
        self.ubos.bind_slot(ctx.gl, ubo_off);
        ctx.gl.draw_arrays(GL::TRIANGLES, 0, 6);
    }

    fn world_poly(&mut self, pass: PassState, layer: StudioLayerId, range: IndexRange) {
        let ctx = self.ctx;
        let Some(mesh) = ctx.world_bufs.world_poly(layer).and_then(|p| p.mesh.as_ref()) else { return };
        if !self.begin_mesh_pass(pass) {
            return;
        }
        self.state.bind_vao(ctx.gl, mesh.vao_tag, Some(&mesh.vao));
        self.ubos.bind_slot(ctx.gl, pass.ubo_off);
        ctx.gl.draw_elements_with_i32(GL::TRIANGLES, range.count, GL::UNSIGNED_INT, range.first * 4);
    }

    fn world_line(&mut self, pass: PassState, layer: StudioLayerId, chunk_slot: usize, overrides: OverrideSpan) {
        let ctx = self.ctx;
        let lines = ctx.world_bufs.world_line_for_zoom(layer, self.zoom);
        let Some(chunk) = lines.and_then(|l| l.chunks.get(chunk_slot)) else { return };
        if !self.begin_mesh_pass(pass) {
            return;
        }
        if pass.prog == ProgramId::LinePull {
            let s = overrides.start as usize;
            let e = s + usize::from(overrides.count) * 4;
            let boxes = self.scratch.chunk_override_boxes_fb.get(s..e).unwrap_or(&[]);
            self.state.set_line_overrides(ctx.gl, ctx.programs, boxes);
        }
        self.state.bind_vao(ctx.gl, chunk.vao_tag, Some(&chunk.vao));
        self.ubos.bind_slot(ctx.gl, pass.ubo_off);
        ctx.gl.draw_arrays_instanced(GL::TRIANGLES, 0, 6, chunk.seg_count);
    }

    fn symbols(&mut self, ubo_off: i32, is_ocean: bool, vao: TaggedVao<'_>, range: IndexRange) {
        let ctx = self.ctx;
        let Some((atlas, atlas_tag)) = ctx.glyph_atlas else { return };
        if !self.state.use_program(ctx.gl, ctx.programs, ProgramId::Symbol) {
            return;
        }
        self.state.set_symbol_stencil(ctx.gl, is_ocean);
        self.state.set_aux_write(ctx.gl, ctx.targets, is_ocean);
        self.state.set_scissor(ctx.gl, None);
        self.state.bind_tex0(ctx.gl, atlas_tag, atlas);
        self.state.bind_vao(ctx.gl, vao.0, Some(vao.1));
        self.ubos.bind_slot(ctx.gl, ubo_off);
        ctx.gl.draw_elements_with_i32(GL::TRIANGLES, range.count, GL::UNSIGNED_INT, range.first * 4);
    }

    fn draw(&mut self, cmd: DrawCmd) {
        match cmd {
            DrawCmd::Terrain { prog, ubo_off, tile_key, scissor } => {
                self.terrain(prog, ubo_off, tile_key, scissor);
            }
            DrawCmd::WorldPoly { pass, layer, range } => self.world_poly(pass, layer, range),
            DrawCmd::WorldLine { pass, layer, chunk_slot, overrides } => {
                self.world_line(pass, layer, chunk_slot, overrides);
            }
            DrawCmd::CityPoly { pass, site, layer, range } => self.city_poly(pass, site, layer, range),
            DrawCmd::CityLine { pass, site, kind } => self.city_line(pass, site, kind),
            DrawCmd::HighlightRing { fill_ubo, casing_ubo, line_ubo } => {
                self.highlight_ring(fill_ubo, casing_ubo, line_ubo);
            }
            DrawCmd::WorldSymbols { ubo_off, is_ocean, range } => {
                let labels = &self.ctx.world_bufs.world_labels;
                if let Some(vao) = labels.vao.as_ref() {
                    self.symbols(ubo_off, is_ocean, (labels.vao_tag, vao), range);
                }
            }
            DrawCmd::CitySymbols { ubo_off, is_ocean, site, range } => {
                if let Some(vao) = self.site_label_vao(site) {
                    self.symbols(ubo_off, is_ocean, vao, range);
                }
            }
        }
    }

    fn post_process(&mut self, theme: ThemeId, fb_w: i32, fb_h: i32) {
        let (ctx, gl) = (self.ctx, self.ctx.gl);
        self.state.set_scissor(gl, None);
        self.state.set_stencil_mode(gl, StencilMode::None);
        ctx.targets.resolve_and_invalidate(gl);

        gl.bind_framebuffer(GL::FRAMEBUFFER, None);
        gl.viewport(0, 0, fb_w, fb_h);
        self.state.set_blend(gl, false);
        let post_id = ProgramId::from_post_process(post_process_for_theme(theme));
        if self.state.use_program(gl, ctx.programs, post_id) {
            gl.active_texture(GL::TEXTURE0);
            gl.bind_texture(GL::TEXTURE_2D, ctx.targets.color_tex());
            gl.active_texture(GL::TEXTURE1);
            gl.bind_texture(GL::TEXTURE_2D, ctx.targets.aux_tex());
            self.state.bind_vao(gl, ctx.empty_vao_tag, Some(ctx.empty_vao));
            gl.draw_arrays(GL::TRIANGLES, 0, 3);
        }
        self.state.bind_vao(gl, 0, None);
    }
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

    let mut painter = Painter { ctx, ubos, state, scratch, zoom: cam.zoom };
    painter.begin_scene(theme, fb_w, fb_h);
    for &cmd in &scratch.commands {
        painter.draw(cmd);
    }
    painter.post_process(theme, fb_w, fb_h);
}
