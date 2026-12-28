//! Deterministic off-map phantom halo blockers (`OpenEdgeGhosts`) along clipped dry map borders.
//!
//! In an unbounded world viewed through a rectangular map frame, settlements and rural sites just
//! outside the frame cast exclusion disks inward across the clipped cut line at irregular depths.
//! Without those off-map exclusion disks, greedy minimum-spacing placement inside any hard cutoff
//! wall leaves triangular pockets whose outer tips all lie on the exact straight cutoff line,
//! aligning towns and rural sites into an artificial ruler-straight column of beads.
//!
//! `OpenEdgeGhosts` places deterministic off-map blocker points ONLY outside clipped DRY
//! map-frame stretches (never outside ocean coastlines or on closed-boundary templates), turning
//! the near-border frontier into an organic, scalloped boundary matching an unclipped continuum.

use crate::core::{create_prng, derive_seed, haversine_meters, GeoBounds, MeshGraph, WorldCells, WorldState};
use std::f64::consts::PI;

const DEG_TO_RAD: f64 = PI / 180.0;

/// Off-map phantom blocker coordinates (`[lon, lat]`) along clipped dry map borders.
pub struct OpenEdgeGhosts {
    coords: Vec<[f64; 2]>,
    radius_m: f64,
}

impl OpenEdgeGhosts {
    /// Generates off-map phantom blockers along clipped dry stretches of all 4 frame sides at
    /// characteristic spacing `radius_m`. Returns an empty no-op halo when no dry cell touches the
    /// rectangular map frame.
    pub fn build(state: &WorldState, radius_m: f64, seed_tag: &str) -> Self {
        if radius_m <= 0.0 {
            return Self { coords: Vec::new(), radius_m: 0.0 };
        }
        let (mesh, cells, bounds) = (&state.mesh, &state.cells, &state.meta.bounds);
        let sides = collect_dry_frame_sides(mesh, cells, bounds);
        if sides.iter().all(|s| s.is_empty()) {
            return Self { coords: Vec::new(), radius_m };
        }
        let mut rng = create_prng(derive_seed(state.meta.world_seed as f64, seed_tag));
        let m_per_deg_lat = state.meta.planet_radius_meters * DEG_TO_RAD;
        let mut coords = Vec::new();
        for (side_idx, cells_on_side) in sides.iter().enumerate() {
            emit_side_ghosts(
                mesh,
                bounds,
                cells_on_side,
                side_idx,
                radius_m,
                m_per_deg_lat,
                &mut rng,
                &mut coords,
            );
        }
        Self { coords, radius_m }
    }

    /// True if cell `c` falls within `radius_scale * self.radius_m` of any off-map phantom blocker.
    #[inline]
    pub fn blocks_cell(&self, mesh: &MeshGraph, c: usize, radius_scale: f64, planet_radius_m: f64) -> bool {
        if self.coords.is_empty() || radius_scale <= 0.0 {
            return false;
        }
        self.blocks_lon_lat(
            mesh.cell_lon[c] as f64,
            mesh.cell_lat[c] as f64,
            radius_scale,
            planet_radius_m,
        )
    }

    /// True if `(lon, lat)` falls within `radius_scale * self.radius_m` of any off-map phantom blocker.
    #[inline]
    pub fn blocks_lon_lat(&self, lon: f64, lat: f64, radius_scale: f64, planet_radius_m: f64) -> bool {
        let min_dist = self.radius_m * radius_scale;
        if self.coords.is_empty() || min_dist <= 0.0 {
            return false;
        }
        let m_per_deg_lat = DEG_TO_RAD * planet_radius_m;
        for &[glon, glat] in &self.coords {
            if (lat - glat).abs() * m_per_deg_lat * 0.999 >= min_dist {
                continue;
            }
            if haversine_meters(lon, lat, glon, glat, planet_radius_m) < min_dist {
                return true;
            }
        }
        false
    }
}

