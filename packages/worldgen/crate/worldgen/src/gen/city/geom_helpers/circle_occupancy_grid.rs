//! Circle occupancy grid (`SegmentHit`, `CircleOccupancyGrid`, `u_shape_poly`, `cross_poly`) for geom helpers.

use super::clip_ring_to_square_box::{polygon_centroid, rotate_translate, Pt};
use rustc_hash::FxHashMap;

pub fn u_shape_poly(w: f64, h: f64, wing_frac: f64, base_frac: f64, angle_rad: f64, cx: f64, cy: f64) -> Vec<Pt> {
    let hw = w * 0.5;
    let hh = h * 0.5;
    let wing_w = w * wing_frac;
    let base_y = -hh + h * base_frac;
    rotate_translate(
        &[
            [-hw, -hh],
            [hw, -hh],
            [hw, hh],
            [hw - wing_w, hh],
            [hw - wing_w, base_y],
            [-hw + wing_w, base_y],
            [-hw + wing_w, hh],
            [-hw, hh],
        ],
        angle_rad,
        cx,
        cy,
    )
}

pub fn cross_poly(arm_len: f64, arm_w: f64, angle_rad: f64, cx: f64, cy: f64) -> Vec<Pt> {
    let hl = arm_len * 0.5;
    let hw = arm_w * 0.5;
    rotate_translate(
        &[
            [-hw, -hl],
            [hw, -hl],
            [hw, -hw],
            [hl, -hw],
            [hl, hw],
            [hw, hw],
            [hw, hl],
            [-hw, hl],
            [-hw, hw],
            [-hl, hw],
            [-hl, -hw],
            [-hw, -hw],
        ],
        angle_rad,
        cx,
        cy,
    )
}

pub fn teardrop_poly(len: f64, width: f64, angle_rad: f64, cx: f64, cy: f64) -> Vec<Pt> {
    let hl = len * 0.5;
    let hw = width * 0.5;
    rotate_translate(
        &[
            [-hl * 0.9, 0.0],
            [-hl * 0.4, -hw * 0.85],
            [hl * 0.25, -hw],
            [hl * 0.85, -hw * 0.45],
            [hl, 0.0],
            [hl * 0.85, hw * 0.45],
            [hl * 0.25, hw],
            [-hl * 0.4, hw * 0.85],
        ],
        angle_rad,
        cx,
        cy,
    )
}

pub fn gear_poly(teeth: f64, outer_r: f64, inner_r: f64, angle_rad: f64, cx: f64, cy: f64) -> Vec<Pt> {
    let mut pts: Vec<Pt> = Vec::new();
    let step = (std::f64::consts::PI * 2.0) / teeth;
    let mut i = 0.0;
    while i < teeth {
        let a0 = angle_rad + i * step;
        let a1 = a0 + step * 0.24;
        let a2 = a0 + step * 0.52;
        let a3 = a0 + step * 0.76;
        pts.push([cx + f64::cos(a0) * inner_r, cy + f64::sin(a0) * inner_r]);
        pts.push([cx + f64::cos(a1) * outer_r, cy + f64::sin(a1) * outer_r]);
        pts.push([cx + f64::cos(a2) * outer_r, cy + f64::sin(a2) * outer_r]);
        pts.push([cx + f64::cos(a3) * inner_r, cy + f64::sin(a3) * inner_r]);
        i += 1.0;
    }
    pts
}

/// `insetPoly(ring, scaleFactor, anchor?)`.
pub fn inset_poly(ring: &[Pt], scale_factor: f64, anchor: Option<Pt>) -> Vec<Pt> {
    let [ax, ay] = anchor.unwrap_or_else(|| polygon_centroid(ring));
    ring.iter().map(|&[x, y]| [ax + (x - ax) * scale_factor, ay + (y - ay) * scale_factor]).collect()
}

#[inline]
pub fn dist_point_to_segment_sq(px: f64, py: f64, ax: f64, ay: f64, bx: f64, by: f64) -> f64 {
    let dx = bx - ax;
    let dy = by - ay;
    let len_sq = dx * dx + dy * dy;
    if len_sq < 1e-8 {
        return (px - ax) * (px - ax) + (py - ay) * (py - ay);
    }
    let t = crate::math::clamp_nan_hi(((px - ax) * dx + (py - ay) * dy) / len_sq, 0.0, 1.0);
    let cx = ax + t * dx;
    let cy = ay + t * dy;
    (px - cx) * (px - cx) + (py - cy) * (py - cy)
}

