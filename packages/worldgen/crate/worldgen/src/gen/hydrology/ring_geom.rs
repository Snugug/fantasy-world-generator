//! Basic 2D polygon ring geometry helpers (shoelace area, point-in-ring, winding order, `f32` packing).

use crate::gen::spline::Point2D;
use fmg_js::jsb::Float32Array;

/// Signed shoelace area in lon/lat space (`> 0` is CCW, `< 0` is CW).
pub fn ring_signed_area(pts: &[Point2D]) -> f64 {
    if pts.len() < 3 {
        return 0.0;
    }
    let mut sum = 0.0;
    for i in 0..pts.len() {
        let a = pts[i];
        let b = pts[(i + 1) % pts.len()];
        sum += a[0] * b[1] - b[0] * a[1];
    }
    sum * 0.5
}

pub fn point_in_ring(p: Point2D, ring: &[Point2D]) -> bool {
    let mut inside = false;
    let n = ring.len();
    if n < 3 {
        return false;
    }
    let mut j = n - 1;
    for i in 0..n {
        let xi = ring[i][0];
        let yi = ring[i][1];
        let xj = ring[j][0];
        let yj = ring[j][1];
        let intersect = ((yi > p[1]) != (yj > p[1]))
            && (p[0] < (xj - xi) * (p[1] - yi) / (yj - yi + 1e-18) + xi);
        if intersect {
            inside = !inside;
        }
        j = i;
    }
    inside
}

/// Ensures a polygon ring has strictly positive (CCW) signed area, reversing `blends` in tandem.
pub fn ensure_ccw_with_blends(pts: &mut Vec<Point2D>, blends: &mut Vec<f32>) {
    if ring_signed_area(pts) < 0.0 {
        pts.reverse();
        blends.reverse();
    }
}

/// Ensures an island hole ring has strictly negative (CW) signed area.
pub fn ensure_cw(pts: &mut Vec<Point2D>) {
    if ring_signed_area(pts) > 0.0 {
        pts.reverse();
    }
}

pub fn pack_ring_f32(pts: &[Point2D]) -> Float32Array {
    let mut flat = Vec::with_capacity(pts.len() * 2);
    for &p in pts {
        flat.push(p[0] as f32);
        flat.push(p[1] as f32);
    }
    Float32Array::from(flat)
}
