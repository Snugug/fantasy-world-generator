//! The index of a mesh's cell sites: a uniform bucket grid over the sites plus, per cell, a radius
//! around its site inside which it is certainly the nearest site. Built from the site positions on
//! the first nearest-site query (`MeshGraph::sites`).

use super::create_default_generation_params::MeshGraph;

#[derive(Clone, Debug, PartialEq)]
pub struct CellSpatialGrid {
    min_lon: f64,
    min_lat: f64,
    inv_step_lon: f64,
    inv_step_lat: f64,
    cols: i64,
    rows: i64,
    bucket_offsets: Vec<u32>,
    bucket_cells: Vec<u32>,
    safe_radius_sq: Vec<f32>,
}

#[inline]
fn clamp_bucket(v: f64, max: i64) -> i64 {
    v.floor().clamp(0.0, (max - 1) as f64) as i64
}

impl CellSpatialGrid {
    /// The index of `mesh`'s current cell sites.
    pub(super) fn build(mesh: &MeshGraph) -> Self {
        let n = mesh.cell_count as usize;
        let span = |v: &[f32]| v.iter().fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), &x| (lo.min(x as f64), hi.max(x as f64)));
        let ((min_lon, max_lon), (min_lat, max_lat)) = (span(&mesh.cell_lon[..n]), span(&mesh.cell_lat[..n]));
        let side = f64::max(16.0, f64::min(512.0, (f64::max(1.0, n as f64) * 2.0).sqrt().ceil())) as i64;
        let mut grid = CellSpatialGrid {
            min_lon,
            min_lat,
            inv_step_lon: side as f64 / f64::max(1e-6, max_lon - min_lon),
            inv_step_lat: side as f64 / f64::max(1e-6, max_lat - min_lat),
            cols: side,
            rows: side,
            bucket_offsets: vec![0u32; (side * side) as usize + 1],
            bucket_cells: vec![0u32; n],
            safe_radius_sq: Vec::new(),
        };
        grid.fill_buckets(mesh);
        grid.safe_radius_sq = (0..n).map(|c| grid.safe_radius_sq_of(mesh, c)).collect();
        grid
    }

    fn bucket_xy(&self, x: f64, y: f64) -> (i64, i64) {
        (clamp_bucket((x - self.min_lon) * self.inv_step_lon, self.cols), clamp_bucket((y - self.min_lat) * self.inv_step_lat, self.rows))
    }

    /// Lists every cell in its site's bucket, ascending within each bucket.
    fn fill_buckets(&mut self, mesh: &MeshGraph) {
        let buckets: Vec<usize> = (0..self.bucket_cells.len())
            .map(|c| {
                let (bx, by) = self.bucket_xy(mesh.cell_lon[c] as f64, mesh.cell_lat[c] as f64);
                (by * self.cols + bx) as usize
            })
            .collect();
        for &b in &buckets {
            self.bucket_offsets[b + 1] += 1;
        }
        for b in 1..self.bucket_offsets.len() {
            self.bucket_offsets[b] += self.bucket_offsets[b - 1];
        }
        let mut cursor = self.bucket_offsets.clone();
        for (c, &b) in buckets.iter().enumerate() {
            self.bucket_cells[cursor[b] as usize] = c as u32;
            cursor[b] += 1;
        }
    }

    /// `0.249 m^2`, `m` the smallest distance from cell `c`'s site to a mesh neighbour's or to any
    /// other site in the 3x3 buckets around it.
    fn safe_radius_sq_of(&self, mesh: &MeshGraph, c: usize) -> f32 {
        let (cx, cy) = (mesh.cell_lon[c] as f64, mesh.cell_lat[c] as f64);
        let d2 = |o: usize| {
            let (dx, dy) = (mesh.cell_lon[o] as f64 - cx, mesh.cell_lat[o] as f64 - cy);
            dx * dx + dy * dy
        };
        let mut min_d2 = mesh.neighbors(c as u32).iter().map(|&nb| d2(nb as usize)).fold(f64::INFINITY, f64::min);
        let (bx, by) = self.bucket_xy(cx, cy);
        for ny in (by - 1).max(0)..=(by + 1).min(self.rows - 1) {
            for nx in (bx - 1).max(0)..=(bx + 1).min(self.cols - 1) {
                let b = (ny * self.cols + nx) as usize;
                let cells = &self.bucket_cells[self.bucket_offsets[b] as usize..self.bucket_offsets[b + 1] as usize];
                for &o in cells.iter().filter(|&&o| o as usize != c) {
                    min_d2 = min_d2.min(d2(o as usize));
                }
            }
        }
        if min_d2.is_finite() { (min_d2 * 0.249) as f32 } else { 0.0 }
    }
}

