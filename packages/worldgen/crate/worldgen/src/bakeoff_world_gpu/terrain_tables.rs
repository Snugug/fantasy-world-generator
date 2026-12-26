//! Upload-once GPU-First world terrain tables (`WorldTerrainGpuTables`), shared identically by
//! Contender A (Rust WebGPU GPU-First) and Contender D (Rust WebGL2 GPU-First).
//!
//! Packs SoA cell buffers (`cell_pos`, `cell_ground`, `cell_climate`, `cell_elev`, `cell_land_mode`),
//! full-world CSR `GroundCandidateIds`, and 64×64 CSR lookup grids for Delaunay triangles, real
//! cells, volcanic relief specs, and waterfall escarpments so GPU terrain shaders evaluate the
//! exact same multi-cell smooth-ground + volcano + escarpment kernel as CPU `build_terrain_field_tile`.

use super::terrain_pack::{
    build_geo_csr_grid, pack_cell_soa, pack_escarpments_and_grid, pack_ground_candidates_csr,
    pack_volcanoes_and_grid,
};
use crate::loaded_world::LoadedWorld;
use crate::terrain_tile::TerrainTileCache;

/// Uniform grid resolution (`64×64`) for triangle, real-cell, volcano, and escarpment CSR lookup.
pub const TERRAIN_GPU_GRID_DIM: usize = 64;
/// Floats per packed `VolcanoReliefSpec` (`10 × vec4<f32>`).
pub const VOLCANO_SPEC_FLOATS: usize = 40;
/// Floats per packed active `WaterfallEscarpmentRecord` header (`5 × vec4<f32>`).
pub const ESCARPMENT_HEADER_FLOATS: usize = 20;
/// Floats per packed escarpment `base_profile` (`33` samples padded to `36 = 9 × vec4<f32>`).
pub const ESCARPMENT_PROFILE_STRIDE: usize = 36;

/// Immutable upload-once world terrain tables for GPU-First screen-space / tile-free terrain shaders.
#[derive(Clone, Debug)]
pub struct WorldTerrainGpuTables {
    /// Map geographic bounds `[min_lon, min_lat, max_lon, max_lat]`.
    pub bounds: [f32; 4],
    /// Full triangulation bounds (including ghost rings) for `grid_offsets`/`grid_tris`.
    pub tri_grid_bounds: [f32; 4],
    pub grid_dim: u32,
    pub cell_count: u32,
    pub real_cell_count: u32,
    pub planet_radius_m: f32,
    pub decay_scale: f32,
    pub avg_spacing: f32,
    /// Canonical volcano transform `[aspect_ratio, rot, nx_min, ny_south, inv_span_nx, inv_span_ny, union_min_x, union_max_x]`.
    pub volcano_transform: [f32; 8],
    /// Canonical volcano union Y span `[union_min_y, union_max_y]`.
    pub volcano_union_y: [f32; 2],
    /// SoA cell positions (`2 * cell_count` floats = 8 B/cell): `[lon, lat]`.
    pub cell_pos: Vec<f32>,
    /// SoA ground kernel attributes (`4 * cell_count` floats = 16 B/cell):
    /// `[base_elev, grad_lon, grad_lat, reach]`.
    pub cell_ground: Vec<f32>,
    /// SoA climate & Voronoi attributes (`4 * cell_count` floats = 16 B/cell):
    /// `[precip, temp, is_land, min_half_dist_sq]`.
    pub cell_climate: Vec<f32>,
    /// Post-volcano cell elevation (`cell_count` floats), used at exact cell vertices & ghosts.
    pub cell_elev: Vec<f32>,
    /// Per real cell land mode (`0 = all_ocean`, `1 = all_positive_inland`, `2 = coastal_mixed`).
    pub cell_land_mode: Vec<u32>,
    /// CSR offsets into `ground_cand_ids` (`len == real_cell_count + 1`).
    pub ground_cand_offsets: Vec<u32>,
    /// Candidate cell indices sorted by ascending slack for every real cell.
    pub ground_cand_ids: Vec<u32>,
    /// Flat Delaunay triangle vertex indices (`3 * tri_count`).
    pub tri_indices: Vec<u32>,
    /// 64×64 triangle CSR lookup offsets over `tri_grid_bounds` (`len == 64 * 64 + 1`).
    pub grid_offsets: Vec<u32>,
    /// Triangle indices referenced by `grid_offsets`.
    pub grid_tris: Vec<u32>,
    /// 64×64 real-cell CSR lookup offsets over `bounds` (`len == 64 * 64 + 1`).
    pub cell_grid_offsets: Vec<u32>,
    /// Real cell indices referenced by `cell_grid_offsets`.
    pub cell_grid_ids: Vec<u32>,
    pub volcano_count: u32,
    /// Full-fidelity packed volcano relief specs (`VOLCANO_SPEC_FLOATS * volcano_count`).
    pub volcano_specs: Vec<f32>,
    /// 64×64 volcano CSR lookup offsets over `bounds` (`len == 64 * 64 + 1`).
    pub volcano_grid_offsets: Vec<u32>,
    /// Volcano indices referenced by `volcano_grid_offsets`.
    pub volcano_grid_indices: Vec<u32>,
    pub escarpment_count: u32,
    /// Packed active waterfall escarpment headers (`ESCARPMENT_HEADER_FLOATS * escarpment_count`).
    pub escarpments: Vec<f32>,
    /// Packed active escarpment base elevation profiles (`ESCARPMENT_PROFILE_STRIDE * escarpment_count`).
    pub escarpment_profiles: Vec<f32>,
    /// 64×64 escarpment CSR lookup offsets over `bounds` (`len == 64 * 64 + 1`).
    pub escarpment_grid_offsets: Vec<u32>,
    /// Escarpment indices referenced by `escarpment_grid_offsets`.
    pub escarpment_grid_indices: Vec<u32>,
}

