//! 2048-wide 2D data texture packing & `std140` `TerrainRttUniforms` builder for
//! `WorldTerrainGpuTables` (`texelFetch(tex, ivec2(idx & 2047u, idx >> 11u), 0)`).

use fmg_worldgen::bakeoff_world_gpu::{
    WorldTerrainGpuTables, ESCARPMENT_HEADER_FLOATS, ESCARPMENT_PROFILE_STRIDE, VOLCANO_SPEC_FLOATS,
};
use fmg_worldgen::core::geo::lon_lat_to_mercator_normalized;
use web_sys::{WebGl2RenderingContext as GL, WebGlTexture};

use crate::bakeoff_runtime::TileKey;

pub const DATA_TEX_WIDTH: u32 = 2048;
pub const DATA_TEX_SHIFT: u32 = 11;
pub const DATA_TEX_MASK: u32 = DATA_TEX_WIDTH - 1;
pub const TERRAIN_TILE_CENTER_TEXEL: f64 = 130.0;

/// Computes immutable 2D data texture height for `texel_count` elements at width `2048`.
#[inline]
pub const fn data_tex_height(texel_count: usize) -> u32 {
    if texel_count == 0 {
        return 1;
    }
    texel_count.div_ceil(DATA_TEX_WIDTH as usize) as u32
}

/// Computes `(x, y)` 2D texel coordinate matching GLSL `ivec2(idx & 2047u, idx >> 11u)`.
#[inline]
pub const fn data_tex_coord(idx: u32) -> (u32, u32) {
    (idx & DATA_TEX_MASK, idx >> DATA_TEX_SHIFT)
}

/// Exact 240-byte `std140` `TerrainRttBlock` matching `glsl_terrain_rtt.rs`.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TerrainRttUniforms {
    pub bounds: [f32; 4],
    pub tri_grid: [f32; 4],
    pub scale_info: [f32; 4],
    pub volc_t0: [f32; 4],
    pub volc_t1: [f32; 4],
    pub volc_union_y: [f32; 4],
    pub bounds_ny: [f32; 4],
    pub tile_origin: [f32; 4],
    pub tile_steps: [f32; 4],
    pub tile_merc: [f32; 4],
    pub tile_info: [u32; 4],
    pub grid_bases0: [u32; 4],
    pub grid_bases1: [u32; 4],
    pub grid_bases2: [u32; 4],
    pub counts_flags: [u32; 4],
}

const _: () = assert!(std::mem::size_of::<TerrainRttUniforms>() == 240);

impl TerrainRttUniforms {
    #[inline]
    pub fn as_bytes(&self) -> &[u8] {
        // SAFETY: `TerrainRttUniforms` is `#[repr(C)]` with 15 contiguous 16-byte arrays.
        unsafe {
            std::slice::from_raw_parts(
                (self as *const Self).cast::<u8>(),
                std::mem::size_of::<Self>(),
            )
        }
    }
}

/// Computes `f64`-exact split `(hi, lo)` tile center origin and per-texel steps for `key`,
/// eliminating `f32` coordinate staircase quantization in `TERRAIN_RTT_FS` at high zooms (`z >= 15`).
pub fn populate_tile_rtt_uniforms(u: &mut TerrainRttUniforms, key: TileKey) {
    let inv_scale = 1.0 / (1u64 << key.z.min(30)) as f64;
    let nx_step = inv_scale / 256.0;
    let nx_c = (f64::from(key.x) + (TERRAIN_TILE_CENTER_TEXEL - 1.5) / 256.0) * inv_scale;
    let ny_c = ((f64::from(key.y) + (TERRAIN_TILE_CENTER_TEXEL - 1.5) / 256.0) * inv_scale)
        .clamp(1e-9, 1.0 - 1e-9);
    let lon_c = nx_c * 360.0 - 180.0;
    let merc_y = std::f64::consts::PI - 2.0 * std::f64::consts::PI * ny_c;
    let lat_rad = merc_y.sinh().atan();
    let lat_c = lat_rad.to_degrees();
    let dlon_step = nx_step * 360.0;
    let cos_lat = lat_rad.cos();
    let dlat1_step = -360.0 * cos_lat * nx_step;
    let dlat2_step = -360.0 * std::f64::consts::PI * lat_rad.sin() * cos_lat * nx_step * nx_step;

    let split = |v: f64| -> (f32, f32) {
        let hi = v as f32;
        (hi, (v - f64::from(hi)) as f32)
    };
    let (lon_hi, lon_lo) = split(lon_c);
    let (lat_hi, lat_lo) = split(lat_c);
    let (nx_hi, nx_lo) = split(nx_c);
    let (ny_hi, ny_lo) = split(ny_c);

    u.tile_info[0] = key.z;
    u.tile_info[1] = key.x;
    u.tile_info[2] = key.y;
    u.tile_origin = [lon_hi, lat_hi, lon_lo, lat_lo];
    u.tile_steps = [dlon_step as f32, dlat1_step as f32, dlat2_step as f32, nx_step as f32];
    u.tile_merc = [nx_hi, ny_hi, nx_lo, ny_lo];
}

