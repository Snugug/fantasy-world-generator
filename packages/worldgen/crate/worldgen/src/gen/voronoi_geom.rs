//! Port of packages/generator/src/voronoi-geom.ts.

use crate::core::MeshGraph;
use fmg_js::{max, min};
use std::cell::RefCell;
use std::rc::Rc;

/// `SharedVoronoiEdge`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SharedVoronoiEdge {
    pub v0: [f64; 2],
    pub v1: [f64; 2],
    pub midpoint: [f64; 2],
}

/// `getSharedVoronoiEdge`.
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

/// `CellSpatialGrid`.
#[derive(Debug)]
pub struct CellSpatialGrid {
    lon0: f64,
    lat0: f64,
    lon_last: f64,
    lat_last: f64,
    min_lon: f64,
    min_lat: f64,
    inv_step_lon: f64,
    inv_step_lat: f64,
    cols: f64,
    rows: f64,
    bucket_offsets: Vec<u32>,
    bucket_cells: Vec<u32>,
    /// A `Float32Array` in the TS: values are rounded to f32.
    safe_radius_sq: Vec<f32>,
}

thread_local! {
    /// The TS module cache (`WeakMap<MeshGraph, ..>` + `lastGridMesh`): keyed here by the mesh's
    /// cell coordinate buffer and cell count, plus the TS's own first/last coordinate check. The grid
    /// is a pure function of the mesh, so reusing it never changes a result.
    static GRID_CACHE: RefCell<Option<(usize, u32, Rc<CellSpatialGrid>)>> = const { RefCell::new(None) };
}

#[inline]
fn bucket(v: f64, min_v: f64, inv_step: f64, count: f64) -> f64 {
    max(0.0, min(count - 1.0, ((v - min_v) * inv_step).floor()))
}