/// A grid in compressed sparse rows: each bucket's start offset, then every bucket's entries.
type CsrGrid = (Vec<u32>, Vec<u32>);

fn build_tri_and_cell_grids(
    tc: &TerrainTileCache,
    tri_bounds: [f64; 4],
    bounds: [f64; 4],
) -> (CsrGrid, CsrGrid) {
    let tris = tc.delaunay.triangles.as_chunks::<3>().0;
    rayon::join(
        || {
            build_geo_csr_grid(tris.len(), tri_bounds, |ti| {
                let [a, b, c] = tris[ti].map(|v| v as usize);
                let (ax, ay) = (tc.pts[a * 2], tc.pts[a * 2 + 1]);
                let (bx, by) = (tc.pts[b * 2], tc.pts[b * 2 + 1]);
                let (cx, cy) = (tc.pts[c * 2], tc.pts[c * 2 + 1]);
                [ax.min(bx).min(cx), ay.min(by).min(cy), ax.max(bx).max(cx), ay.max(by).max(cy)]
            })
        },
        || {
            build_geo_csr_grid(tc.real_cell_count, bounds, |c| {
                let (x, y) = (tc.pts[c * 2], tc.pts[c * 2 + 1]);
                [x, y, x, y]
            })
        },
    )
}

impl WorldTerrainGpuTables {
    /// Builds upload-once GPU terrain tables from `world` (reusing `world.terrain_tile_cache()`
    /// when already initialized).
    pub fn build(world: &LoadedWorld) -> Self {
        let owned;
        let tc = match world.terrain_tile_cache() {
            Some(c) => c,
            None => {
                owned = TerrainTileCache::build(&world.state);
                &owned
            }
        };
        let b = &world.state.meta.bounds;
        let bounds_f64 = [b.min_lon, b.min_lat, b.max_lon, b.max_lat];
        let soa = pack_cell_soa(tc);
        let ((ground_cand_offsets, ground_cand_ids, cell_land_mode), ((grid_offsets, grid_tris), (cell_grid_offsets, cell_grid_ids))) =
            rayon::join(
                || pack_ground_candidates_csr(&world.state, tc),
                || build_tri_and_cell_grids(tc, soa.tri_grid_bounds, bounds_f64),
            );
        let (volc, esc) = rayon::join(
            || pack_volcanoes_and_grid(tc, bounds_f64),
            || pack_escarpments_and_grid(&world.state, tc, bounds_f64),
        );
        let vf = &tc.volcano_relief;
        Self {
            bounds: [b.min_lon as f32, b.min_lat as f32, b.max_lon as f32, b.max_lat as f32],
            tri_grid_bounds: soa.tri_grid_bounds.map(|v| v as f32),
            grid_dim: TERRAIN_GPU_GRID_DIM as u32,
            cell_count: (tc.pts.len() / 2) as u32,
            real_cell_count: tc.real_cell_count as u32,
            planet_radius_m: world.state.meta.planet_radius_meters as f32,
            decay_scale: tc.decay_scale as f32,
            avg_spacing: tc.avg_spacing as f32,
            volcano_transform: [
                vf.aspect_ratio as f32, f32::from(vf.rot), vf.nx_min as f32, vf.ny_south as f32,
                vf.inv_span_nx as f32, vf.inv_span_ny as f32, vf.union_min_x as f32, vf.union_max_x as f32,
            ],
            volcano_union_y: [vf.union_min_y as f32, vf.union_max_y as f32],
            cell_pos: soa.cell_pos, cell_ground: soa.cell_ground, cell_climate: soa.cell_climate,
            cell_elev: soa.cell_elev, cell_land_mode, ground_cand_offsets, ground_cand_ids,
            tri_indices: tc.delaunay.triangles.clone(), grid_offsets, grid_tris, cell_grid_offsets, cell_grid_ids,
            volcano_count: volc.0, volcano_specs: volc.1, volcano_grid_offsets: volc.2, volcano_grid_indices: volc.3,
            escarpment_count: esc.0, escarpments: esc.1, escarpment_profiles: esc.2,
            escarpment_grid_offsets: esc.3, escarpment_grid_indices: esc.4,
        }
    }
}
