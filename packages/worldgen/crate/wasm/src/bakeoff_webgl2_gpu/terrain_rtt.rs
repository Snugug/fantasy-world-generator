//! GPU Terrain RTT rasterizer (`TerrainRttGpu`): rasterizes missing `260×260` `R32F` terrain
//! tiles via a reusable scratch RTT FBO (`EXT_color_buffer_float`) with zero CPU readback, plus
//! a graceful `build_terrain_field_tile` CPU fallback if `EXT_color_buffer_float` is absent.

use fmg_worldgen::bakeoff_world_gpu::WorldTerrainGpuTables;
use fmg_worldgen::loaded_world::LoadedWorld;
use fmg_worldgen::terrain_tile::build_terrain_field_tile;
use web_sys::{
    WebGl2RenderingContext as GL, WebGlBuffer, WebGlFramebuffer, WebGlTexture,
    WebGlVertexArrayObject,
};

use crate::bakeoff_runtime::TileKey;

use super::programs::{ProgramBank, ProgramId, TERRAIN_RTT_UBO_BINDING};
pub use super::terrain_rtt_pack::{
    data_tex_coord, data_tex_height, populate_tile_rtt_uniforms, TerrainRttUniforms, DATA_TEX_MASK,
    DATA_TEX_SHIFT, DATA_TEX_WIDTH,
};
use super::terrain_rtt_pack::{
    build_base_rtt_uniforms, pack_pos_elev_rgba, pack_relief_rgba, pack_u32_grid_tables,
    upload_r32ui_data_tex, upload_rgba32f_data_tex,
};

pub const TERRAIN_TILE_SIDE: i32 = 260;
pub const TERRAIN_TILE_R32F_BYTES: u64 = (TERRAIN_TILE_SIDE as u64) * (TERRAIN_TILE_SIDE as u64) * 4;

/// Cached GPU-resident `260×260` `R32F` terrain elevation tile texture.
pub struct TerrainTileTex {
    pub tex: WebGlTexture,
    pub tag: u64,
    pub gpu_bytes: u64,
}

impl TerrainTileTex {
    pub fn dispose(self, gl: &GL) {
        gl.delete_texture(Some(&self.tex));
    }
}

/// GPU-resident terrain data tables and reusable scratch RTT FBO for `260×260` `R32F` tile generation.
pub struct TerrainRttGpu {
    cell_pos_elev_tex: WebGlTexture,
    cell_ground_tex: WebGlTexture,
    cand_ids_tex: WebGlTexture,
    grid_data_tex: WebGlTexture,
    relief_tex: WebGlTexture,
    rtt_fbo: WebGlFramebuffer,
    rtt_ubo: WebGlBuffer,
    base_uniforms: TerrainRttUniforms,
    pub table_gpu_bytes: u64,
}

impl TerrainRttGpu {
    pub fn upload(gl: &GL, tables: &WorldTerrainGpuTables) -> Result<Self, String> {
        let pos_elev = pack_pos_elev_rgba(tables);
        let (cell_pos_elev_tex, b0) = upload_rgba32f_data_tex(gl, &pos_elev)?;
        let (cell_ground_tex, b1) = upload_rgba32f_data_tex(gl, &tables.cell_ground)?;
        let (cand_ids_tex, b2) = upload_r32ui_data_tex(gl, &tables.ground_cand_ids)?;
        let (grid_buf, bases0, bases1, esc_bases, land_mode_base) = pack_u32_grid_tables(tables);
        let (grid_data_tex, b3) = upload_r32ui_data_tex(gl, &grid_buf)?;
        let (relief_buf, esc_hdr_v4_base, esc_prof_v4_base) = pack_relief_rgba(tables);
        let (relief_tex, b4) = upload_rgba32f_data_tex(gl, &relief_buf)?;
        gl.bind_texture(GL::TEXTURE_2D, None);

        let rtt_fbo = gl.create_framebuffer().ok_or("create_framebuffer (terrain RTT) failed")?;
        let rtt_ubo = gl.create_buffer().ok_or("create_buffer (TerrainRttBlock) failed")?;
        let base_uniforms = build_base_rtt_uniforms(
            tables,
            bases0,
            bases1,
            esc_bases,
            esc_hdr_v4_base,
            esc_prof_v4_base,
            land_mode_base,
        );
        gl.bind_buffer(GL::UNIFORM_BUFFER, Some(&rtt_ubo));
        gl.buffer_data_with_u8_array(GL::UNIFORM_BUFFER, base_uniforms.as_bytes(), GL::DYNAMIC_DRAW);
        gl.bind_buffer_base(GL::UNIFORM_BUFFER, TERRAIN_RTT_UBO_BINDING, Some(&rtt_ubo));

        Ok(Self {
            cell_pos_elev_tex,
            cell_ground_tex,
            cand_ids_tex,
            grid_data_tex,
            relief_tex,
            rtt_fbo,
            rtt_ubo,
            base_uniforms,
            table_gpu_bytes: b0 + b1 + b2 + b3 + b4 + std::mem::size_of::<TerrainRttUniforms>() as u64,
        })
    }

