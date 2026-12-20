//! Pure-Rust packing of `WorldTerrainGpuTables` into the exact byte layouts expected by
//! `bakeoff_wgsl/compute_terrain.wgsl` (`TerrainComputeUniforms`, swizzled `cell_attrs`,
//! 64×64 triangle CSR grid over map `bounds`, concatenated `spatial_grid`, and 4×`vec4`
//! `relief_records`). Native-testable without WebGPU!

use fmg_worldgen::bakeoff_world_gpu::{
    WorldTerrainGpuTables, ESCARPMENT_HEADER_FLOATS, TERRAIN_GPU_GRID_DIM, VOLCANO_SPEC_FLOATS,
};

use crate::bakeoff_runtime::TileKey;

const GRID_DIM: usize = TERRAIN_GPU_GRID_DIM;
const GRID_CELLS: usize = GRID_DIM * GRID_DIM;

/// Exact 112-byte (`7 × vec4`) uniform layout matching `compute_terrain.wgsl::TerrainComputeUniforms`.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TerrainComputeUniforms {
    /// `(min_lon, min_lat, max_lon, max_lat)`
    pub bounds: [f32; 4],
    /// `(nx_min, ny_south, inv_span_nx, inv_span_ny)`
    pub merc_volc: [f32; 4],
    /// `(nx_max, ny_north, aspect_ratio, rot_quarter_turns)`
    pub merc_clamp: [f32; 4],
    /// `(tile_z, tile_x, tile_y, real_cell_count)`
    pub tile_info: [u32; 4],
    /// `(decay_cutoff, inv_decay_scale, inv_grid_lon, inv_grid_lat)`
    pub scale_info: [f32; 4],
    /// `(tri_off_base, tri_ids_base, volc_off_base, volc_ids_base)`
    pub grid_bases0: [u32; 4],
    /// `(esc_off_base, esc_ids_base, esc_rec_base_vec4, flags)`
    pub grid_bases1: [u32; 4],
}

const _: () = assert!(std::mem::size_of::<TerrainComputeUniforms>() == 112);

impl TerrainComputeUniforms {
    /// Zero-copy 112-byte view for WebGPU uniform ring upload.
    #[inline]
    pub fn as_bytes(&self) -> &[u8] {
        // SAFETY: `TerrainComputeUniforms` is `#[repr(C)]` containing only `f32`/`u32` fields.
        unsafe {
            std::slice::from_raw_parts(
                (self as *const Self).cast::<u8>(),
                std::mem::size_of::<Self>(),
            )
        }
    }
}

/// Precomputed immutable world constants used to stamp per-tile `TerrainComputeUniforms`.
#[derive(Clone, Copy, Debug)]
pub struct TerrainUniformTemplate {
    pub bounds: [f32; 4],
    pub merc_volc: [f32; 4],
    pub merc_clamp: [f32; 4],
    pub real_cell_count: u32,
    pub scale_info: [f32; 4],
    pub grid_bases0: [u32; 4],
    pub grid_bases1: [u32; 4],
}

impl TerrainUniformTemplate {
    #[inline]
    pub fn for_tile(&self, tile: TileKey) -> TerrainComputeUniforms {
        TerrainComputeUniforms {
            bounds: self.bounds,
            merc_volc: self.merc_volc,
            merc_clamp: self.merc_clamp,
            tile_info: [tile.z, tile.x, tile.y, self.real_cell_count],
            scale_info: self.scale_info,
            grid_bases0: self.grid_bases0,
            grid_bases1: self.grid_bases1,
        }
    }
}

/// Packed GPU storage buffer payloads matching `compute_terrain.wgsl` `@group(1)` bindings `0..6`.
pub struct PackedTerrainComputeTables {
    pub template: TerrainUniformTemplate,
    pub cell_attrs: Vec<f32>,
    pub spatial_grid: Vec<u32>,
    pub relief_records: Vec<f32>,
}

