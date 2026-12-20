//! Zero-allocation WebGL2 UBO render pipeline: `FrameBlock` + `TileDrawBlock` UBO pair and
//! typed 33-pass draw plan executor (terrain, scissored meshes, 2-pass ocean/land symbols, and
//! full-screen post-process).

use fmg_worldgen::bakeoff_tiles::SliceLayerId;
use web_sys::{
    WebGl2RenderingContext as GL, WebGlBuffer, WebGlTexture, WebGlVertexArrayObject,
};

use crate::bakeoff_runtime::{
    build_frame_uniforms, post_process_for_theme, theme_globals, CameraState, FrameUniforms,
    LayerPassSpec, LruTileCache, PassSource, RenderSlot, ThemeId, TileDrawUniforms,
};

use super::gpu_tile::GpuTile;
use super::programs::{ProgramId, ProgramSet, FRAME_UBO_BINDING, TILE_UBO_BINDING};
use super::state::{apply_stencil_spec, stencil_spec_for_mode, symbol_stencil_spec};
use super::targets::MrtTargets;

/// Persistent `FrameBlock` (128 B, binding 0) and `TileDrawBlock` (192 B, binding 1) UBOs.
pub struct UboPair {
    frame_ubo: WebGlBuffer,
    tile_ubo: WebGlBuffer,
}

impl UboPair {
    pub fn new(gl: &GL) -> Result<Self, String> {
        let frame_ubo = gl.create_buffer().ok_or("create_buffer (FrameBlock) failed")?;
        gl.bind_buffer(GL::UNIFORM_BUFFER, Some(&frame_ubo));
        gl.buffer_data_with_i32(GL::UNIFORM_BUFFER, 128, GL::DYNAMIC_DRAW);
        gl.bind_buffer_base(GL::UNIFORM_BUFFER, FRAME_UBO_BINDING, Some(&frame_ubo));

        let tile_ubo = gl.create_buffer().ok_or("create_buffer (TileDrawBlock) failed")?;
        gl.bind_buffer(GL::UNIFORM_BUFFER, Some(&tile_ubo));
        gl.buffer_data_with_i32(GL::UNIFORM_BUFFER, 192, GL::DYNAMIC_DRAW);
        gl.bind_buffer_base(GL::UNIFORM_BUFFER, TILE_UBO_BINDING, Some(&tile_ubo));
        Ok(Self { frame_ubo, tile_ubo })
    }

    #[inline]
    pub fn upload_frame(&self, gl: &GL, frame: &FrameUniforms) {
        gl.bind_buffer(GL::UNIFORM_BUFFER, Some(&self.frame_ubo));
        gl.buffer_sub_data_with_i32_and_u8_array(GL::UNIFORM_BUFFER, 0, frame.as_bytes());
    }

    #[inline]
    pub fn upload_tile(&self, gl: &GL, tile: &TileDrawUniforms) {
        gl.bind_buffer(GL::UNIFORM_BUFFER, Some(&self.tile_ubo));
        gl.buffer_sub_data_with_i32_and_u8_array(GL::UNIFORM_BUFFER, 0, tile.as_bytes());
    }

    pub const fn gpu_bytes() -> u64 {
        128 + 192
    }

    pub fn dispose(&self, gl: &GL) {
        gl.delete_buffer(Some(&self.frame_ubo));
        gl.delete_buffer(Some(&self.tile_ubo));
    }
}

/// Shared immutable draw context for one frame (zero heap allocations).
pub struct FrameDrawCtx<'a> {
    pub gl: &'a GL,
    pub programs: &'a ProgramSet,
    pub ubos: &'a UboPair,
    pub targets: &'a MrtTargets,
    pub empty_vao: &'a WebGlVertexArrayObject,
    pub glyph_atlas: Option<&'a WebGlTexture>,
    pub cache: &'a LruTileCache<GpuTile>,
}

fn draw_terrain_pass(ctx: &FrameDrawCtx<'_>, pass: &LayerPassSpec, slots: &[RenderSlot]) -> u32 {
    let mut draws = 0u32;
    ctx.gl.active_texture(GL::TEXTURE0);
    ctx.gl.enable(GL::SCISSOR_TEST);
    ctx.gl.bind_vertex_array(Some(ctx.empty_vao));
    for slot in slots {
        let Some(tile) = ctx.cache.peek(slot.data) else { continue };
        let [sx, sy, sw, sh] = slot.scissor_gl;
        ctx.gl.scissor(sx, sy, sw, sh);
        let ubo = TileDrawUniforms::from_pass(slot.matrix_gl, slot.data, pass);
        ctx.ubos.upload_tile(ctx.gl, &ubo);
        ctx.gl.bind_texture(GL::TEXTURE_2D, Some(&tile.terrain_tex));
        ctx.gl.draw_arrays(GL::TRIANGLES, 0, 6);
        draws += 1;
    }
    ctx.gl.bind_vertex_array(None);
    draws
}

