//! Micro-relief elevation and Priority-Flood tie-breaking field evaluation.

use crate::core::{MeshGraph, WorldCells, WorldMeta};
use crate::gen::noise::Noise2D;
use fmg_js::max;

/// Computed micro-relief working elevations, normalized cell coordinates, and tie-breakers.
pub struct MicroReliefFields {
    pub work_elev: Vec<f64>,
    pub norm_x: Vec<f32>,
    pub norm_y: Vec<f32>,
    pub ties: Vec<f64>,
}

/// Evaluates per-cell normalized coordinates, 0..0.35m 2D FBM micro-relief, and
/// deterministic Priority-Flood tie-breakers in coarse 2048-cell chunks.
pub fn compute_micro_relief_fields(
    meta: &WorldMeta,
    mesh: &MeshGraph,
    cells: &WorldCells,
    relief_noise: &Noise2D,
) -> MicroReliefFields {
    let n = mesh.cell_count as usize;
    let b = &meta.bounds;
    let span_lon = max(1e-6, b.max_lon - b.min_lon);
    let span_lat = max(1e-6, b.max_lat - b.min_lat);
    let cell_lon: &[f32] = &mesh.cell_lon;
    let cell_lat: &[f32] = &mesh.cell_lat;
    let wb: &[i32] = &cells.waterbody_id;
    let elev_m: &[f32] = &cells.elevation_meters;

    let mut work_elev = vec![0f64; n];
    let mut norm_x = vec![0f32; n];
    let mut norm_y = vec![0f32; n];
    let mut ties = vec![0f64; n];

    for c in 0..n {
        let nx = (cell_lon[c] as f64 - b.min_lon) / span_lon;
        let ny = (cell_lat[c] as f64 - b.min_lat) / span_lat;
        let nxf = nx as f32;
        let nyf = ny as f32;
        norm_x[c] = nxf;
        norm_y[c] = nyf;
        work_elev[c] = if wb[c] == 0 {
            elev_m[c] as f64
        } else {
            let fbm_tie = (relief_noise.fbm(nx * 3.4 + 2.1, ny * 3.4 - 1.7, 3) * 0.5 + 0.5) * 0.35;
            elev_m[c] as f64 + fbm_tie
        };
        ties[c] = (relief_noise.fbm(nxf as f64 * 4.7 - 3.1, nyf as f64 * 4.7 + 2.9, 2) + 1.0) * 1e-4;
    }

    MicroReliefFields { work_elev, norm_x, norm_y, ties }
}