/// Swizzles `WorldTerrainGpuTables::cell_ground` `[base_elev, grad_lon, grad_lat, reach]`
/// into `compute_terrain.wgsl::cell_attrs` `[base_elev, reach, grad_lon, grad_lat]`.
pub fn swizzle_cell_attrs(cell_ground: &[f32]) -> Vec<f32> {
    let mut out = Vec::with_capacity(cell_ground.len());
    for c in cell_ground.chunks_exact(4) {
        out.extend_from_slice(&[c[0], c[3], c[1], c[2]]);
    }
    out
}

#[inline]
fn clamp_bin(v: f64) -> usize {
    (v.floor() as isize).clamp(0, (GRID_DIM - 1) as isize) as usize
}

/// Builds a 64×64 Delaunay triangle CSR lookup grid strictly over map `bounds` so the shader's
/// single `bin = gy * 64 + gx` index over `u.bounds` matches triangles, volcanoes, and escarpments.
pub fn build_tri_csr_over_bounds(t: &WorldTerrainGpuTables) -> (Vec<u32>, Vec<u32>) {
    let [min_lon, min_lat, max_lon, max_lat] = t.bounds.map(f64::from);
    let inv_x = GRID_DIM as f64 / (max_lon - min_lon).max(1e-6);
    let inv_y = GRID_DIM as f64 / (max_lat - min_lat).max(1e-6);
    let tris = t.tri_indices.chunks_exact(3);
    let mut ranges: Vec<(u32, [u16; 4])> = Vec::with_capacity(tris.len());
    let mut counts = vec![0u32; GRID_CELLS];

    for (ti, tri) in tris.enumerate() {
        let [ia, ib, ic] = [tri[0] as usize, tri[1] as usize, tri[2] as usize];
        let (ax, ay) = (f64::from(t.cell_pos[ia * 2]), f64::from(t.cell_pos[ia * 2 + 1]));
        let (bx, by) = (f64::from(t.cell_pos[ib * 2]), f64::from(t.cell_pos[ib * 2 + 1]));
        let (cx, cy) = (f64::from(t.cell_pos[ic * 2]), f64::from(t.cell_pos[ic * 2 + 1]));
        let (lo_x, hi_x) = (ax.min(bx).min(cx), ax.max(bx).max(cx));
        let (lo_y, hi_y) = (ay.min(by).min(cy), ay.max(by).max(cy));
        if hi_x < min_lon || lo_x > max_lon || hi_y < min_lat || lo_y > max_lat {
            continue;
        }
        let x0 = clamp_bin((lo_x - min_lon) * inv_x);
        let x1 = clamp_bin((hi_x - min_lon) * inv_x);
        let y0 = clamp_bin((lo_y - min_lat) * inv_y);
        let y1 = clamp_bin((hi_y - min_lat) * inv_y);
        for gy in y0..=y1 {
            let row = gy * GRID_DIM;
            for gx in x0..=x1 {
                counts[row + gx] += 1;
            }
        }
        ranges.push((ti as u32, [x0 as u16, x1 as u16, y0 as u16, y1 as u16]));
    }

    let mut offsets = vec![0u32; GRID_CELLS + 1];
    for c in 0..GRID_CELLS {
        offsets[c + 1] = offsets[c] + counts[c];
    }
    let mut cursor = offsets[..GRID_CELLS].to_vec();
    let mut ids = vec![0u32; offsets[GRID_CELLS] as usize];
    for (ti, [x0, x1, y0, y1]) in ranges {
        for gy in y0 as usize..=y1 as usize {
            let row = gy * GRID_DIM;
            for gx in x0 as usize..=x1 as usize {
                let slot = row + gx;
                ids[cursor[slot] as usize] = ti;
                cursor[slot] += 1;
            }
        }
    }
    (offsets, ids)
}

