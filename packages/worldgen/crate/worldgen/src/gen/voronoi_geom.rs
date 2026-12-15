//! Port of packages/generator/src/voronoi-geom.ts.

use crate::core::MeshGraph;
use std::cell::RefCell;
use std::sync::{Arc, Mutex};

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SharedVoronoiEdge {
    pub v0: [f64; 2],
    pub v1: [f64; 2],
    pub midpoint: [f64; 2],
}

pub fn get_shared_voronoi_edge(mesh: &MeshGraph, cell_a: usize, cell_b: usize) -> Option<SharedVoronoiEdge> {
    let s_a = mesh.cell_vertex_offsets[cell_a] as usize;
    let e_a = mesh.cell_vertex_offsets[cell_a + 1] as usize;
    let s_b = mesh.cell_vertex_offsets[cell_b] as usize;
    let e_b = mesh.cell_vertex_offsets[cell_b + 1] as usize;

    let mut v0_id: i64 = -1;
    let mut v1_id: i64 = -1;

    for i in s_a..e_a {
        let va = mesh.cell_vertex_ids[i] as i64;
        for j in s_b..e_b {
            if va == mesh.cell_vertex_ids[j] as i64 {
                if v0_id == -1 {
                    v0_id = va;
                } else if va != v0_id {
                    v1_id = va;
                    break;
                }
            }
        }
        if v1_id != -1 {
            break;
        }
    }

    if v0_id == -1 || v1_id == -1 {
        return None;
    }

    let x0 = mesh.vertex_lon[v0_id as usize] as f64;
    let y0 = mesh.vertex_lat[v0_id as usize] as f64;
    let x1 = mesh.vertex_lon[v1_id as usize] as f64;
    let y1 = mesh.vertex_lat[v1_id as usize] as f64;

    Some(SharedVoronoiEdge { v0: [x0, y0], v1: [x1, y1], midpoint: [(x0 + x1) * 0.5, (y0 + y1) * 0.5] })
}

