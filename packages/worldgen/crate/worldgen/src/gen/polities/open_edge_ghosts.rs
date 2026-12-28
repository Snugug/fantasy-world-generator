//! Deterministic 2D continuum off-map phantom halo blockers (`OpenEdgeGhosts`) along clipped dry
//! map borders.
//!
//! In an unbounded 2D world viewed through a rectangular map frame, settlements and rural sites
//! just outside clipped dry edges sit at the same 2D spatial density `1 / d_nn^2` as the interior
//! and cast exclusion disks of the exact same `spacing` inward across the cut line. Placing a
//! jittered 2D off-map continuation of cell size `d_nn` outside ONLY clipped DRY frame stretches
//! (never outside ocean coastlines or on closed-boundary templates) gives near-edge candidates the
//! exact same 360-degree packing competition as interior candidates — eliminating both edge
//! pile-ups AND displaced inner-ring wave crests without carving an artificial empty moat.

use super::open_edge::map_area_sq_meters;
use crate::core::{create_prng, derive_seed, haversine_meters, GeoBounds, MeshGraph, WorldCells, WorldState};
use std::f64::consts::PI;

const DEG_TO_RAD: f64 = PI / 180.0;

/// Off-map 2D continuum phantom blocker coordinates (`[lon, lat]`) outside clipped dry borders.
pub struct OpenEdgeGhosts {
    coords: Vec<[f64; 2]>,
}

impl OpenEdgeGhosts {
    /// Returns an empty zero-allocation ghost set for closed-boundary maps.
    #[inline]
    pub const fn empty() -> Self {
        Self { coords: Vec::new() }
    }

    /// Generates a 2D jittered off-map continuation at characteristic 2D spacing `d_nn_m` outside
    /// every clipped dry stretch of the 4 map-frame sides and dry corner quadrants, shifting the
    /// continuum seam inward by `inset_frac * cell_span` (capped at `0.35 * d_nn_m`) so placements
    /// excluded from row-0 clipped boundary cells face seamless 360-degree continuum competition.
    pub fn build_with_inset(state: &WorldState, d_nn_m: f64, inset_frac: f64, seed_tag: &str) -> Self {
        if d_nn_m <= 0.0 {
            return Self { coords: Vec::new() };
        }
        let (mesh, cells, bounds) = (&state.mesh, &state.cells, &state.meta.bounds);
        let (sides, dry_corners) = collect_dry_frame_sides(mesh, cells, bounds);
        if sides.iter().all(|s| s.is_empty()) {
            return Self { coords: Vec::new() };
        }
        let mut rng = create_prng(derive_seed(state.meta.world_seed as f64, seed_tag));
        let m_per_deg_lat = state.meta.planet_radius_meters * DEG_TO_RAD;
        let cell_span_m = (map_area_sq_meters(state) / (mesh.cell_count as f64).max(1.0)).sqrt();
        let row0_inset_m = (cell_span_m * inset_frac.max(0.0)).min(d_nn_m * 0.35);
        let mut coords = Vec::new();
        for (side_idx, cells_on_side) in sides.iter().enumerate() {
            emit_side_continuum_ghosts(
                mesh,
                bounds,
                cells_on_side,
                side_idx,
                d_nn_m,
                row0_inset_m,
                m_per_deg_lat,
                &mut rng,
                &mut coords,
            );
        }
        emit_corner_continuum_ghosts(bounds, dry_corners, d_nn_m, row0_inset_m, m_per_deg_lat, &mut rng, &mut coords);
        Self { coords }
    }

    /// True if cell `c` falls within `min_dist_m` of any off-map phantom blocker.
    #[inline]
    pub fn blocks_cell(&self, mesh: &MeshGraph, c: usize, min_dist_m: f64, planet_radius_m: f64) -> bool {
        if self.coords.is_empty() || min_dist_m <= 0.0 {
            return false;
        }
        self.blocks_lon_lat(
            mesh.cell_lon[c] as f64,
            mesh.cell_lat[c] as f64,
            min_dist_m,
            planet_radius_m,
        )
    }

    /// True if `(lon, lat)` falls within `min_dist_m` of any off-map phantom blocker.
    #[inline]
    pub fn blocks_lon_lat(&self, lon: f64, lat: f64, min_dist_m: f64, planet_radius_m: f64) -> bool {
        if self.coords.is_empty() || min_dist_m <= 0.0 {
            return false;
        }
        let m_per_deg_lat = DEG_TO_RAD * planet_radius_m;
        for &[glon, glat] in &self.coords {
            if (lat - glat).abs() * m_per_deg_lat * 0.999 >= min_dist_m {
                continue;
            }
            if haversine_meters(lon, lat, glon, glat, planet_radius_m) < min_dist_m {
                return true;
            }
        }
        false
    }
}