/// Packs 4×`vec4<f32>` volcano records + 4×`vec4<f32>` escarpment records matching
/// `compute_terrain.wgsl::{eval_volcano_record, eval_escarpment_delta}`.
pub fn pack_relief_records(t: &WorldTerrainGpuTables) -> (Vec<f32>, u32) {
    let volc_n = t.volcano_count as usize;
    let esc_n = t.escarpment_count as usize;
    let mut out = Vec::with_capacity((volc_n + esc_n).max(1) * 16);

    for i in 0..volc_n {
        let s = &t.volcano_specs[i * VOLCANO_SPEC_FLOATS..(i + 1) * VOLCANO_SPEC_FLOATS];
        let dome_h = if s[20] > 0.5 { s[24] } else { 0.0 };
        out.extend_from_slice(&[
            s[0], s[1], s[2], s[3],
            s[4], s[5], s[6], s[7],
            s[8], s[9], s[10], s[11],
            s[12], s[14], s[16], dome_h,
        ]);
    }
    let esc_rec_base_vec4 = (out.len() / 4) as u32;
    for i in 0..esc_n {
        let h = &t.escarpments[i * ESCARPMENT_HEADER_FLOATS..(i + 1) * ESCARPMENT_HEADER_FLOATS];
        out.extend_from_slice(&[
            h[0], h[1], h[2], h[3],
            h[4], h[5], h[6], h[7],
            h[8], h[9], h[10], h[11],
            h[12], h[13], h[15], h[14],
        ]);
    }
    if out.is_empty() {
        out.extend_from_slice(&[0.0; 16]);
    }
    (out, esc_rec_base_vec4)
}

/// Packs all `compute_terrain.wgsl` world buffers and builds `TerrainUniformTemplate`.
pub fn pack_terrain_compute_tables(t: &WorldTerrainGpuTables) -> PackedTerrainComputeTables {
    let cell_attrs = swizzle_cell_attrs(&t.cell_ground);
    let (tri_off, tri_ids) = build_tri_csr_over_bounds(t);
    let (relief_records, esc_rec_base_vec4) = pack_relief_records(t);

    let mut spatial_grid = Vec::with_capacity(
        tri_off.len()
            + tri_ids.len()
            + t.volcano_grid_offsets.len()
            + t.volcano_grid_indices.len()
            + t.escarpment_grid_offsets.len()
            + t.escarpment_grid_indices.len(),
    );
    let tri_off_base = spatial_grid.len() as u32;
    spatial_grid.extend_from_slice(&tri_off);
    let tri_ids_base = spatial_grid.len() as u32;
    spatial_grid.extend_from_slice(&tri_ids);
    let volc_off_base = spatial_grid.len() as u32;
    spatial_grid.extend_from_slice(&t.volcano_grid_offsets);
    let volc_ids_base = spatial_grid.len() as u32;
    spatial_grid.extend_from_slice(&t.volcano_grid_indices);
    let esc_off_base = spatial_grid.len() as u32;
    spatial_grid.extend_from_slice(&t.escarpment_grid_offsets);
    let esc_ids_base = spatial_grid.len() as u32;
    spatial_grid.extend_from_slice(&t.escarpment_grid_indices);

    let [aspect, rot, nx_min, ny_south, inv_span_nx, inv_span_ny, _, _] = t.volcano_transform;
    let nx_max = if inv_span_nx.abs() > 1e-12 { nx_min + 1.0 / inv_span_nx } else { nx_min };
    let ny_north = if inv_span_ny.abs() > 1e-12 { ny_south + 1.0 / inv_span_ny } else { ny_south };
    let decay = t.decay_scale.max(1e-6);
    let span_lon = (t.bounds[2] - t.bounds[0]).max(1e-6);
    let span_lat = (t.bounds[3] - t.bounds[1]).max(1e-6);
    let flags = u32::from(t.volcano_count > 0) | (u32::from(t.escarpment_count > 0) << 1);

    let template = TerrainUniformTemplate {
        bounds: t.bounds,
        merc_volc: [nx_min, ny_south, inv_span_nx, inv_span_ny],
        merc_clamp: [nx_max, ny_north, aspect, rot],
        real_cell_count: t.real_cell_count,
        scale_info: [decay * 3.5, 1.0 / decay, GRID_DIM as f32 / span_lon, GRID_DIM as f32 / span_lat],
        grid_bases0: [tri_off_base, tri_ids_base, volc_off_base, volc_ids_base],
        grid_bases1: [esc_off_base, esc_ids_base, esc_rec_base_vec4, flags],
    };
    PackedTerrainComputeTables { template, cell_attrs, spatial_grid, relief_records }
}