    /// Binds RTT program, scratch FBO, viewport `260×260`, and all 5 immutable data textures once.
    pub fn begin_rtt_batch(&self, gl: &GL, programs: &ProgramBank, empty_vao: &WebGlVertexArrayObject) -> bool {
        let Some(prog) = programs.get(ProgramId::TerrainRtt) else { return false };
        gl.bind_framebuffer(GL::FRAMEBUFFER, Some(&self.rtt_fbo));
        gl.viewport(0, 0, TERRAIN_TILE_SIDE, TERRAIN_TILE_SIDE);
        gl.disable(GL::BLEND);
        gl.disable(GL::STENCIL_TEST);
        gl.disable(GL::SCISSOR_TEST);
        gl.disable(GL::DEPTH_TEST);
        gl.use_program(Some(prog));
        gl.bind_vertex_array(Some(empty_vao));
        for (unit, tex) in [
            (GL::TEXTURE0, &self.cell_pos_elev_tex),
            (GL::TEXTURE1, &self.cell_ground_tex),
            (GL::TEXTURE2, &self.cand_ids_tex),
            (GL::TEXTURE3, &self.grid_data_tex),
            (GL::TEXTURE4, &self.relief_tex),
        ] {
            gl.active_texture(unit);
            gl.bind_texture(GL::TEXTURE_2D, Some(tex));
        }
        true
    }

    /// Rasterizes one `260×260` `R32F` tile on GPU into a new immutable texture (zero readback).
    pub fn rasterize_tile_gpu(
        &self,
        gl: &GL,
        key: TileKey,
        float_linear: bool,
        tag: u64,
    ) -> Result<TerrainTileTex, String> {
        let tex = alloc_terrain_r32f_tex(gl, float_linear)?;
        gl.framebuffer_texture_2d(GL::FRAMEBUFFER, GL::COLOR_ATTACHMENT0, GL::TEXTURE_2D, Some(&tex), 0);
        let mut u = self.base_uniforms;
        populate_tile_rtt_uniforms(&mut u, key);
        gl.bind_buffer(GL::UNIFORM_BUFFER, Some(&self.rtt_ubo));
        gl.buffer_sub_data_with_i32_and_u8_array(GL::UNIFORM_BUFFER, 0, u.as_bytes());
        gl.draw_arrays(GL::TRIANGLES, 0, 3);
        Ok(TerrainTileTex { tex, tag, gpu_bytes: TERRAIN_TILE_R32F_BYTES })
    }

    pub fn end_rtt_batch(&self, gl: &GL) {
        gl.framebuffer_texture_2d(GL::FRAMEBUFFER, GL::COLOR_ATTACHMENT0, GL::TEXTURE_2D, None, 0);
        gl.bind_vertex_array(None);
        gl.bind_framebuffer(GL::FRAMEBUFFER, None);
    }