/// `segmentIntersection`'s result `{ t, u, x, y }`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SegmentHit {
    pub t: f64,
    pub u: f64,
    pub x: f64,
    pub y: f64,
}

#[allow(clippy::too_many_arguments)]
pub fn segment_intersection(
    ax: f64,
    ay: f64,
    bx: f64,
    by: f64,
    cx: f64,
    cy: f64,
    dx: f64,
    dy: f64,
) -> Option<SegmentHit> {
    let r_x = bx - ax;
    let r_y = by - ay;
    let s_x = dx - cx;
    let s_y = dy - cy;
    let denom = r_x * s_y - r_y * s_x;
    if denom.abs() < 1e-9 {
        return None;
    }
    let qpx = cx - ax;
    let qpy = cy - ay;
    let t = (qpx * s_y - qpy * s_x) / denom;
    let u = (qpx * r_y - qpy * r_x) / denom;
    if t < 0.0 || t > 1.0 || u < 0.0 || u > 1.0 {
        return None;
    }
    Some(SegmentHit { t, u, x: ax + t * r_x, y: ay + t * r_y })
}

pub fn polyline_length(pts: &[Pt]) -> f64 {
    let mut len = 0.0;
    for i in 1..pts.len() {
        len += crate::math::len2(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    }
    len
}

/// `((gx + 2048) << 13) ^ (gy + 2048)` on int32s. Keys only select buckets (queries answer a
/// boolean over every candidate), so a plain hash map is exact here.
#[inline]
pub(crate) fn grid_key(gx: f64, gy: f64) -> i32 {
    (((gx + 2048.0) as i64 as i32).wrapping_shl(13)) ^ ((gy + 2048.0) as i64 as i32)
}

#[derive(Clone, Copy, Debug)]
struct Circle {
    x: f64,
    y: f64,
    r: f64,
}

/// Fast spatial occupancy grid for O(1) overlap rejection when placing buildings & landmarks.
#[derive(Clone, Debug)]
pub struct CircleOccupancyGrid {
    #[allow(dead_code)]
    cell_size: f64,
    inv_cell_size: f64,
    large_threshold: f64,
    max_small_r: f64,
    large: Vec<Circle>,
    buckets: FxHashMap<i32, Vec<Circle>>,
}

impl CircleOccupancyGrid {
    /// `new CircleOccupancyGrid(cellSize = 28)`.
    pub fn new(cell_size: f64) -> Self {
        CircleOccupancyGrid {
            cell_size,
            inv_cell_size: 1.0 / cell_size,
            large_threshold: cell_size * 0.75,
            max_small_r: 0.0,
            large: Vec::new(),
            buckets: FxHashMap::default(),
        }
    }

    /// `overlaps(x, y, r, padding = 0)`.
    pub fn overlaps(&self, x: f64, y: f64, r: f64, padding: f64) -> bool {
        let extra = r + padding;
        for item in &self.large {
            let min_d = item.r + extra;
            let dx = item.x - x;
            let dy = item.y - y;
            if dx * dx + dy * dy < min_d * min_d {
                return true;
            }
        }
        if self.max_small_r == 0.0 {
            return false;
        }
        let inv = self.inv_cell_size;
        let reach = extra + self.max_small_r;
        let min_gx = ((x - reach) * inv).floor();
        let max_gx = ((x + reach) * inv).floor();
        let min_gy = ((y - reach) * inv).floor();
        let max_gy = ((y + reach) * inv).floor();
        let mut gy = min_gy;
        while gy <= max_gy {
            let mut gx = min_gx;
            while gx <= max_gx {
                if let Some(list) = self.buckets.get(&grid_key(gx, gy)) {
                    for item in list {
                        let min_d = item.r + extra;
                        let dx = item.x - x;
                        let dy = item.y - y;
                        if dx * dx + dy * dy < min_d * min_d {
                            return true;
                        }
                    }
                }
                gx += 1.0;
            }
            gy += 1.0;
        }
        false
    }

    pub fn insert(&mut self, x: f64, y: f64, r: f64) {
        if r > self.large_threshold {
            self.large.push(Circle { x, y, r });
            return;
        }
        if r > self.max_small_r {
            self.max_small_r = r;
        }
        let gx = (x * self.inv_cell_size).floor();
        let gy = (y * self.inv_cell_size).floor();
        self.buckets.entry(grid_key(gx, gy)).or_default().push(Circle { x, y, r });
    }
}
