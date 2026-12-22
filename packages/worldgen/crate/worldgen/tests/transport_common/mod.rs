//! World building and geometry helpers shared by the Wave 2A and Wave 4B transport invariant suites.

use fmg_worldgen::core::{dequantize_city_meters, LandmassTemplate, WorldState};
use fmg_worldgen::gen::city::geom_helpers::dist_point_to_segment_sq;
use fmg_worldgen::pipeline::{generate_world, GenerateWorldParams};
use std::f64::consts::PI;

pub fn build_full_world(seed: u32, template: LandmassTemplate, target_cell_count: u32) -> WorldState {
    let params = GenerateWorldParams {
        world_seed: seed,
        target_cell_count: Some(target_cell_count),
        template: Some(template),
        aspect_preset: None,
        format_id: None,
        orientation: None,
        landmass_orientation: None,
        rotation_quarter_turns: None,
        map_width_km: None,
        climate_band: None,
        temperature_offset_c: None,
        bounds: None,
        polity_count: None,
        settlement_count: None,
        world_tone: None,
        transport_tech: None,
        sea_level_offset_meters: None,
        rainfall_multiplier: None,
    };
    generate_world(&params, &mut |_, _| {})
}

pub fn decode_meter_pts(q: &[i16]) -> Vec<[f64; 2]> {
    let n = q.len() >> 1;
    (0..n)
        .map(|i| [dequantize_city_meters(q[i * 2] as f64), dequantize_city_meters(q[i * 2 + 1] as f64)])
        .collect()
}

pub fn ring_centroid(pts: &[[f64; 2]]) -> [f64; 2] {
    if pts.is_empty() {
        return [0.0, 0.0];
    }
    let (mut sx, mut sy) = (0.0, 0.0);
    for p in pts {
        sx += p[0];
        sy += p[1];
    }
    [sx / pts.len() as f64, sy / pts.len() as f64]
}

/// The nearest distance from any of `pts` to any segment of `lines` (infinite when there is none).
pub fn min_dist_to_lines(pts: &[[f64; 2]], lines: &[Vec<[f64; 2]>]) -> f64 {
    let mut best_d = f64::INFINITY;
    for v in pts {
        for road in lines {
            for w in road.windows(2) {
                let d = dist_point_to_segment_sq(v[0], v[1], w[0][0], w[0][1], w[1][0], w[1][1]).sqrt();
                if d < best_d {
                    best_d = d;
                }
            }
        }
    }
    best_d
}

/// A route's flat `[lon0, lat0, lon1, lat1, ...]` coordinates as points.
pub fn route_points(coordinates: &[f32]) -> Vec<[f64; 2]> {
    let n = coordinates.len() >> 1;
    (0..n).map(|i| [coordinates[i * 2] as f64, coordinates[i * 2 + 1] as f64]).collect()
}

pub fn turn_deg_lonlat(a: [f64; 2], b: [f64; 2], c: [f64; 2]) -> f64 {
    let cos_lat = (b[1] * PI / 180.0).cos().max(0.15);
    let v1x = (b[0] - a[0]) * cos_lat;
    let v1y = b[1] - a[1];
    let v2x = (c[0] - b[0]) * cos_lat;
    let v2y = c[1] - b[1];
    let l1 = fmg_worldgen::math::len2(v1x, v1y);
    let l2 = fmg_worldgen::math::len2(v2x, v2y);
    if l1 < 1e-9 || l2 < 1e-9 {
        return 0.0;
    }
    (((v1x * v2x + v1y * v2y) / (l1 * l2)).clamp(-1.0, 1.0)).acos().to_degrees()
}

pub fn segs_cross_2d(a: [f64; 2], b: [f64; 2], c: [f64; 2], d: [f64; 2]) -> bool {
    let o = |p: [f64; 2], q: [f64; 2], r: [f64; 2]| (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    let o1 = o(a, b, c);
    let o2 = o(a, b, d);
    let o3 = o(c, d, a);
    let o4 = o(c, d, b);
    ((o1 > 0.0 && o2 < 0.0) || (o1 < 0.0 && o2 > 0.0)) && ((o3 > 0.0 && o4 < 0.0) || (o3 < 0.0 && o4 > 0.0))
}

/// Whether a polyline crosses itself (segments at least two apart): the Sea / River-to-Sea check.
pub fn self_crosses(pts: &[[f64; 2]]) -> bool {
    let n = pts.len();
    for i in 0..n.saturating_sub(3) {
        for j in (i + 2)..n - 1 {
            if segs_cross_2d(pts[i], pts[i + 1], pts[j], pts[j + 1]) {
                return true;
            }
        }
    }
    false
}