fn set_nearest_clamp(gl: &GL) {
    gl.tex_parameteri(GL::TEXTURE_2D, GL::TEXTURE_MIN_FILTER, GL::NEAREST as i32);
    gl.tex_parameteri(GL::TEXTURE_2D, GL::TEXTURE_MAG_FILTER, GL::NEAREST as i32);
    gl.tex_parameteri(GL::TEXTURE_2D, GL::TEXTURE_WRAP_S, GL::CLAMP_TO_EDGE as i32);
    gl.tex_parameteri(GL::TEXTURE_2D, GL::TEXTURE_WRAP_T, GL::CLAMP_TO_EDGE as i32);
}

pub fn upload_rgba32f_data_tex(gl: &GL, data: &[f32]) -> Result<(WebGlTexture, u64), String> {
    let texels = data.len() / 4;
    let h = data_tex_height(texels) as i32;
    let w = DATA_TEX_WIDTH as i32;
    let mut padded = vec![0.0_f32; (w as usize) * (h as usize) * 4];
    padded[..data.len()].copy_from_slice(data);

    let tex = gl.create_texture().ok_or("create_texture (RGBA32F data) failed")?;
    gl.bind_texture(GL::TEXTURE_2D, Some(&tex));
    gl.pixel_storei(GL::UNPACK_ALIGNMENT, 4);
    gl.tex_storage_2d(GL::TEXTURE_2D, 1, GL::RGBA32F, w, h);
    // SAFETY: view is consumed synchronously by `texSubImage2D` before any Rust allocation.
    let view = unsafe { js_sys::Float32Array::view(&padded) };
    gl.tex_sub_image_2d_with_i32_and_i32_and_u32_and_type_and_opt_array_buffer_view(
        GL::TEXTURE_2D, 0, 0, 0, w, h, GL::RGBA, GL::FLOAT, Some(&view),
    )
    .map_err(|e| format!("texSubImage2D RGBA32F failed: {e:?}"))?;
    set_nearest_clamp(gl);
    Ok((tex, (w as u64) * (h as u64) * 16))
}

pub fn upload_r32ui_data_tex(gl: &GL, data: &[u32]) -> Result<(WebGlTexture, u64), String> {
    let h = data_tex_height(data.len()) as i32;
    let w = DATA_TEX_WIDTH as i32;
    let mut padded = vec![0u32; (w as usize) * (h as usize)];
    padded[..data.len()].copy_from_slice(data);

    let tex = gl.create_texture().ok_or("create_texture (R32UI data) failed")?;
    gl.bind_texture(GL::TEXTURE_2D, Some(&tex));
    gl.pixel_storei(GL::UNPACK_ALIGNMENT, 4);
    gl.tex_storage_2d(GL::TEXTURE_2D, 1, GL::R32UI, w, h);
    // SAFETY: view is consumed synchronously by `texSubImage2D` before any Rust allocation.
    let view = unsafe { js_sys::Uint32Array::view(&padded) };
    gl.tex_sub_image_2d_with_i32_and_i32_and_u32_and_type_and_opt_array_buffer_view(
        GL::TEXTURE_2D, 0, 0, 0, w, h, GL::RED_INTEGER, GL::UNSIGNED_INT, Some(&view),
    )
    .map_err(|e| format!("texSubImage2D R32UI failed: {e:?}"))?;
    set_nearest_clamp(gl);
    Ok((tex, (w as u64) * (h as u64) * 4))
}

pub fn pack_pos_elev_rgba(t: &WorldTerrainGpuTables) -> Vec<f32> {
    let n = t.cell_count as usize;
    let mut out = Vec::with_capacity(n * 4);
    for i in 0..n {
        out.extend_from_slice(&[
            t.cell_pos[i * 2],
            t.cell_pos[i * 2 + 1],
            t.cell_elev[i],
            t.cell_climate[i * 4 + 3],
        ]);
    }
    out
}

