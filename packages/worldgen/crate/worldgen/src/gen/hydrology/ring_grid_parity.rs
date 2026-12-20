//! 2D coarse grid parity classifier (`GridParityRing`) and exact flat-`f32` polygon grid
//! cell rasterizer built on top of `YStripRing`.

use super::ring_spatial::YStripRing;
use crate::gen::spline::Point2D;

const BOUNDARY_PAD_DEG: f64 = 1e-6;

/// 2D coarse grid parity classifier over a `YStripRing` (`0 = OUTSIDE`, `1 = INSIDE`, `2 = BOUNDARY`).
pub struct GridParityRing {
    pub ystrip: YStripRing,
    min_lon: f64,
    min_lat: f64,
    inv_dx: f64,
    inv_dy: f64,
    cols: usize,
    rows: usize,
    cell_state: Vec<u8>,
}

impl GridParityRing {
    pub fn from_f64_rings(
        rings: &[Vec<[f64; 2]>],
        min_lon: f64,
        min_lat: f64,
        inv_dx: f64,
        inv_dy: f64,
        cols: usize,
        rows: usize,
    ) -> Self {
        let ystrip = YStripRing::from_f64_rings(rings);
        let mut cell_state = vec![0u8; cols * rows];
        if ystrip.is_empty() {
            return Self { ystrip, min_lon, min_lat, inv_dx, inv_dy, cols, rows, cell_state };
        }
        let max_gx = (cols - 1) as isize;
        let max_gy = (rows - 1) as isize;
        for ring in rings {
            let n = ring.len();
            if n < 3 {
                continue;
            }
            for i in 0..n {
                let a = ring[i];
                let b = ring[(i + 1) % n];
                let x0 = (((a[0].min(b[0]) - BOUNDARY_PAD_DEG - min_lon) * inv_dx).floor() as isize).clamp(0, max_gx)
                    as usize;
                let x1 = (((a[0].max(b[0]) + BOUNDARY_PAD_DEG - min_lon) * inv_dx).floor() as isize).clamp(0, max_gx)
                    as usize;
                let y0 = (((a[1].min(b[1]) - BOUNDARY_PAD_DEG - min_lat) * inv_dy).floor() as isize).clamp(0, max_gy)
                    as usize;
                let y1 = (((a[1].max(b[1]) + BOUNDARY_PAD_DEG - min_lat) * inv_dy).floor() as isize).clamp(0, max_gy)
                    as usize;
                for gy in y0..=y1 {
                    let row = gy * cols;
                    for gx in x0..=x1 {
                        cell_state[row + gx] = 2;
                    }
                }
            }
        }

        // Fill non-boundary cells via 1D row propagation (only evaluates YStrip after a BOUNDARY cell).
        let cell_w = 1.0 / inv_dx;
        let cell_h = 1.0 / inv_dy;
        for gy in 0..rows {
            let cy = min_lat + (gy as f64 + 0.5) * cell_h;
            let row = gy * cols;
            if cy < ystrip.bb[1] || cy > ystrip.bb[3] {
                continue;
            }
            let mut prev = 2u8;
            for gx in 0..cols {
                if cell_state[row + gx] == 2 {
                    prev = 2;
                    continue;
                }
                if prev != 2 {
                    cell_state[row + gx] = prev;
                } else {
                    let cx = min_lon + (gx as f64 + 0.5) * cell_w;
                    let st = u8::from(ystrip.contains(cx, cy));
                    cell_state[row + gx] = st;
                    prev = st;
                }
            }
        }

        Self { ystrip, min_lon, min_lat, inv_dx, inv_dy, cols, rows, cell_state }
    }

    #[inline]
    pub fn contains(&self, p: Point2D) -> bool {
        let lon = p[0];
        let lat = p[1];
        if self.ystrip.is_empty()
            || lon < self.ystrip.bb[0]
            || lon > self.ystrip.bb[2]
            || lat < self.ystrip.bb[1]
            || lat > self.ystrip.bb[3]
        {
            return false;
        }
        let gx_i = ((lon - self.min_lon) * self.inv_dx).floor() as isize;
        let gy_i = ((lat - self.min_lat) * self.inv_dy).floor() as isize;
        if gx_i < 0 || gy_i < 0 || gx_i >= self.cols as isize || gy_i >= self.rows as isize {
            return self.ystrip.contains(lon, lat);
        }
        match self.cell_state[gy_i as usize * self.cols + gx_i as usize] {
            0 => false,
            1 => true,
            _ => self.ystrip.contains(lon, lat),
        }
    }
}

