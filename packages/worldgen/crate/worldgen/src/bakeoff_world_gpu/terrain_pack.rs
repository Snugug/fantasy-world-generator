//! Packing helpers for `WorldTerrainGpuTables`: SoA cell arrays, full-world CSR
//! `GroundCandidateIds`, and 64×64 CSR lookup grids for triangles, real cells, volcanoes,
//! and waterfall escarpments.

use super::terrain_tables::{
    ESCARPMENT_HEADER_FLOATS, ESCARPMENT_PROFILE_STRIDE, TERRAIN_GPU_GRID_DIM, VOLCANO_SPEC_FLOATS,
};
use crate::core::terrain_surface::ground_candidate_ids::IdBuildScratch;
use crate::core::terrain_surface::ground_candidates_of::GroundInputs;
use crate::core::{VolcanoKind, WorldState};
use crate::terrain_tile::TerrainTileCache;

const GRID_CELLS: usize = TERRAIN_GPU_GRID_DIM * TERRAIN_GPU_GRID_DIM;

#[inline]
fn clamp_bin(v: f64) -> usize {
    (v.floor() as isize).clamp(0, (TERRAIN_GPU_GRID_DIM - 1) as isize) as usize
}

/// Builds a 64×64 CSR spatial grid over `bounds = [min_lon, min_lat, max_lon, max_lat]` from
/// `len` items whose geographic AABBs `[min_lon, min_lat, max_lon, max_lat]` are given by `bbox_of`.
pub(super) fn build_geo_csr_grid(
    len: usize,
    bounds: [f64; 4],
    mut bbox_of: impl FnMut(usize) -> [f64; 4],
) -> (Vec<u32>, Vec<u32>) {
    let inv_x = TERRAIN_GPU_GRID_DIM as f64 / (bounds[2] - bounds[0]).max(1e-6);
    let inv_y = TERRAIN_GPU_GRID_DIM as f64 / (bounds[3] - bounds[1]).max(1e-6);
    let mut ranges = Vec::with_capacity(len);
    let mut counts = vec![0u32; GRID_CELLS];
    for i in 0..len {
        let b = bbox_of(i);
        let x0 = clamp_bin((b[0] - bounds[0]) * inv_x);
        let x1 = clamp_bin((b[2] - bounds[0]) * inv_x);
        let y0 = clamp_bin((b[1] - bounds[1]) * inv_y);
        let y1 = clamp_bin((b[3] - bounds[1]) * inv_y);
        for gy in y0..=y1 {
            let row = gy * TERRAIN_GPU_GRID_DIM;
            for gx in x0..=x1 {
                counts[row + gx] += 1;
            }
        }
        ranges.push([x0 as u16, x1 as u16, y0 as u16, y1 as u16]);
    }
    let mut offsets = vec![0u32; GRID_CELLS + 1];
    for c in 0..GRID_CELLS {
        offsets[c + 1] = offsets[c] + counts[c];
    }
    let mut cursor = offsets[..GRID_CELLS].to_vec();
    let mut indices = vec![0u32; offsets[GRID_CELLS] as usize];
    for (i, &[x0, x1, y0, y1]) in ranges.iter().enumerate() {
        for gy in y0 as usize..=y1 as usize {
            let row = gy * TERRAIN_GPU_GRID_DIM;
            for gx in x0 as usize..=x1 as usize {
                let slot = row + gx;
                indices[cursor[slot] as usize] = i as u32;
                cursor[slot] += 1;
            }
        }
    }
    (offsets, indices)
}

/// Packed SoA cell arrays + full triangulation bounding box.
pub(super) struct PackedCellSoa {
    pub tri_grid_bounds: [f64; 4],
    pub cell_pos: Vec<f32>,
    pub cell_ground: Vec<f32>,
    pub cell_climate: Vec<f32>,
    pub cell_elev: Vec<f32>,
}

pub(super) fn pack_cell_soa(tc: &TerrainTileCache) -> PackedCellSoa {
    let total = tc.pts.len() / 2;
    let real_n = tc.real_cell_count;
    let mut cell_pos = Vec::with_capacity(total * 2);
    let mut cell_ground = Vec::with_capacity(total * 4);
    let mut cell_climate = Vec::with_capacity(total * 4);
    let mut cell_elev = Vec::with_capacity(total);
    let (mut min_lon, mut min_lat, mut max_lon, mut max_lat) =
        (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);

    for i in 0..total {
        let lon = tc.pts[i * 2];
        let lat = tc.pts[i * 2 + 1];
        min_lon = min_lon.min(lon);
        min_lat = min_lat.min(lat);
        max_lon = max_lon.max(lon);
        max_lat = max_lat.max(lat);
        let base_elev = if i < real_n { tc.base_elev[i] } else { tc.elev[i] };
        let reach = if i < real_n { tc.ground.reach[i] } else { 0.0 };
        let is_land = if tc.elev[i] >= 0.0 { 1.0_f32 } else { 0.0_f32 };
        let min_hd2 = if i < real_n { tc.min_half_dist_sq[i] as f32 } else { 0.0 };
        cell_pos.extend_from_slice(&[lon as f32, lat as f32]);
        cell_ground.extend_from_slice(&[base_elev, tc.grad_lon[i], tc.grad_lat[i], reach]);
        cell_climate.extend_from_slice(&[tc.precip[i], tc.temp[i], is_land, min_hd2]);
        cell_elev.push(tc.elev[i]);
    }
    PackedCellSoa {
        tri_grid_bounds: [min_lon, min_lat, max_lon, max_lat],
        cell_pos,
        cell_ground,
        cell_climate,
        cell_elev,
    }
}