pub struct CellSpatialGrid {
    key: (usize, usize, f64, f64, f64, f64),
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

static GLOBAL_GRID_CACHE: Mutex<Option<Arc<CellSpatialGrid>>> = Mutex::new(None);

thread_local! {
    /// Per-thread fast mirror of `GLOBAL_GRID_CACHE` so hot queries never touch the mutex.
    static GRID_CACHE: RefCell<Option<Arc<CellSpatialGrid>>> = const { RefCell::new(None) };
}

fn grid_key(mesh: &MeshGraph) -> (usize, usize, f64, f64, f64, f64) {
    let n = mesh.cell_count as usize;
    let (a, b, c, d) = if n > 0 {
        (mesh.cell_lon[0] as f64, mesh.cell_lat[0] as f64, mesh.cell_lon[n - 1] as f64, mesh.cell_lat[n - 1] as f64)
    } else {
        (0.0, 0.0, 0.0, 0.0)
    };
    (mesh.cell_lon.as_ptr() as usize, n, a, b, c, d)
}

#[inline]
fn clamp_bucket(v: f64, max: i64) -> i64 {
    fmg_js::max(0.0, fmg_js::min((max - 1) as f64, v.floor())) as i64
}

pub(crate) fn get_cell_spatial_grid(mesh: &MeshGraph) -> Arc<CellSpatialGrid> {
    let key = grid_key(mesh);
    if let Some(g) = GRID_CACHE.with(|c| c.borrow().clone()) {
        if g.key == key && key.1 > 0 {
            return g;
        }
    }
    if key.1 > 0 {
        if let Ok(guard) = GLOBAL_GRID_CACHE.lock() {
            if let Some(g) = guard.as_ref() {
                if g.key == key {
                    let hit = Arc::clone(g);
                    GRID_CACHE.with(|c| *c.borrow_mut() = Some(Arc::clone(&hit)));
                    return hit;
                }
            }
        }
    }
    let n = mesh.cell_count as usize;
    let mut min_lon = f64::INFINITY;
    let mut max_lon = f64::NEG_INFINITY;
    let mut min_lat = f64::INFINITY;
    let mut max_lat = f64::NEG_INFINITY;
    for c in 0..n {
        let x = mesh.cell_lon[c] as f64;
        let y = mesh.cell_lat[c] as f64;
        if x < min_lon {
            min_lon = x;
        }
        if x > max_lon {
            max_lon = x;
        }
        if y < min_lat {
            min_lat = y;
        }
        if y > max_lat {
            max_lat = y;
        }
    }

    let side = fmg_js::max(16.0, fmg_js::min(512.0, (fmg_js::max(1.0, n as f64) * 2.0).sqrt().ceil())) as i64;
    let cols = side;
    let rows = side;
    let span_lon = fmg_js::max(1e-6, max_lon - min_lon);
    let span_lat = fmg_js::max(1e-6, max_lat - min_lat);
    let inv_step_lon = cols as f64 / span_lon;
    let inv_step_lat = rows as f64 / span_lat;
    let total_buckets = (cols * rows) as usize;
    let mut counts = vec![0u32; total_buckets];
    let bucket_of = |x: f64, y: f64| -> usize {
        let bx = clamp_bucket((x - min_lon) * inv_step_lon, cols);
        let by = clamp_bucket((y - min_lat) * inv_step_lat, rows);
        (by * cols + bx) as usize
    };
    for c in 0..n {
        counts[bucket_of(mesh.cell_lon[c] as f64, mesh.cell_lat[c] as f64)] += 1;
    }
    let mut bucket_offsets = vec![0u32; total_buckets + 1];
    for b in 0..total_buckets {
        bucket_offsets[b + 1] = bucket_offsets[b] + counts[b];
    }
    let mut cursor = bucket_offsets.clone();
    let mut bucket_cells = vec![0u32; n];
    for c in 0..n {
        let idx = bucket_of(mesh.cell_lon[c] as f64, mesh.cell_lat[c] as f64);
        bucket_cells[cursor[idx] as usize] = c as u32;
        cursor[idx] += 1;
    }

    let mut safe_radius_sq = vec![0f32; n];
    for c in 0..n {
        let cx = mesh.cell_lon[c] as f64;
        let cy = mesh.cell_lat[c] as f64;
        let mut min_d2 = f64::INFINITY;
        let s = mesh.cell_neighbor_offsets[c] as usize;
        let e = mesh.cell_neighbor_offsets[c + 1] as usize;
        for i in s..e {
            let nb = mesh.cell_neighbor_ids[i] as usize;
            let dx = mesh.cell_lon[nb] as f64 - cx;
            let dy = mesh.cell_lat[nb] as f64 - cy;
            let d2 = dx * dx + dy * dy;
            if d2 < min_d2 {
                min_d2 = d2;
            }
        }
        let bx = clamp_bucket((cx - min_lon) * inv_step_lon, cols);
        let by = clamp_bucket((cy - min_lat) * inv_step_lat, rows);
        let x0 = (bx - 1).max(0);
        let x1 = (bx + 1).min(cols - 1);
        let y0 = (by - 1).max(0);
        let y1 = (by + 1).min(rows - 1);
        for ny in y0..=y1 {
            let r_base = ny * cols;
            for nx in x0..=x1 {
                let b = (r_base + nx) as usize;
                for k in bucket_offsets[b] as usize..bucket_offsets[b + 1] as usize {
                    let cid = bucket_cells[k] as usize;
                    if cid == c {
                        continue;
                    }
                    let dx = mesh.cell_lon[cid] as f64 - cx;
                    let dy = mesh.cell_lat[cid] as f64 - cy;
                    let d2 = dx * dx + dy * dy;
                    if d2 < min_d2 {
                        min_d2 = d2;
                    }
                }
            }
        }
        safe_radius_sq[c] = if min_d2.is_finite() { (min_d2 * 0.249) as f32 } else { 0.0 };
    }

    let built = Arc::new(CellSpatialGrid {
        key,
        min_lon,
        min_lat,
        inv_step_lon,
        inv_step_lat,
        cols,
        rows,
        bucket_offsets,
        bucket_cells,
        safe_radius_sq,
    });
    if let Ok(mut guard) = GLOBAL_GRID_CACHE.lock() {
        *guard = Some(Arc::clone(&built));
    }
    GRID_CACHE.with(|c| *c.borrow_mut() = Some(Arc::clone(&built)));
    built
}

/// Exact 2D Euclidean `(lon, lat)` nearest-site lookup (`hintCell` defaults to 0 in the TS).
pub fn find_nearest_cell(mesh: &MeshGraph, lon: f64, lat: f64, hint_cell: f64) -> usize {
    let n = mesh.cell_count as usize;
    if n == 0 {
        return 0;
    }
    find_nearest_cell_in(&get_cell_spatial_grid(mesh), mesh, lon, lat, hint_cell)
}

/// [`find_nearest_cell`] for many lookups on one mesh: holds the mesh's spatial grid.
pub struct NearestCellIndex<'m> {
    mesh: &'m MeshGraph,
    grid: Option<Arc<CellSpatialGrid>>,
}

