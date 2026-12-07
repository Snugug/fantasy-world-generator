//! Port of packages/generator/src/rail/services-geometry.ts.
//!
//! The direction a stretch leaves a station in, and its length.

use crate::gen::det_geo::haversine_meters;
use crate::gen::det_math::det_cos;
use fmg_js::math;
use std::f64::consts::PI;

/// `coords[i]` as JS reads it (`undefined` -> NaN past either end).
#[inline]
fn at_or_nan(coords: &[f32], i: i64) -> f64 {
    if i < 0 {
        return f64::NAN;
    }
    coords.get(i as usize).map_or(f64::NAN, |&v| v as f64)
}

/// Unit direction (east, north) in which the drawn track leaves the station at (lon, lat), `km` out.
pub fn leaving_direction(coords: &[f32], lon: f64, lat: f64, km: f64) -> [f64; 2] {
    // `coords.length / 2`: coordinate arrays hold whole points.
    let n = (coords.len() / 2) as i64;
    let d0 = math::pow(at_or_nan(coords, 0) - lon, 2.0) + math::pow(at_or_nan(coords, 1) - lat, 2.0);
    let d1 = math::pow(at_or_nan(coords, 2 * n - 2) - lon, 2.0) + math::pow(at_or_nan(coords, 2 * n - 1) - lat, 2.0);
    let fwd = d0 <= d1;
    let at = |k: i64| -> [f64; 2] {
        let i = if fwd { k } else { n - 1 - k };
        [at_or_nan(coords, 2 * i), at_or_nan(coords, 2 * i + 1)]
    };
    let [lon0, lat0] = at(0);
    let cos = det_cos((lat0 * PI) / 180.0);
    let mut dx = 0.0;
    let mut dy = 0.0;
    for k in 1..n {
        let [x, y] = at(k);
        dx = (x - lon0) * cos;
        dy = y - lat0;
        if math::hypot2(dx, dy) * 111.0 >= km {
            break;
        }
    }
    let h = math::hypot2(dx, dy);
    let len = if fmg_js::truthy(h) { h } else { 1.0 };
    [dx / len, dy / len]
}

pub fn line_meters(coords: &[f32], r: f64) -> f64 {
    let mut m = 0.0;
    let mut k = 0;
    while k + 3 < coords.len() {
        m += haversine_meters(coords[k] as f64, coords[k + 1] as f64, coords[k + 2] as f64, coords[k + 3] as f64, r);
        k += 2;
    }
    m
}
