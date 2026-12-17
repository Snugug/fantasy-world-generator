//! The Wave 2A audits (WS-5 routes, WS-6 cities, WS-7 rural sites) and their metric helpers.

pub mod ws5;
pub mod ws6;
pub mod ws7;

use fmg_worldgen::core::WorldState;
use fmg_worldgen::gen::city::geom_helpers::dist_point_to_segment_sq;
use std::f64::consts::PI;

pub fn dist_m(state: &WorldState, a: [f64; 2], b: [f64; 2]) -> f64 {
    let m_lat = state.meta.planet_radius_meters * PI / 180.0;
    let mid_lat = (a[1] + b[1]) * 0.5;
    let m_lon = m_lat * (mid_lat * PI / 180.0).cos().max(0.15);
    fmg_worldgen::math::len2((b[0] - a[0]) * m_lon, (b[1] - a[1]) * m_lat)
}

pub fn min_dist_to_ring_edges_m(state: &WorldState, lon: f64, lat: f64, ring: &[[f64; 2]]) -> f64 {
    let m_lat = state.meta.planet_radius_meters * PI / 180.0;
    let m_lon = m_lat * (lat * PI / 180.0).cos().max(0.15);
    let mut best = f64::INFINITY;
    let n = ring.len();
    for i in 0..n {
        let a = ring[i];
        let b = ring[(i + 1) % n];
        let ax = (a[0] - lon) * m_lon;
        let ay = (a[1] - lat) * m_lat;
        let bx = (b[0] - lon) * m_lon;
        let by = (b[1] - lat) * m_lat;
        let d = dist_point_to_segment_sq(0.0, 0.0, ax, ay, bx, by).sqrt();
        if d < best {
            best = d;
        }
    }
    best
}

/// Even-odd point-in-ring test for a flat `[lon0, lat0, lon1, lat1, ...]` ring.
pub fn point_in_flat_ring(x: f64, y: f64, ring: &[f32]) -> bool {
    let n = ring.len() / 2;
    let mut inside = false;
    let mut j = n.wrapping_sub(1);
    for i in 0..n {
        let (xi, yi, xj, yj) = (ring[i * 2] as f64, ring[i * 2 + 1] as f64, ring[j * 2] as f64, ring[j * 2 + 1] as f64);
        if (yi > y) != (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi {
            inside = !inside;
        }
        j = i;
    }
    n >= 3 && inside
}