/// Pre-builds `GroundCandidateIds` for ALL `real_cell_count` cells in parallel and packs them into
/// flat GPU-ready CSR arrays `(ground_cand_offsets, ground_cand_ids, cell_land_mode)`.
pub(super) fn pack_ground_candidates_csr(state: &WorldState, tc: &TerrainTileCache) -> (Vec<u32>, Vec<u32>, Vec<u32>) {
    let inputs = GroundInputs { state, field: &tc.ground, elev: &tc.base_elev };
    tc.cand_ids.build_wanted(inputs, |_| true);
    let real_n = tc.real_cell_count;
    let mut offsets = Vec::with_capacity(real_n + 1);
    let mut ids = Vec::with_capacity(real_n * 38);
    let mut land_modes = Vec::with_capacity(real_n);
    let mut scratch = IdBuildScratch::default();
    offsets.push(0);
    for c in 0..real_n {
        let (c_ids, mode) = tc.cand_ids.of(inputs, c, &mut scratch);
        ids.extend_from_slice(c_ids);
        offsets.push(ids.len() as u32);
        land_modes.push(u32::from(mode));
    }
    (offsets, ids, land_modes)
}

pub(super) fn pack_volcanoes_and_grid(
    tc: &TerrainTileCache,
    bounds: [f64; 4],
) -> (u32, Vec<f32>, Vec<u32>, Vec<u32>) {
    let specs = &tc.volcano_relief.specs;
    let mut packed = Vec::with_capacity(specs.len() * VOLCANO_SPEC_FLOATS);
    for s in specs {
        let kind_f = match s.kind {
            VolcanoKind::Stratovolcano => 0.0_f32,
            VolcanoKind::Caldera => 1.0_f32,
            VolcanoKind::Shield => 2.0_f32,
            VolcanoKind::RiftFissure => 3.0_f32,
        };
        packed.extend_from_slice(&[
            s.cx as f32, s.cy as f32, s.outer_radius as f32, kind_f,
            s.base_radius as f32, s.inner_radius as f32, s.rim_height_meters as f32, s.depression_depth_meters as f32,
            s.aspect as f32, s.cos_rot as f32, s.sin_rot as f32, s.wobble_phase2 as f32,
            s.wobble_phase3 as f32, s.wobble_phase5 as f32, s.barranco_count as f32, s.barranco_phase as f32,
            s.barranco_amp as f32, if s.has_breach { 1.0 } else { 0.0 }, s.breach_angle as f32, s.breach_depth_frac as f32,
            if s.dome_enabled { 1.0 } else { 0.0 }, s.dome_off_x as f32, s.dome_off_y as f32, s.dome_radius as f32,
            s.dome_height_meters as f32, f32::from(s.para_count), s.para1_x as f32, s.para1_y as f32,
            s.para1_r as f32, s.para1_h as f32, s.para2_x as f32, s.para2_y as f32,
            s.para2_r as f32, s.para2_h as f32, f32::from(s.arm_count), s.arm_angle1 as f32,
            s.arm_angle2 as f32, s.curve_amp as f32, s.vent_count as f32, 0.0,
        ]);
    }
    let (grid_offsets, grid_indices) = build_geo_csr_grid(specs.len(), bounds, |i| {
        let s = &specs[i];
        [s.min_lon, s.min_lat, s.max_lon, s.max_lat]
    });
    (specs.len() as u32, packed, grid_offsets, grid_indices)
}

pub(super) fn pack_escarpments_and_grid(
    state: &WorldState,
    tc: &TerrainTileCache,
    bounds: [f64; 4],
) -> (u32, Vec<f32>, Vec<f32>, Vec<u32>, Vec<u32>) {
    let active: Vec<_> = tc.escarpments(state).iter().filter(|e| e.active).collect();
    let mut headers = Vec::with_capacity(active.len() * ESCARPMENT_HEADER_FLOATS);
    let mut profiles = Vec::with_capacity(active.len() * ESCARPMENT_PROFILE_STRIDE);
    for e in &active {
        headers.extend_from_slice(&[
            e.lon as f32, e.lat as f32, e.m_per_deg_lon as f32, e.m_per_deg_lat as f32,
            e.fx as f32, e.fy as f32, e.px as f32, e.py as f32,
            e.cliff_half_len_m as f32, e.long_env_m as f32, e.span_m as f32, e.lat_half_w as f32,
            e.u_cliff as f32, e.lip_curve_m as f32, e.h_lip as f32, e.a_cliff as f32,
            e.a_tail as f32, e.a_up as f32, e.a_down as f32, e.a_mid as f32,
        ]);
        profiles.extend_from_slice(&e.base_profile);
        profiles.extend_from_slice(&[0.0, 0.0, 0.0]);
    }
    let (grid_offsets, grid_indices) = build_geo_csr_grid(active.len(), bounds, |i| {
        let e = active[i];
        [e.min_lon, e.min_lat, e.max_lon, e.max_lat]
    });
    (active.len() as u32, headers, profiles, grid_offsets, grid_indices)
}