    pub fn dispose(&self, gl: &GL) {
        gl.delete_texture(Some(&self.cell_pos_elev_tex));
        gl.delete_texture(Some(&self.cell_ground_tex));
        gl.delete_texture(Some(&self.cand_ids_tex));
        gl.delete_texture(Some(&self.grid_data_tex));
        gl.delete_texture(Some(&self.relief_tex));
        gl.delete_framebuffer(Some(&self.rtt_fbo));
        gl.delete_buffer(Some(&self.rtt_ubo));
    }
}

fn alloc_terrain_r32f_tex(gl: &GL, float_linear: bool) -> Result<WebGlTexture, String> {
    let tex = gl.create_texture().ok_or("create_texture (terrain R32F) failed")?;
    gl.active_texture(GL::TEXTURE5);
    gl.bind_texture(GL::TEXTURE_2D, Some(&tex));
    gl.tex_storage_2d(GL::TEXTURE_2D, 1, GL::R32F, TERRAIN_TILE_SIDE, TERRAIN_TILE_SIDE);
    let filter = if float_linear { GL::LINEAR as i32 } else { GL::NEAREST as i32 };
    gl.tex_parameteri(GL::TEXTURE_2D, GL::TEXTURE_MIN_FILTER, filter);
    gl.tex_parameteri(GL::TEXTURE_2D, GL::TEXTURE_MAG_FILTER, filter);
    gl.tex_parameteri(GL::TEXTURE_2D, GL::TEXTURE_WRAP_S, GL::CLAMP_TO_EDGE as i32);
    gl.tex_parameteri(GL::TEXTURE_2D, GL::TEXTURE_WRAP_T, GL::CLAMP_TO_EDGE as i32);
    gl.bind_texture(GL::TEXTURE_2D, None);
    Ok(tex)
}

/// Computes the `260×260` `f32` elevation plane for one terrain tile on CPU (parallel-safe).
pub fn compute_terrain_tile_elev_cpu(world: &LoadedWorld, key: TileKey) -> Result<Vec<f32>, String> {
    let tc = world.terrain_tile_cache().ok_or("terrain_tile_cache not initialized")?;
    let rgba = build_terrain_field_tile(&world.state, tc, key.z, key.x, key.y);
    Ok(rgba.as_chunks::<4>().0.iter().map(|c| c[0]).collect())
}

/// Uploads a CPU-computed `260×260` `f32` elevation plane into an immutable `R32F` texture.
pub fn upload_terrain_tile_elev(
    gl: &GL,
    elev: &[f32],
    float_linear: bool,
    tag: u64,
) -> Result<TerrainTileTex, String> {
    let tex = alloc_terrain_r32f_tex(gl, float_linear)?;
    gl.active_texture(GL::TEXTURE0);
    gl.bind_texture(GL::TEXTURE_2D, Some(&tex));
    gl.pixel_storei(GL::UNPACK_ALIGNMENT, 4);
    // SAFETY: view is consumed synchronously by `texSubImage2D`.
    let view = unsafe { js_sys::Float32Array::view(elev) };
    gl.tex_sub_image_2d_with_i32_and_i32_and_u32_and_type_and_opt_array_buffer_view(
        GL::TEXTURE_2D, 0, 0, 0, TERRAIN_TILE_SIDE, TERRAIN_TILE_SIDE, GL::RED, GL::FLOAT, Some(&view),
    )
    .map_err(|e| format!("texSubImage2D terrain fallback failed: {e:?}"))?;
    gl.bind_texture(GL::TEXTURE_2D, None);
    Ok(TerrainTileTex { tex, tag, gpu_bytes: TERRAIN_TILE_R32F_BYTES })
}

/// Graceful CPU fallback when `EXT_color_buffer_float` is absent or running on software WebGL2.
pub fn rasterize_tile_cpu_fallback(
    gl: &GL,
    world: &LoadedWorld,
    key: TileKey,
    float_linear: bool,
    tag: u64,
) -> Result<TerrainTileTex, String> {
    let elev = compute_terrain_tile_elev_cpu(world, key)?;
    upload_terrain_tile_elev(gl, &elev, float_linear, tag)
}