/// The nearest site found so far: its cell and squared distance.
struct Best {
    cell: usize,
    d2: f64,
}

impl Best {
    /// Takes `cell` if its site is nearer (lon, lat), or as near within 1e-14 with a lower id.
    #[inline]
    fn offer(&mut self, mesh: &MeshGraph, cell: usize, lon: f64, lat: f64) -> bool {
        let (dx, dy) = (mesh.cell_lon[cell] as f64 - lon, mesh.cell_lat[cell] as f64 - lat);
        let d = dx * dx + dy * dy;
        let better = d < self.d2 - 1e-14 || ((d - self.d2).abs() <= 1e-14 && cell < self.cell);
        if better {
            *self = Best { cell, d2: d };
        }
        better
    }
}

impl CellSpatialGrid {
    /// True when `best` lies inside its cell's safe radius, so no other site can be nearer.
    #[inline]
    fn settles(&self, best: &Best) -> bool {
        let safe = self.safe_radius_sq[best.cell] as f64;
        best.d2 <= safe && safe >= 1e-11
    }

    fn bucket_cells(&self, bx: i64, by: i64) -> &[u32] {
        let b = (by * self.cols + bx) as usize;
        &self.bucket_cells[self.bucket_offsets[b] as usize..self.bucket_offsets[b + 1] as usize]
    }
}

/// The cell whose site is nearest (lon, lat) in plain degrees, ties to the lower cell id; exact for
/// any `hint_cell`, which only makes a query near it faster.
///
/// The hint's own safe radius settles most queries at once: `safe_radius_sq[c] <= 0.249 m^2` (as
/// f32, so below 0.24901 m^2) with m the smallest distance from c's site to any of its mesh
/// neighbours or nearby sites. Within that radius of c's site every neighbour is at least 0.50099 m
/// away, so d_nb^2 - best_dist >= 0.0019 m^2 > 1e-14 when safe_radius_sq >= 1e-11: no site improves
/// (nor ties within 1e-14). Otherwise the bucket holding the point moves the search next to it,
/// a walk to nearer neighbours finishes it, and a scan of the buckets within the walk's distance
/// confirms it.
pub fn find_nearest_cell_in(grid: &CellSpatialGrid, mesh: &MeshGraph, lon: f64, lat: f64, hint_cell: f64) -> usize {
    let n = mesh.cell_count as usize;
    let start = f64::max(0.0, f64::min((n - 1) as f64, hint_cell)) as usize;
    let mut best = Best { cell: start, d2: f64::INFINITY };
    best.offer(mesh, start, lon, lat);
    if grid.settles(&best) {
        return best.cell;
    }
    let (bx, by) = grid.bucket_xy(lon, lat);
    for &c in grid.bucket_cells(bx, by) {
        best.offer(mesh, c as usize, lon, lat);
    }
    if grid.settles(&best) {
        return best.cell;
    }
    for _ in 0..n {
        let mut improved = false;
        for &nb in mesh.neighbors(best.cell as u32) {
            improved |= best.offer(mesh, nb as usize, lon, lat);
        }
        if !improved {
            break;
        }
    }
    if best.d2 <= grid.safe_radius_sq[best.cell] as f64 {
        return best.cell;
    }
    let rad = best.d2.sqrt() + 1e-7;
    let (min_bx, min_by) = grid.bucket_xy(lon - rad, lat - rad);
    let (max_bx, max_by) = grid.bucket_xy(lon + rad, lat + rad);
    for by in min_by..=max_by {
        for bx in min_bx..=max_bx {
            for &c in grid.bucket_cells(bx, by) {
                best.offer(mesh, c as usize, lon, lat);
            }
        }
    }
    best.cell
}