/// Groups dry map-frame cells by the frame side(s) their vertices touch:
/// `[0 = West (min_lon), 1 = East (max_lon), 2 = South (min_lat), 3 = North (max_lat)]`,
/// plus `[SW, NW, SE, NE]` flags indicating corners where two dry clipped borders meet.
fn collect_dry_frame_sides(mesh: &MeshGraph, cells: &WorldCells, bounds: &GeoBounds) -> ([Vec<usize>; 4], [bool; 4]) {
    let n = mesh.cell_count as usize;
    let eps_lon = (bounds.max_lon - bounds.min_lon) * 1e-4;
    let eps_lat = (bounds.max_lat - bounds.min_lat) * 1e-4;
    let mut sides: [Vec<usize>; 4] = [Vec::new(), Vec::new(), Vec::new(), Vec::new()];
    let mut dry_corners = [false; 4];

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
        if hit[0] && hit[2] { dry_corners[0] = true; }
        if hit[0] && hit[3] { dry_corners[1] = true; }
        if hit[1] && hit[2] { dry_corners[2] = true; }
        if hit[1] && hit[3] { dry_corners[3] = true; }
    }
    (sides, dry_corners)
}

/// Walks dry stretches along one frame side at step `d_nn_m` and emits one jittered continuum
/// ghost per `d_nn_m x d_nn_m` cell starting right across the effective row-0 seam
/// (`d_out in [0.05, 0.95] * d_nn_m - row0_inset_m`), matching interior 2D density `1 / d_nn_m^2`
/// with zero empty row-0 moat and zero hard-wall crystallization.
#[allow(clippy::too_many_arguments)]
fn emit_side_continuum_ghosts(
    mesh: &MeshGraph,
    bounds: &GeoBounds,
    cells_on_side: &[usize],
    side_idx: usize,
    d_nn_m: f64,
    row0_inset_m: f64,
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

    let step_m = d_nn_m;
    let gap_reset_m = d_nn_m * 1.15;
    let mut next_emit_m = f64::NEG_INFINITY;
    let mut prev_cell_m = f64::NEG_INFINITY;

    for &(coord, c) in &ordered {
        let lat = mesh.cell_lat[c] as f64;
        let m_per_deg_lon = m_per_deg_lat * (lat * DEG_TO_RAD).cos().max(0.15);
        let along_m = if is_we { coord * m_per_deg_lat } else { coord * m_per_deg_lon };
        let new_run = !prev_cell_m.is_finite() || (along_m - prev_cell_m) > gap_reset_m;
        prev_cell_m = along_m;
        if new_run {
            next_emit_m = along_m + rng.next_unit() * step_m;
        }
        if along_m < next_emit_m {
            continue;
        }
        next_emit_m = along_m + step_m;

        let jitter_along = (rng.next_unit() - 0.5) * 0.84 * d_nn_m;
        let d_out = (0.05 + rng.next_unit() * 0.90) * d_nn_m - row0_inset_m;
        let ghost = match side_idx {
            0 => [bounds.min_lon - d_out / m_per_deg_lon, coord + jitter_along / m_per_deg_lat],
            1 => [bounds.max_lon + d_out / m_per_deg_lon, coord + jitter_along / m_per_deg_lat],
            2 => [coord + jitter_along / m_per_deg_lon, bounds.min_lat - d_out / m_per_deg_lat],
            _ => [coord + jitter_along / m_per_deg_lon, bounds.max_lat + d_out / m_per_deg_lat],
        };
        out.push(ghost);
    }
}

/// Emits one jittered continuum ghost in each dry corner quadrant `[SW, NW, SE, NE]` so corners
/// share the exact same 360-degree isotropic neighbor density as edges and interior.
fn emit_corner_continuum_ghosts(
    bounds: &GeoBounds,
    dry_corners: [bool; 4],
    d_nn_m: f64,
    row0_inset_m: f64,
    m_per_deg_lat: f64,
    rng: &mut crate::core::Prng,
    out: &mut Vec<[f64; 2]>,
) {
    let specs: [(bool, f64, f64, f64, f64); 4] = [
        (dry_corners[0], bounds.min_lon, -1.0, bounds.min_lat, -1.0),
        (dry_corners[1], bounds.min_lon, -1.0, bounds.max_lat, 1.0),
        (dry_corners[2], bounds.max_lon, 1.0, bounds.min_lat, -1.0),
        (dry_corners[3], bounds.max_lon, 1.0, bounds.max_lat, 1.0),
    ];
    for (active, clon, sx, clat, sy) in specs {
        if !active {
            continue;
        }
        let m_per_deg_lon = m_per_deg_lat * (clat * DEG_TO_RAD).cos().max(0.15);
        let d_we = (0.05 + rng.next_unit() * 0.90) * d_nn_m - row0_inset_m;
        let d_ns = (0.05 + rng.next_unit() * 0.90) * d_nn_m - row0_inset_m;
        out.push([clon + sx * d_we / m_per_deg_lon, clat + sy * d_ns / m_per_deg_lat]);
    }
}
