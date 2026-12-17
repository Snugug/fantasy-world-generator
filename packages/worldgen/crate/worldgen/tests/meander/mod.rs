//! River meander geometry: per-river metrics (`analyze`) and the world-wide invariants (`audit`).

pub mod analyze;
pub mod audit;
mod periodicity;
mod reversals;

use fmg_worldgen::core::{LandmassTemplate, WorldGenerationOverrides, WorldState};
use fmg_worldgen::gen::hydrology::generate_climate_and_hydrology::generate_climate_and_hydrology;
use fmg_worldgen::gen::spline::Point2D;
use fmg_worldgen::gen::topology::generate_topology::generate_topology;
use fmg_worldgen::gen::world::remap_world_geometry::initial_world_state;

pub fn build_world(seed: u32, template: LandmassTemplate, target_cell_count: u32) -> WorldState {
    let overrides = WorldGenerationOverrides {
        target_cell_count: Some(target_cell_count),
        template: Some(template),
        ..Default::default()
    };
    let mut state = initial_world_state(seed as f64, &overrides);
    generate_topology(&mut state);
    generate_climate_and_hydrology(&mut state);
    state
}

pub fn dist_m(state: &WorldState, a: Point2D, b: Point2D) -> f64 {
    let m_lat = state.meta.planet_radius_meters * std::f64::consts::PI / 180.0;
    let mid_lat = (a[1] + b[1]) * 0.5;
    let m_lon = m_lat * (mid_lat * std::f64::consts::PI / 180.0).cos().max(0.15);
    fmg_worldgen::math::len2((b[0] - a[0]) * m_lon, (b[1] - a[1]) * m_lat)
}

fn unpack_pts(coords: &[f32]) -> Vec<Point2D> {
    (0..coords.len() / 2)
        .map(|i| [coords[i * 2] as f64, coords[i * 2 + 1] as f64])
        .collect()
}

fn percentile(sorted: &[f64], p: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    let idx = ((sorted.len() - 1) as f64 * p.clamp(0.0, 1.0)).round() as usize;
    sorted[idx]
}

fn coeff_of_variation(vals: &[f64]) -> f64 {
    if vals.len() < 4 {
        return 0.0;
    }
    let mean = vals.iter().sum::<f64>() / vals.len() as f64;
    if mean.abs() < 1e-9 {
        return 0.0;
    }
    let var = vals.iter().map(|&v| (v - mean) * (v - mean)).sum::<f64>() / vals.len() as f64;
    var.sqrt() / mean
}
