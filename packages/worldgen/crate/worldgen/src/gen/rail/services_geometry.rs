//! The direction a stretch leaves a station in, and the turn between two such directions.

use crate::math::{clamp_acos, dot};
use std::f64::consts::PI;

/// `coords[i]` as f64, NaN past either end.
#[inline]
fn at_or_nan(coords: &[f32], i: i64) -> f64 {
    usize::try_from(i).ok().and_then(|i| coords.get(i)).map_or(f64::NAN, |&v| v as f64)
}

/// Unit direction (east, north) in which the drawn track leaves the station at (lon, lat), `km` out.
pub fn leaving_direction(coords: &[f32], lon: f64, lat: f64, km: f64) -> [f64; 2] {
    let n = (coords.len() / 2) as i64;
    let d0 = f64::powf(at_or_nan(coords, 0) - lon, 2.0) + f64::powf(at_or_nan(coords, 1) - lat, 2.0);
    let d1 = f64::powf(at_or_nan(coords, 2 * n - 2) - lon, 2.0) + f64::powf(at_or_nan(coords, 2 * n - 1) - lat, 2.0);
    let fwd = d0 <= d1;
    let at = |k: i64| -> [f64; 2] {
        let i = if fwd { k } else { n - 1 - k };
        [at_or_nan(coords, 2 * i), at_or_nan(coords, 2 * i + 1)]
    };
    let [lon0, lat0] = at(0);
    let cos = f64::cos((lat0 * PI) / 180.0);
    let (mut dx, mut dy) = (0.0, 0.0);
    for k in 1..n {
        let [x, y] = at(k);
        dx = (x - lon0) * cos;
        dy = y - lat0;
        if crate::math::len2(dx, dy) * 111.0 >= km {
            break;
        }
    }
    let h = crate::math::len2(dx, dy);
    let len = if crate::truthy(h) { h } else { 1.0 };
    [dx / len, dy / len]
}

/// Degrees a line turns running in along unit direction `-x` and out along `y` (0: straight on).
pub fn turn_between(x: [f64; 2], y: [f64; 2]) -> f64 {
    180.0 - clamp_acos(dot(x, y)) * (180.0 / PI)
}