/// Groups dry map-frame cells by the frame side(s) their vertices touch:
/// `[0 = West (min_lon), 1 = East (max_lon), 2 = South (min_lat), 3 = North (max_lat)]`.
fn collect_dry_frame_sides(mesh: &MeshGraph, cells: &WorldCells, bounds: &GeoBounds) -> [Vec<usize>; 4] {
    let n = mesh.cell_count as usize;
    let eps_lon = (bounds.max_lon - bounds.min_lon) * 1e-4;
    let eps_lat = (bounds.max_lat - bounds.min_lat) * 1e-4;
    let mut sides: [Vec<usize>; 4] = [Vec::new(), Vec::new(), Vec::new(), Vec::new()];

    for c in 0..n {
        if mesh.cell_boundary_flags[c] != 1
            || cells.waterbody_id[c] != -1
            || (cells.elevation_meters[c] as f64) < 0.0
        {
            continue;
        }
        let vs = mesh.cell_vertex_offsets[c] as usize;
        let ve = mesh.cell_vertex_offsets[c + 1] as usize;
        let mut hit = [false; 4];
        for vi in vs..ve {
            let vid = mesh.cell_vertex_ids[vi] as usize;
            let lon = mesh.vertex_lon[vid] as f64;
            let lat = mesh.vertex_lat[vid] as f64;
            if (lon - bounds.min_lon).abs() <= eps_lon {
                hit[0] = true;
            }
            if (bounds.max_lon - lon).abs() <= eps_lon {
                hit[1] = true;
            }
            if (lat - bounds.min_lat).abs() <= eps_lat {
                hit[2] = true;
            }
            if (bounds.max_lat - lat).abs() <= eps_lat {
                hit[3] = true;
            }
        }
        for s in 0..4 {
            if hit[s] {
                sides[s].push(c);
            }
        }
    }
    sides
}

/// Walks dry cells along one frame side and emits deterministically jittered off-map blockers
/// spaced by `~0.76 * radius_m` at outward depths `0.06..0.48 * radius_m` beyond the frame.
#[allow(clippy::too_many_arguments)]
fn emit_side_ghosts(
    mesh: &MeshGraph,
    bounds: &GeoBounds,
    cells_on_side: &[usize],
    side_idx: usize,
    radius_m: f64,
    m_per_deg_lat: f64,
    rng: &mut crate::core::Prng,
    out: &mut Vec<[f64; 2]>,
) {
    if cells_on_side.is_empty() {
        return;
    }
    let is_we = side_idx < 2;
    let mut ordered: Vec<(f64, usize)> = cells_on_side
        .iter()
        .map(|&c| (if is_we { mesh.cell_lat[c] as f64 } else { mesh.cell_lon[c] as f64 }, c))
        .collect();
    ordered.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));

    let step_m = radius_m * 0.76;
    let gap_reset_m = radius_m * 0.95;
    let mut last_pos_m = f64::NEG_INFINITY;
    let mut prev_cell_m = f64::NEG_INFINITY;

    for &(coord, c) in &ordered {
        let lat = mesh.cell_lat[c] as f64;
        let m_per_deg_lon = m_per_deg_lat * (lat * DEG_TO_RAD).cos().max(0.15);
        let along_m = if is_we { coord * m_per_deg_lat } else { coord * m_per_deg_lon };
        let new_run = !prev_cell_m.is_finite() || (along_m - prev_cell_m) > gap_reset_m;
        prev_cell_m = along_m;
        if !new_run && (along_m - last_pos_m) < step_m {
            continue;
        }
        last_pos_m = along_m;

        let jitter_along = (rng.next_unit() - 0.5) * 0.36 * radius_m;
        let d_out = (0.06 + rng.next_unit() * 0.42) * radius_m;
        let ghost = match side_idx {
            0 => [bounds.min_lon - d_out / m_per_deg_lon, coord + jitter_along / m_per_deg_lat],
            1 => [bounds.max_lon + d_out / m_per_deg_lon, coord + jitter_along / m_per_deg_lat],
            2 => [coord + jitter_along / m_per_deg_lon, bounds.min_lat - d_out / m_per_deg_lat],
            _ => [coord + jitter_along / m_per_deg_lon, bounds.max_lat + d_out / m_per_deg_lat],
        };
        out.push(ghost);
    }
}
