//! Port of packages/generator/src/city/geom-helpers/segment-clearance-grid.ts.

use super::circle_occupancy_grid::{dist_point_to_segment_sq, grid_key};
use rustc_hash::FxHashMap;

/// Fast spatial grid of line segments with clearance radii.
/// Uses exact point-to-segment distance on query and stores integer segment indices
/// in coarse grid buckets. Queries answer a boolean over every candidate, so bucket order is
/// never observed and a plain hash map is exact.
#[derive(Clone, Debug, Default)]
pub struct SegmentClearanceGrid {
    cell_size: f64,
    inv_cell_size: f64,
    ax: Vec<f64>,
    ay: Vec<f64>,
    bx: Vec<f64>,
    by: Vec<f64>,
    r: Vec<f64>,
    max_seg_r: f64,
    buckets: FxHashMap<i32, Vec<u32>>,
}

impl SegmentClearanceGrid {
    /// `new SegmentClearanceGrid(cellSize = 56)`.
    pub fn new(cell_size: f64) -> Self {
        SegmentClearanceGrid { cell_size, inv_cell_size: 1.0 / cell_size, ..Default::default() }
    }

    fn push_to_cell(&mut self, k: i32, idx: u32) {
        self.buckets.entry(k).or_default().push(idx);
    }

    pub fn insert_segment(&mut self, ax: f64, ay: f64, bx: f64, by: f64, r: f64) {
        let idx = self.ax.len() as u32;
        self.ax.push(ax);
        self.ay.push(ay);
        self.bx.push(bx);
        self.by.push(by);
        self.r.push(r);
        if r > self.max_seg_r {
            self.max_seg_r = r;
        }
        let inv = self.inv_cell_size;
        let gx0 = (ax * inv).floor();
        let gy0 = (ay * inv).floor();
        let gx1 = (bx * inv).floor();
        let gy1 = (by * inv).floor();
        if gx0 == gx1 && gy0 == gy1 {
            self.push_to_cell(grid_key(gx0, gy0), idx);
            return;
        }
        let dx = bx - ax;
        let dy = by - ay;
        let steps = ((gx1 - gx0).abs() + (gy1 - gy0).abs() + 1.0) * 2.0;
        let mut prev_k: Option<i32> = None;
        let mut s = 0.0;
        while s <= steps {
            let t = s / steps;
            let gx = ((ax + dx * t) * inv).floor();
            let gy = ((ay + dy * t) * inv).floor();
            let k = grid_key(gx, gy);
            s += 1.0;
            if prev_k == Some(k) {
                continue;
            }
            prev_k = Some(k);
            self.push_to_cell(k, idx);
        }
    }

    /// `overlaps(x, y, rad, padding = 0)`.
    pub fn overlaps(&self, x: f64, y: f64, rad: f64, padding: f64) -> bool {
        if self.ax.is_empty() {
            return false;
        }
        let extra = rad + padding;
        let reach = extra + self.max_seg_r + self.cell_size * 0.36;
        let inv = self.inv_cell_size;
        let min_gx = ((x - reach) * inv).floor();
        let max_gx = ((x + reach) * inv).floor();
        let min_gy = ((y - reach) * inv).floor();
        let max_gy = ((y + reach) * inv).floor();
        let mut gy = min_gy;
        while gy <= max_gy {
            let mut gx = min_gx;
            while gx <= max_gx {
                if let Some(list) = self.buckets.get(&grid_key(gx, gy)) {
                    for &idx in list {
                        let idx = idx as usize;
                        let min_d = self.r[idx] + extra;
                        let ax = self.ax[idx];
                        let bx = self.bx[idx];
                        if (if ax < bx { ax } else { bx }) - min_d > x || (if ax > bx { ax } else { bx }) + min_d < x {
                            continue;
                        }
                        let ay = self.ay[idx];
                        let by = self.by[idx];
                        if (if ay < by { ay } else { by }) - min_d > y || (if ay > by { ay } else { by }) + min_d < y {
                            continue;
                        }
                        if dist_point_to_segment_sq(x, y, ax, ay, bx, by) < min_d * min_d {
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
}