/// Collects exact grid cell indices (`gy * cols + gx`) overlapped by a flat-`f32` polygon
/// (boundary cells touched by edges + any strictly interior grid cells).
#[allow(clippy::too_many_arguments)]
pub fn collect_covered_grid_cells_f32(
    flat: &[f32],
    ystrip: &YStripRing,
    min_lon: f64,
    min_lat: f64,
    inv_dx: f64,
    inv_dy: f64,
    cols: usize,
    rows: usize,
    out: &mut Vec<usize>,
) {
    out.clear();
    let n = flat.len() >> 1;
    if n < 3 || ystrip.is_empty() {
        return;
    }
    let max_gx = (cols - 1) as isize;
    let max_gy = (rows - 1) as isize;
    let bx0 = (((ystrip.bb[0] - BOUNDARY_PAD_DEG - min_lon) * inv_dx).floor() as isize).clamp(0, max_gx) as usize;
    let bx1 = (((ystrip.bb[2] + BOUNDARY_PAD_DEG - min_lon) * inv_dx).floor() as isize).clamp(0, max_gx) as usize;
    let by0 = (((ystrip.bb[1] - BOUNDARY_PAD_DEG - min_lat) * inv_dy).floor() as isize).clamp(0, max_gy) as usize;
    let by1 = (((ystrip.bb[3] + BOUNDARY_PAD_DEG - min_lat) * inv_dy).floor() as isize).clamp(0, max_gy) as usize;
    let bw = bx1 - bx0 + 1;
    let bh = by1 - by0 + 1;
    if bw * bh <= 9 {
        for gy in by0..=by1 {
            let row = gy * cols;
            for gx in bx0..=bx1 {
                out.push(row + gx);
            }
        }
        return;
    }

    let window = GridWindow { min_lon, min_lat, inv_dx, inv_dy, cols, bx0, bx1, by0, by1 };
    let marks = window.mark_edge_cells(flat);
    window.push_edge_and_interior_cells(&marks, ystrip, out);
}

/// The block of grid cells `bx0..=bx1` by `by0..=by1` around one polygon, on a grid whose cell
/// `(0, 0)` starts at `(min_lon, min_lat)` and whose cells are `1 / inv_dx` by `1 / inv_dy`.
struct GridWindow {
    min_lon: f64,
    min_lat: f64,
    inv_dx: f64,
    inv_dy: f64,
    cols: usize,
    bx0: usize,
    bx1: usize,
    by0: usize,
    by1: usize,
}

impl GridWindow {
    /// One mark per cell of the block, row by row: `2` where an edge of the flat-`f32` polygon
    /// passes through or beside the cell, else `0`.
    fn mark_edge_cells(&self, flat: &[f32]) -> Vec<u8> {
        let (min_lon, min_lat, inv_dx, inv_dy) = (self.min_lon, self.min_lat, self.inv_dx, self.inv_dy);
        let (bx0, bx1, by0, by1) = (self.bx0, self.bx1, self.by0, self.by1);
        let n = flat.len() >> 1;
        let bw = bx1 - bx0 + 1;
        let bh = by1 - by0 + 1;
        let mut marks = vec![0u8; bw * bh];
        for i in 0..n {
            let j = if i + 1 < n { i + 1 } else { 0 };
            let ax = flat[i * 2] as f64;
            let ay = flat[i * 2 + 1] as f64;
            let bx = flat[j * 2] as f64;
            let by = flat[j * 2 + 1] as f64;
            let x0 = (((ax.min(bx) - BOUNDARY_PAD_DEG - min_lon) * inv_dx).floor() as isize).clamp(bx0 as isize, bx1 as isize)
                as usize;
            let x1 = (((ax.max(bx) + BOUNDARY_PAD_DEG - min_lon) * inv_dx).floor() as isize).clamp(bx0 as isize, bx1 as isize)
                as usize;
            let y0 = (((ay.min(by) - BOUNDARY_PAD_DEG - min_lat) * inv_dy).floor() as isize).clamp(by0 as isize, by1 as isize)
                as usize;
            let y1 = (((ay.max(by) + BOUNDARY_PAD_DEG - min_lat) * inv_dy).floor() as isize).clamp(by0 as isize, by1 as isize)
                as usize;
            for gy in y0..=y1 {
                let lrow = (gy - by0) * bw;
                for gx in x0..=x1 {
                    marks[lrow + (gx - bx0)] = 2;
                }
            }
        }
        marks
    }

    /// Pushes the grid index of every edge-marked cell and of every unmarked cell whose centre
    /// is inside the polygon (tested once per run of unmarked cells in a row).
    fn push_edge_and_interior_cells(&self, marks: &[u8], ystrip: &YStripRing, out: &mut Vec<usize>) {
        let (bx0, by0, cols) = (self.bx0, self.by0, self.cols);
        let bw = self.bx1 - bx0 + 1;
        let bh = self.by1 - by0 + 1;
        let cell_w = 1.0 / self.inv_dx;
        let cell_h = 1.0 / self.inv_dy;
        for ly in 0..bh {
            let gy = by0 + ly;
            let cy = self.min_lat + (gy as f64 + 0.5) * cell_h;
            let lrow = ly * bw;
            let grow = gy * cols;
            let mut prev = 2u8;
            for lx in 0..bw {
                let gx = bx0 + lx;
                if marks[lrow + lx] == 2 {
                    out.push(grow + gx);
                    prev = 2;
                    continue;
                }
                let st = if prev != 2 {
                    prev
                } else {
                    let cx = self.min_lon + (gx as f64 + 0.5) * cell_w;
                    let s = u8::from(ystrip.contains(cx, cy));
                    prev = s;
                    s
                };
                if st == 1 {
                    out.push(grow + gx);
                }
            }
        }
    }
}