/// `getCellSpatialGrid`.
fn get_cell_spatial_grid(mesh: &MeshGraph) -> Rc<CellSpatialGrid> {
    let n = mesh.cell_count as usize;
    let key = mesh.cell_lon.as_ptr() as usize;
    let cached = GRID_CACHE.with(|c| c.borrow().as_ref().filter(|(k, cnt, _)| *k == key && *cnt == mesh.cell_count).map(|(_, _, g)| g.clone()));
    if let Some(g) = cached {
        if n > 0
            && g.lon0 == mesh.cell_lon[0] as f64
            && g.lat0 == mesh.cell_lat[0] as f64
            && g.lon_last == mesh.cell_lon[n - 1] as f64
            && g.lat_last == mesh.cell_lat[n - 1] as f64
        {
            return g;
        }
    }
    let lon = |c: usize| mesh.cell_lon[c] as f64;
    let lat = |c: usize| mesh.cell_lat[c] as f64;
    let mut min_lon = f64::INFINITY;
    let mut max_lon = f64::NEG_INFINITY;
    let mut min_lat = f64::INFINITY;
    let mut max_lat = f64::NEG_INFINITY;
    for c in 0..n {
        let x = lon(c);
        let y = lat(c);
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
    let side = max(16.0, min(512.0, (max(1.0, n as f64) * 2.0).sqrt().ceil()));
    let cols = side;
    let rows = side;
    let span_lon = max(1e-6, max_lon - min_lon);
    let span_lat = max(1e-6, max_lat - min_lat);
    let inv_step_lon = cols / span_lon;
    let inv_step_lat = rows / span_lat;
    let cols_u = cols as usize;
    let total_buckets = cols_u * rows as usize;
    let mut counts = vec![0u32; total_buckets];
    let mut cell_bucket = vec![0usize; n];
    for c in 0..n {
        let bx = bucket(lon(c), min_lon, inv_step_lon, cols) as usize;
        let by = bucket(lat(c), min_lat, inv_step_lat, rows) as usize;
        let b = by * cols_u + bx;
        cell_bucket[c] = b;
        counts[b] += 1;
    }
    let mut bucket_offsets = vec![0u32; total_buckets + 1];
    for b in 0..total_buckets {
        bucket_offsets[b + 1] = bucket_offsets[b] + counts[b];
    }
    let mut cursor = bucket_offsets.clone();
    let mut bucket_cells = vec![0u32; n];
    for c in 0..n {
        let idx = cell_bucket[c];
        bucket_cells[cursor[idx] as usize] = c as u32;
        cursor[idx] += 1;
    }
    let mut safe_radius_sq = vec![0f32; n];
    for c in 0..n {
        let cx = lon(c);
        let cy = lat(c);
        let mut min_d2 = f64::INFINITY;
        let s = mesh.cell_neighbor_offsets[c] as usize;
        let e = mesh.cell_neighbor_offsets[c + 1] as usize;
        for i in s..e {
            let nb = mesh.cell_neighbor_ids[i] as usize;
            let dx = lon(nb) - cx;
            let dy = lat(nb) - cy;
            let d2 = dx * dx + dy * dy;
            if d2 < min_d2 {
                min_d2 = d2;
            }
        }
        let bx = bucket(cx, min_lon, inv_step_lon, cols) as usize;
        let by = bucket(cy, min_lat, inv_step_lat, rows) as usize;
        let x0 = bx.saturating_sub(1);
        let x1 = (bx + 1).min(cols_u - 1);
        let y0 = by.saturating_sub(1);
        let y1 = (by + 1).min(rows as usize - 1);
        for ny in y0..=y1 {
            let r_base = ny * cols_u;
            for nx in x0..=x1 {
                let b = r_base + nx;
                let bs = bucket_offsets[b] as usize;
                let be = bucket_offsets[b + 1] as usize;
                for &cid in &bucket_cells[bs..be] {
                    let cid = cid as usize;
                    if cid == c {
                        continue;
                    }
                    let dx = lon(cid) - cx;
                    let dy = lat(cid) - cy;
                    let d2 = dx * dx + dy * dy;
                    if d2 < min_d2 {
                        min_d2 = d2;
                    }
                }
            }
        }
        safe_radius_sq[c] = if min_d2.is_finite() { (min_d2 * 0.249) as f32 } else { 0.0 };
    }
    let built = Rc::new(CellSpatialGrid {
        lon0: if n > 0 { lon(0) } else { 0.0 },
        lat0: if n > 0 { lat(0) } else { 0.0 },
        lon_last: if n > 0 { lon(n - 1) } else { 0.0 },
        lat_last: if n > 0 { lat(n - 1) } else { 0.0 },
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
    GRID_CACHE.with(|c| *c.borrow_mut() = Some((key, mesh.cell_count, built.clone())));
    built
}

/// `findNearestCell(mesh, lon, lat, hintCell = 0)`.
pub fn find_nearest_cell(mesh: &MeshGraph, lon: f64, lat: f64, hint_cell: usize) -> usize {
    let n = mesh.cell_count as usize;
    if n == 0 {
        return 0;
    }
    let clon = |c: usize| mesh.cell_lon[c] as f64;
    let clat = |c: usize| mesh.cell_lat[c] as f64;
    let mut cur = hint_cell.min(n - 1);
    let dx = clon(cur) - lon;
    let dy = clat(cur) - lat;
    let mut best_dist = dx * dx + dy * dy;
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
            let ndx = clon(nb) - lon;
            let ndy = clat(nb) - lat;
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
    let grid = get_cell_spatial_grid(mesh);
    if best_dist <= grid.safe_radius_sq[cur] as f64 {
        return cur;
    }
    let rad = best_dist.sqrt() + 1e-7;
    let min_bx = bucket(lon - rad, grid.min_lon, grid.inv_step_lon, grid.cols) as usize;
    let max_bx = bucket(lon + rad, grid.min_lon, grid.inv_step_lon, grid.cols) as usize;
    let min_by = bucket(lat - rad, grid.min_lat, grid.inv_step_lat, grid.rows) as usize;
    let max_by = bucket(lat + rad, grid.min_lat, grid.inv_step_lat, grid.rows) as usize;
    let cols = grid.cols as usize;
    for by in min_by..=max_by {
        let row_base = by * cols;
        for bx in min_bx..=max_bx {
            let b = row_base + bx;
            let start = grid.bucket_offsets[b] as usize;
            let end = grid.bucket_offsets[b + 1] as usize;
            for &cid in &grid.bucket_cells[start..end] {
                let cid = cid as usize;
                let cdx = clon(cid) - lon;
                let cdy = clat(cid) - lat;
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
