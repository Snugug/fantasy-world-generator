//! Geometry primitives for spatial hit-testing (point-in-ring, quantized city polygons,
//! segment distance, building bounding boxes, and haversine polyline length).

use super::bbox_index::{IndexedItem, StaticBBoxIndex};
use crate::core::{deg_to_rad, RealizedSettlementGeometry, CITY_METER_SCALE};
use crate::jsb::Int16Array;

#[inline]
pub fn point_to_segment_dist_sq(px: f64, py: f64, ax: f64, ay: f64, bx: f64, by: f64) -> f64 {
    let dx = bx - ax;
    let dy = by - ay;
    let len_sq = dx * dx + dy * dy;
    if len_sq < 1e-12 {
        return (px - ax) * (px - ax) + (py - ay) * (py - ay);
    }
    let t = (((px - ax) * dx + (py - ay) * dy) / len_sq).clamp(0.0, 1.0);
    let cx = ax + t * dx;
    let cy = ay + t * dy;
    (px - cx) * (px - cx) + (py - cy) * (py - cy)
}

#[inline]
pub fn point_in_ring(px: f64, py: f64, ring: &[[f64; 2]]) -> bool {
    let n = ring.len();
    if n < 3 {
        return false;
    }
    let mut inside = false;
    let mut j = n - 1;
    for i in 0..n {
        let (xi, yi) = (ring[i][0], ring[i][1]);
        let (xj, yj) = (ring[j][0], ring[j][1]);
        if (yi > py) != (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi {
            inside = !inside;
        }
        j = i;
    }
    inside
}

#[inline]
pub fn point_in_flat_ring(px: f64, py: f64, flat: &[f32]) -> bool {
    let n = flat.len() >> 1;
    if n < 3 {
        return false;
    }
    let mut inside = false;
    let mut j = n - 1;
    for i in 0..n {
        let (xi, yi) = (flat[i * 2] as f64, flat[i * 2 + 1] as f64);
        let (xj, yj) = (flat[j * 2] as f64, flat[j * 2 + 1] as f64);
        if (yi > py) != (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi {
            inside = !inside;
        }
        j = i;
    }
    inside
}

#[inline]
pub fn point_in_polygon_rings(px: f64, py: f64, rings: &[Vec<[f64; 2]>]) -> bool {
    if rings.is_empty() || !point_in_ring(px, py, &rings[0]) {
        return false;
    }
    for hole in &rings[1..] {
        if point_in_ring(px, py, hole) {
            return false;
        }
    }
    true
}

#[inline]
pub fn point_in_quantized_ring(x_m: f64, y_m: f64, ring: &[i16]) -> bool {
    let n = ring.len() >> 1;
    if n < 3 {
        return false;
    }
    let px = x_m * CITY_METER_SCALE;
    let py = y_m * CITY_METER_SCALE;
    let mut inside = false;
    let mut j = n - 1;
    for i in 0..n {
        let (xi, yi) = (ring[i * 2] as f64, ring[i * 2 + 1] as f64);
        let (xj, yj) = (ring[j * 2] as f64, ring[j * 2 + 1] as f64);
        if (yi > py) != (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi {
            inside = !inside;
        }
        j = i;
    }
    inside
}

#[inline]
pub fn point_in_quantized_polygon(
    x_m: f64,
    y_m: f64,
    ring: &[i16],
    holes: Option<&[Int16Array]>,
) -> bool {
    if !point_in_quantized_ring(x_m, y_m, ring) {
        return false;
    }
    if let Some(hs) = holes {
        for hole in hs {
            if point_in_quantized_ring(x_m, y_m, hole.as_slice()) {
                return false;
            }
        }
    }
    true
}

/// Precomputes local-meter `[min_x, min_y, max_x, max_y]` per building in `geom`.
pub fn compute_building_bboxes(geom: &RealizedSettlementGeometry) -> Vec<f32> {
    let mut out = Vec::with_capacity(geom.buildings.len() * 4);
    let inv_scale = 1.0 / CITY_METER_SCALE;
    for b in &geom.buildings {
        let coords = b.ring.as_slice();
        let (mut min_x, mut min_y, mut max_x, mut max_y) =
            (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
        let mut k = 0;
        while k + 1 < coords.len() {
            let x = (coords[k] as f64) * inv_scale;
            let y = (coords[k + 1] as f64) * inv_scale;
            if x < min_x { min_x = x; }
            if y < min_y { min_y = y; }
            if x > max_x { max_x = x; }
            if y > max_y { max_y = y; }
            k += 2;
        }
        out.push(min_x as f32);
        out.push(min_y as f32);
        out.push(max_x as f32);
        out.push(max_y as f32);
    }
    out
}

/// Haversine distance in meters matching `haversineDistanceMeters` in `build-river-meta-index.ts`.
#[inline]
pub fn haversine_distance_meters(lon_a: f64, lat_a: f64, lon_b: f64, lat_b: f64, radius_m: f64) -> f64 {
    let phi1 = deg_to_rad(lat_a);
    let phi2 = deg_to_rad(lat_b);
    let d_phi = phi2 - phi1;
    let d_lam = deg_to_rad(lon_b - lon_a);
    let s1 = (d_phi * 0.5).sin();
    let s2 = (d_lam * 0.5).sin();
    let a = s1 * s1 + phi1.cos() * phi2.cos() * s2 * s2;
    2.0 * radius_m * a.sqrt().atan2((1.0 - a).max(0.0).sqrt())
}

pub fn polyline_length_meters(coords: &[f32], radius_m: f64) -> f64 {
    let mut total = 0.0;
    let mut i = 0;
    while i + 3 < coords.len() {
        total += haversine_distance_meters(
            coords[i] as f64,
            coords[i + 1] as f64,
            coords[i + 2] as f64,
            coords[i + 3] as f64,
            radius_m,
        );
        i += 2;
    }
    total
}

pub fn build_polygon_tree(polygons: Vec<Vec<Vec<[f64; 2]>>>) -> StaticBBoxIndex<Vec<Vec<[f64; 2]>>> {
    let mut items = Vec::with_capacity(polygons.len());
    for poly in polygons {
        let Some(outer) = poly.first() else { continue };
        if outer.len() < 3 {
            continue;
        }
        let (mut min_x, mut min_y, mut max_x, mut max_y) =
            (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
        for &[x, y] in outer {
            if x < min_x { min_x = x; }
            if y < min_y { min_y = y; }
            if x > max_x { max_x = x; }
            if y > max_y { max_y = y; }
        }
        items.push(IndexedItem { min_x, min_y, max_x, max_y, value: poly });
    }
    StaticBBoxIndex::build(items)
}

fn signed_lon_lat_area(ring: &[[f64; 2]]) -> f64 {
    let n = ring.len();
    let mut area = 0.0;
    let mut j = n.saturating_sub(1);
    for i in 0..n {
        area += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
        j = i;
    }
    area * 0.5
}

fn normalize_closed_ring(raw: &[[f64; 2]], want_ccw: bool) -> Vec<[f64; 2]> {
    let mut ring = raw.to_vec();
    if ring.len() >= 2 && ring[0] != ring[ring.len() - 1] {
        ring.push(ring[0]);
    }
    if (signed_lon_lat_area(&ring) > 0.0) != want_ccw {
        ring.reverse();
    }
    ring
}

struct RingInfo<'a> {
    ring: &'a [[f64; 2]],
    min_x: f64,
    min_y: f64,
    max_x: f64,
    max_y: f64,
    abs_area: f64,
}

impl<'a> RingInfo<'a> {
    fn measure(ring: &'a [[f64; 2]]) -> Option<Self> {
        if ring.len() < 4 {
            return None;
        }
        let abs_area = signed_lon_lat_area(ring).abs();
        if abs_area < 1e-14 {
            return None;
        }
        let (mut min_x, mut min_y, mut max_x, mut max_y) =
            (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
        for &[x, y] in ring {
            min_x = min_x.min(x);
            min_y = min_y.min(y);
            max_x = max_x.max(x);
            max_y = max_y.max(y);
        }
        Some(Self { ring, min_x, min_y, max_x, max_y, abs_area })
    }

    fn contains(&self, inner: &RingInfo<'_>) -> bool {
        if self.abs_area <= inner.abs_area
            || inner.min_x < self.min_x
            || inner.max_x > self.max_x
            || inner.min_y < self.min_y
            || inner.max_y > self.max_y
        {
            return false;
        }
        let open_len = (inner.ring.len() - 1).max(1);
        let votes = [0usize, open_len / 3, (2 * open_len) / 3]
            .into_iter()
            .filter(|&idx| point_in_ring(inner.ring[idx][0], inner.ring[idx][1], self.ring))
            .count();
        votes >= 2
    }
}

/// Groups closed rings into outer+hole polygons by even-odd containment depth.
pub fn group_rings_into_polygons(rings: &[Vec<[f64; 2]>]) -> Vec<Vec<Vec<[f64; 2]>>> {
    let mut infos: Vec<RingInfo<'_>> = rings.iter().filter_map(|r| RingInfo::measure(r)).collect();
    if infos.is_empty() {
        return Vec::new();
    }
    if infos.len() == 1 {
        return vec![vec![normalize_closed_ring(infos[0].ring, true)]];
    }
    infos.sort_by(|a, b| b.abs_area.total_cmp(&a.abs_area));
    let n = infos.len();
    let mut depths = vec![0i32; n];
    let mut smallest_even = vec![-1i32; n];
    for i in 0..n {
        let (mut d, mut best_outer) = (0i32, -1i32);
        for j in 0..i {
            if infos[j].contains(&infos[i]) {
                d += 1;
                if (depths[j] & 1) == 0 {
                    best_outer = j as i32;
                }
            }
        }
        depths[i] = d;
        smallest_even[i] = best_outer;
    }
    let mut outer_poly_idx = vec![usize::MAX; n];
    let mut polygons: Vec<Vec<Vec<[f64; 2]>>> = Vec::new();
    for i in 0..n {
        if (depths[i] & 1) == 0 {
            outer_poly_idx[i] = polygons.len();
            polygons.push(vec![normalize_closed_ring(infos[i].ring, true)]);
        } else if smallest_even[i] >= 0 {
            let pi = outer_poly_idx[smallest_even[i] as usize];
            polygons[pi].push(normalize_closed_ring(infos[i].ring, false));
        } else {
            polygons.push(vec![normalize_closed_ring(infos[i].ring, true)]);
        }
    }
    polygons
}