fn draw_scissored_mesh_pass(
    ctx: &FrameDrawCtx<'_>,
    pass: &LayerPassSpec,
    layer: SliceLayerId,
    slots: &[RenderSlot],
) -> u32 {
    let mut draws = 0u32;
    ctx.gl.enable(GL::SCISSOR_TEST);
    for slot in slots {
        let Some(mesh) = ctx.cache.peek(slot.data).and_then(|t| t.mesh(layer)) else {
            continue;
        };
        let [sx, sy, sw, sh] = slot.scissor_gl;
        ctx.gl.scissor(sx, sy, sw, sh);
        let ubo = TileDrawUniforms::from_pass(slot.matrix_gl, slot.data, pass);
        ctx.ubos.upload_tile(ctx.gl, &ubo);
        ctx.gl.bind_vertex_array(Some(&mesh.vao));
        ctx.gl.draw_elements_with_i32(GL::TRIANGLES, mesh.index_count, GL::UNSIGNED_INT, 0);
        draws += 1;
    }
    ctx.gl.bind_vertex_array(None);
    draws
}

fn draw_symbol_pass(
    ctx: &FrameDrawCtx<'_>,
    pass: &LayerPassSpec,
    layer: SliceLayerId,
    slots: &[RenderSlot],
    is_ocean_pass: bool,
) -> u32 {
    let Some(atlas) = ctx.glyph_atlas else { return 0 };
    apply_stencil_spec(ctx.gl, symbol_stencil_spec(is_ocean_pass));
    ctx.targets.set_aux_write_enabled(ctx.gl, is_ocean_pass);
    ctx.gl.active_texture(GL::TEXTURE0);
    ctx.gl.bind_texture(GL::TEXTURE_2D, Some(atlas));

    let mut draws = 0u32;
    ctx.gl.disable(GL::SCISSOR_TEST);
    for slot in slots {
        if !slot.is_exact() { continue; }
        let Some(mesh) = ctx.cache.peek(slot.data).and_then(|t| t.mesh(layer)) else { continue };
        let ubo = TileDrawUniforms::from_pass(slot.matrix_gl, slot.data, pass);
        ctx.ubos.upload_tile(ctx.gl, &ubo);
        ctx.gl.bind_vertex_array(Some(&mesh.vao));
        ctx.gl.draw_elements_with_i32(GL::TRIANGLES, mesh.index_count, GL::UNSIGNED_INT, 0);
        draws += 1;
    }
    ctx.gl.enable(GL::SCISSOR_TEST);
    for slot in slots {
        if slot.is_exact() { continue; }
        let Some(mesh) = ctx.cache.peek(slot.data).and_then(|t| t.mesh(layer)) else { continue };
        let [sx, sy, sw, sh] = slot.scissor_gl;
        ctx.gl.scissor(sx, sy, sw, sh);
        let ubo = TileDrawUniforms::from_pass(slot.matrix_gl, slot.data, pass);
        ctx.ubos.upload_tile(ctx.gl, &ubo);
        ctx.gl.bind_vertex_array(Some(&mesh.vao));
        ctx.gl.draw_elements_with_i32(GL::TRIANGLES, mesh.index_count, GL::UNSIGNED_INT, 0);
        draws += 1;
    }
    ctx.gl.bind_vertex_array(None);
    ctx.targets.set_aux_write_enabled(ctx.gl, true);
    draws
}

fn begin_scene_pass(ctx: &FrameDrawCtx<'_>, theme: ThemeId, fb_w: i32, fb_h: i32) {
    let gl = ctx.gl;
    ctx.targets.bind_scene_fbo(gl);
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

fn draw_post_process(ctx: &FrameDrawCtx<'_>, theme: ThemeId, fb_w: i32, fb_h: i32) -> u32 {
    let gl = ctx.gl;
    gl.disable(GL::SCISSOR_TEST);
    gl.disable(GL::STENCIL_TEST);
    ctx.targets.resolve_msaa(gl);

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

/// Executes the full scene + post-process frame and returns total WebGL2 draw calls issued.
pub fn render_frame_passes(
    ctx: &FrameDrawCtx<'_>,
    theme: ThemeId,
    cam: &CameraState,
    draw_plan: &[LayerPassSpec],
    slots: &[RenderSlot],
    now_ms: f64,
) -> u32 {
    let (fb_w, fb_h) = (cam.fb_width() as i32, cam.fb_height() as i32);
    let frame_ubo = build_frame_uniforms(theme, cam, (now_ms * 0.001) as f32);
    ctx.ubos.upload_frame(ctx.gl, &frame_ubo);
    begin_scene_pass(ctx, theme, fb_w, fb_h);

    let mut draws = 0u32;
    let mut active_prog: Option<ProgramId> = None;
    for pass in draw_plan {
        if !pass.visible_at_zoom(cam.zoom) { continue; }
        let prog_id = ProgramId::from_shader_family(pass.shader);
        if active_prog != Some(prog_id) {
            let Some(prog) = ctx.programs.get(prog_id) else { continue };
            ctx.gl.use_program(Some(prog));
            active_prog = Some(prog_id);
        }
        draws += match (pass.source, pass.symbol_ocean_pass) {
            (PassSource::Terrain, _) => {
                apply_stencil_spec(ctx.gl, stencil_spec_for_mode(pass.stencil));
                draw_terrain_pass(ctx, pass, slots)
            }
            (PassSource::Mesh(layer), Some(is_ocean)) => {
                draw_symbol_pass(ctx, pass, layer, slots, is_ocean)
            }
            (PassSource::Mesh(layer), None) => {
                apply_stencil_spec(ctx.gl, stencil_spec_for_mode(pass.stencil));
                draw_scissored_mesh_pass(ctx, pass, layer, slots)
            }
        };
    }
    draws + draw_post_process(ctx, theme, fb_w, fb_h)
}