impl<'m> NearestCellIndex<'m> {
    pub fn new(mesh: &'m MeshGraph) -> NearestCellIndex<'m> {
        let grid = if mesh.cell_count > 0 { Some(get_cell_spatial_grid(mesh)) } else { None };
        NearestCellIndex { mesh, grid }
    }

    /// `findNearestCell(mesh, lon, lat, hintCell)`.
    #[inline]
    pub fn find(&self, lon: f64, lat: f64, hint_cell: f64) -> usize {
        match &self.grid {
            Some(g) => find_nearest_cell_in(g, self.mesh, lon, lat, hint_cell),
            None => 0,
        }
    }
}

pub(crate) fn find_nearest_cell_in(grid: &CellSpatialGrid, mesh: &MeshGraph, lon: f64, lat: f64, hint_cell: f64) -> usize {
    let n = mesh.cell_count as usize;
    let mut cur = fmg_js::max(0.0, fmg_js::min((n - 1) as f64, hint_cell)) as usize;
    let dx = mesh.cell_lon[cur] as f64 - lon;
    let dy = mesh.cell_lat[cur] as f64 - lat;
    let mut best_dist = dx * dx + dy * dy;

    // Shortcut with the walk's own answer: safe_radius_sq[c] <= 0.249 m^2 (as f32, so below
    // 0.24901 m^2) with m the smallest distance from c's site to any of its mesh neighbours (the
    // minimum is taken over the neighbours and nearby buckets). Within that radius of c's site
    // every neighbour is at least 0.50099 m away, so d_nb^2 - best_dist >= 0.0019 m^2 > 1e-14 when
    // safe_radius_sq >= 1e-11: no neighbour improves (nor ties within 1e-14), the walk stops at
    // `cur` and the safe-radius test below returns it.
    let safe = grid.safe_radius_sq[cur] as f64;
    if best_dist <= safe && safe >= 1e-11 {
        return cur;
    }

    // Check the single spatial bucket containing (lon, lat) to teleport past distant hints in O(1).
    let bx = clamp_bucket((lon - grid.min_lon) * grid.inv_step_lon, grid.cols);
    let by = clamp_bucket((lat - grid.min_lat) * grid.inv_step_lat, grid.rows);
    let b_self = (by * grid.cols + bx) as usize;
    for k in grid.bucket_offsets[b_self] as usize..grid.bucket_offsets[b_self + 1] as usize {
        let cid = grid.bucket_cells[k] as usize;
        let cdx = mesh.cell_lon[cid] as f64 - lon;
        let cdy = mesh.cell_lat[cid] as f64 - lat;
        let d = cdx * cdx + cdy * cdy;
        if d < best_dist - 1e-14 || ((d - best_dist).abs() <= 1e-14 && cid < cur) {
            best_dist = d;
            cur = cid;
        }
    }
    let safe_cur = grid.safe_radius_sq[cur] as f64;
    if best_dist <= safe_cur && safe_cur >= 1e-11 {
        return cur;
    }

    let mut guard = 0usize;
    while {
        let g = guard;
        guard += 1;
        g < n
    } {
        let mut improved = false;
        let s = mesh.cell_neighbor_offsets[cur] as usize;
        let e = mesh.cell_neighbor_offsets[cur + 1] as usize;
        for i in s..e {
            let nb = mesh.cell_neighbor_ids[i] as usize;
            let ndx = mesh.cell_lon[nb] as f64 - lon;
            let ndy = mesh.cell_lat[nb] as f64 - lat;
            let d = ndx * ndx + ndy * ndy;
            if d < best_dist - 1e-14 || ((d - best_dist).abs() <= 1e-14 && nb < cur) {
                best_dist = d;
                cur = nb;
                improved = true;
            }
        }
        if !improved {
            break;
        }
    }

    if best_dist <= grid.safe_radius_sq[cur] as f64 {
        return cur;
    }
    let rad = best_dist.sqrt() + 1e-7;
    let min_bx = clamp_bucket((lon - rad - grid.min_lon) * grid.inv_step_lon, grid.cols);
    let max_bx = clamp_bucket((lon + rad - grid.min_lon) * grid.inv_step_lon, grid.cols);
    let min_by = clamp_bucket((lat - rad - grid.min_lat) * grid.inv_step_lat, grid.rows);
    let max_by = clamp_bucket((lat + rad - grid.min_lat) * grid.inv_step_lat, grid.rows);

    for by in min_by..=max_by {
        let row_base = by * grid.cols;
        for bx in min_bx..=max_bx {
            let b = (row_base + bx) as usize;
            for k in grid.bucket_offsets[b] as usize..grid.bucket_offsets[b + 1] as usize {
                let cid = grid.bucket_cells[k] as usize;
                let cdx = mesh.cell_lon[cid] as f64 - lon;
                let cdy = mesh.cell_lat[cid] as f64 - lat;
                let d = cdx * cdx + cdy * cdy;
                if d < best_dist - 1e-14 || ((d - best_dist).abs() <= 1e-14 && cid < cur) {
                    best_dist = d;
                    cur = cid;
                }
            }
        }
    }
    cur
}
