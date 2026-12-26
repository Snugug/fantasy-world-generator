//! Construction of the coarse ocean clearance grid (see `ocean_clearance_of`).

use super::land_clearance_at::{clamp_floor, OceanClearance, OCEAN_CLEARANCE_GRID};
use crate::core::{MeshGraph, WorldState};
use crate::gen::road_graph::is_ocean_cell;

/// The box around every cell center: `(min_lon, max_lon, min_lat, max_lat)`.
fn cell_center_bounds(mesh: &MeshGraph) -> (f64, f64, f64, f64) {
    let n = mesh.cell_count as usize;
    let mut min_lon = f64::INFINITY;
    let mut max_lon = f64::NEG_INFINITY;
    let mut min_lat = f64::INFINITY;
    let mut max_lat = f64::NEG_INFINITY;
    for c in 0..n {
        let x = mesh.cell_lon[c] as f64;
        let y = mesh.cell_lat[c] as f64;
        if x < min_lon {
            min_lon = x;
        }
        if x > max_lon {
            max_lon = x;
        }
        if y < min_lat {
            min_lat = y;
        }
        if y > max_lat {
            max_lat = y;
        }
    }
    (min_lon, max_lon, min_lat, max_lat)
}

/// The non-ocean cells of each grid square, and the squares' distance in rings from land.
struct LandSquares {
    /// 0 for a square holding a non-ocean cell center, else rings from the nearest such square
    /// (-1 until reached).
    rings: Vec<i32>,
    /// The squares holding a non-ocean cell center.
    frontier: Vec<usize>,
    land_offsets: Vec<u32>,
    land_cells: Vec<u32>,
}

impl LandSquares {
    /// Sorts the non-ocean cells into the squares of the grid starting at (min_lon, min_lat).
    fn collect(state: &WorldState, min_lon: f64, min_lat: f64, inv_step_lon: f64, inv_step_lat: f64) -> Self {
        let mesh = &state.mesh;
        let n = mesh.cell_count as usize;
        let size = OCEAN_CLEARANCE_GRID;
        let mut rings = vec![-1i32; size * size];
        let mut frontier: Vec<usize> = Vec::new();
        let mut square_of = vec![-1i64; n];
        let mut land_offsets = vec![0u32; size * size + 1];
        for c in 0..n {
            if is_ocean_cell(state, c) {
                continue;
            }
            let bx = clamp_floor((mesh.cell_lon[c] as f64 - min_lon) * inv_step_lon, size) as usize;
            let by = clamp_floor((mesh.cell_lat[c] as f64 - min_lat) * inv_step_lat, size) as usize;
            square_of[c] = (by * size + bx) as i64;
            land_offsets[by * size + bx + 1] += 1;
            if rings[by * size + bx] != 0 {
                rings[by * size + bx] = 0;
                frontier.push(by * size + bx);
            }
        }
        for b in 0..size * size {
            land_offsets[b + 1] += land_offsets[b];
        }
        let mut land_cells = vec![0u32; land_offsets[size * size] as usize];
        {
            let mut cursor = land_offsets.clone();
            for (c, &square) in square_of.iter().enumerate().take(n) {
                if square >= 0 {
                    let sq = square as usize;
                    land_cells[cursor[sq] as usize] = c as u32;
                    cursor[sq] += 1;
                }
            }
        }
        Self { rings, frontier, land_offsets, land_cells }
    }

    /// Numbers every other square by its distance in rings (8-neighbour steps) from land.
    fn spread_rings(&mut self) {
        let size = OCEAN_CLEARANCE_GRID;
        let mut frontier = std::mem::take(&mut self.frontier);
        let mut ring = 1;
        while !frontier.is_empty() {
            let mut next: Vec<usize> = Vec::new();
            for &b in &frontier {
                let bx = (b % size) as i64;
                let by = ((b - b % size) / size) as i64;
                for dy in -1..=1i64 {
                    for dx in -1..=1i64 {
                        let x = bx + dx;
                        let y = by + dy;
                        if x < 0 || y < 0 || x >= size as i64 || y >= size as i64 {
                            continue;
                        }
                        let idx = (y as usize) * size + x as usize;
                        if self.rings[idx] != -1 {
                            continue;
                        }
                        self.rings[idx] = ring;
                        next.push(idx);
                    }
                }
            }
            frontier = next;
            ring += 1;
        }
    }
}

/// Builds the grid saying how far every point of a square is, at least, from non-ocean cells.
pub(super) fn build_ocean_clearance(state: &WorldState) -> OceanClearance {
    let size = OCEAN_CLEARANCE_GRID;
    let (min_lon, max_lon, min_lat, max_lat) = cell_center_bounds(&state.mesh);
    let step_lon = f64::max(1e-6, max_lon - min_lon) / size as f64;
    let step_lat = f64::max(1e-6, max_lat - min_lat) / size as f64;
    let inv_step_lon = 1.0 / step_lon;
    let inv_step_lat = 1.0 / step_lat;
    let mut squares = LandSquares::collect(state, min_lon, min_lat, inv_step_lon, inv_step_lat);
    squares.spread_rings();
    let step = f64::min(step_lon, step_lat);
    let clear_deg: Vec<f32> = squares.rings.iter().map(|&r| if r < 0 { 1e9 } else { ((r - 2).max(0) as f64 * step) as f32 }).collect();
    OceanClearance {
        min_lon,
        min_lat,
        inv_step_lon,
        inv_step_lat,
        size,
        clear_deg,
        step_deg: step,
        land_offsets: squares.land_offsets,
        land_cells: squares.land_cells,
    }
}