pub fn pack_u32_grid_tables(t: &WorldTerrainGpuTables) -> (Vec<u32>, [u32; 4], [u32; 4], [u32; 2], u32) {
    let mut buf = Vec::with_capacity(
        t.ground_cand_offsets.len()
            + t.tri_indices.len()
            + t.grid_offsets.len()
            + t.grid_tris.len()
            + t.cell_grid_offsets.len()
            + t.cell_grid_ids.len()
            + t.volcano_grid_offsets.len()
            + t.volcano_grid_indices.len()
            + t.escarpment_grid_offsets.len()
            + t.escarpment_grid_indices.len()
            + t.cell_land_mode.len(),
    );
    let mut push = |s: &[u32]| -> u32 {
        let base = buf.len() as u32;
        buf.extend_from_slice(s);
        base
    };
    let bases0 = [
        push(&t.ground_cand_offsets),
        push(&t.tri_indices),
        push(&t.grid_offsets),
        push(&t.grid_tris),
    ];
    let bases1 = [
        push(&t.cell_grid_offsets),
        push(&t.cell_grid_ids),
        push(&t.volcano_grid_offsets),
        push(&t.volcano_grid_indices),
    ];
    let esc_bases = [push(&t.escarpment_grid_offsets), push(&t.escarpment_grid_indices)];
    let land_mode_base = push(&t.cell_land_mode);
    (buf, bases0, bases1, esc_bases, land_mode_base)
}

pub fn pack_relief_rgba(t: &WorldTerrainGpuTables) -> (Vec<f32>, u32, u32) {
    let total = t.volcano_specs.len() + t.escarpments.len() + t.escarpment_profiles.len();
    let mut out = Vec::with_capacity(total.max(4));
    out.extend_from_slice(&t.volcano_specs);
    debug_assert_eq!(t.volcano_specs.len(), t.volcano_count as usize * VOLCANO_SPEC_FLOATS);
    let esc_hdr_v4_base = (out.len() / 4) as u32;
    out.extend_from_slice(&t.escarpments);
    debug_assert_eq!(t.escarpments.len(), t.escarpment_count as usize * ESCARPMENT_HEADER_FLOATS);
    let esc_prof_v4_base = (out.len() / 4) as u32;
    out.extend_from_slice(&t.escarpment_profiles);
    debug_assert_eq!(
        t.escarpment_profiles.len(),
        t.escarpment_count as usize * ESCARPMENT_PROFILE_STRIDE
    );
    if out.is_empty() {
        out.resize(4, 0.0);
    }
    (out, esc_hdr_v4_base, esc_prof_v4_base)
}

/// Builds static base `TerrainRttUniforms` from `WorldTerrainGpuTables`.
pub fn build_base_rtt_uniforms(
    t: &WorldTerrainGpuTables,
    bases0: [u32; 4],
    bases1: [u32; 4],
    esc_bases: [u32; 2],
    esc_hdr_v4_base: u32,
    esc_prof_v4_base: u32,
    land_mode_base: u32,
) -> TerrainRttUniforms {
    let [min_lon, min_lat, max_lon, max_lat] = t.bounds;
    let [tmin_lon, tmin_lat, tmax_lon, tmax_lat] = t.tri_grid_bounds;
    let dim = t.grid_dim as f32;
    let [b_min_nx, b_min_ny] = lon_lat_to_mercator_normalized(f64::from(min_lon), f64::from(max_lat));
    let [b_max_nx, b_max_ny] = lon_lat_to_mercator_normalized(f64::from(max_lon), f64::from(min_lat));
    let flags = u32::from(t.volcano_count > 0) | (u32::from(t.escarpment_count > 0) << 1);
    TerrainRttUniforms {
        bounds: t.bounds,
        tri_grid: [
            tmin_lon,
            tmin_lat,
            dim / (tmax_lon - tmin_lon).max(1e-6),
            dim / (tmax_lat - tmin_lat).max(1e-6),
        ],
        scale_info: [
            t.decay_scale * 4.5,
            1.0 / t.decay_scale.max(1e-6),
            dim / (max_lon - min_lon).max(1e-6),
            dim / (max_lat - min_lat).max(1e-6),
        ],
        volc_t0: [t.volcano_transform[0], t.volcano_transform[1], t.volcano_transform[2], t.volcano_transform[3]],
        volc_t1: [t.volcano_transform[4], t.volcano_transform[5], t.volcano_transform[6], t.volcano_transform[7]],
        volc_union_y: [t.volcano_union_y[0], t.volcano_union_y[1], b_min_nx as f32, b_max_nx as f32],
        bounds_ny: [b_min_ny as f32, b_max_ny as f32, 0.0, 0.0],
        tile_origin: [0.0; 4],
        tile_steps: [0.0; 4],
        tile_merc: [0.0; 4],
        tile_info: [0, 0, 0, t.real_cell_count],
        grid_bases0: bases0,
        grid_bases1: bases1,
        grid_bases2: [esc_bases[0], esc_bases[1], esc_hdr_v4_base, esc_prof_v4_base],
        counts_flags: [t.volcano_count, t.escarpment_count, land_mode_base, flags],
    }
}
