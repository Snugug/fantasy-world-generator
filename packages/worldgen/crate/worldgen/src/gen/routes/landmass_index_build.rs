//! Construction of the spatial index over `state.landmassPolygons` (see `landmass_index_of`).

use super::land_clearance_at::{point_in_ring_2d, LandmassBucketEdge, LandmassPolygonIndex, LandmassRingBox, LANDMASS_GRID_SIZE};
use crate::core::WorldState;
use std::cell::RefCell;

/// The index of a world with no landmass polygons.
fn empty_index() -> LandmassPolygonIndex {
    LandmassPolygonIndex {
        empty: true,
        ring_count: 0,
        rings: Vec::new(),
        min_lon: 0.0,
        min_lat: 0.0,
        max_lon: 0.0,
        max_lat: 0.0,
        inv_step_lon: 1.0,
        inv_step_lat: 1.0,
        step_deg: 1.0,
        size: 1,
        edge_ax: Vec::new(),
        edge_ay: Vec::new(),
        edge_bx: Vec::new(),
        edge_by: Vec::new(),
        bucket_offsets: vec![0; 2],
        bucket_edges: Vec::new(),
        bucket_status: vec![0; 1],
        edge_stamp: RefCell::new((Vec::new(), 0)),
        plain_from: vec![1],
        bucket_entries: Vec::new(),
    }
}

/// The `size` x `size` grid of buckets laid over the map bounds.
struct BucketGrid {
    min_lon: f64,
    min_lat: f64,
    step_lon: f64,
    step_lat: f64,
    inv_step_lon: f64,
    inv_step_lat: f64,
    size: usize,
}

impl BucketGrid {
    fn over_map(state: &WorldState) -> Self {
        let bounds = &state.meta.bounds;
        let size = LANDMASS_GRID_SIZE;
        let step_lon = f64::max(1e-6, bounds.max_lon - bounds.min_lon) / size as f64;
        let step_lat = f64::max(1e-6, bounds.max_lat - bounds.min_lat) / size as f64;
        Self {
            min_lon: bounds.min_lon,
            min_lat: bounds.min_lat,
            step_lon,
            step_lat,
            inv_step_lon: 1.0 / step_lon,
            inv_step_lat: 1.0 / step_lat,
            size,
        }
    }

    fn clamp_bucket(&self, v: f64) -> usize {
        if v < 0.0 {
            0
        } else if v >= self.size as f64 {
            self.size - 1
        } else {
            v as usize
        }
    }

    /// The bucket columns `x0..=x1` and rows `y0..=y1` an edge touches, as `(x0, x1, y0, y1)`.
    fn bucket_range(&self, ax: f64, ay: f64, bx: f64, by: f64) -> (usize, usize, usize, usize) {
        let edge_pad = 1e-9;
        let x0 = self.clamp_bucket(((f64::min(ax, bx) - edge_pad - self.min_lon) * self.inv_step_lon).floor());
        let x1 = self.clamp_bucket(((f64::max(ax, bx) + edge_pad - self.min_lon) * self.inv_step_lon).floor());
        let y0 = self.clamp_bucket(((f64::min(ay, by) - edge_pad - self.min_lat) * self.inv_step_lat).floor());
        let y1 = self.clamp_bucket(((f64::max(ay, by) + edge_pad - self.min_lat) * self.inv_step_lat).floor());
        (x0, x1, y0, y1)
    }
}

/// The bounding box of every landmass ring of 3+ points, and the number of edges they have in all.
fn ring_boxes(state: &WorldState) -> (Vec<LandmassRingBox>, usize) {
    let mut rings: Vec<LandmassRingBox> = Vec::new();
    let mut total_edges = 0usize;
    for (ri, ring) in state.landmass_polygons.iter().enumerate() {
        if ring.len() < 3 {
            continue;
        }
        let mut r_min_x = f64::INFINITY;
        let mut r_min_y = f64::INFINITY;
        let mut r_max_x = f64::NEG_INFINITY;
        let mut r_max_y = f64::NEG_INFINITY;
        for p in ring {
            let (x, y) = (p[0], p[1]);
            if x < r_min_x {
                r_min_x = x;
            }
            if y < r_min_y {
                r_min_y = y;
            }
            if x > r_max_x {
                r_max_x = x;
            }
            if y > r_max_y {
                r_max_y = y;
            }
        }
        rings.push(LandmassRingBox { ring: ri, min_x: r_min_x, min_y: r_min_y, max_x: r_max_x, max_y: r_max_y });
        total_edges += ring.len() - 1;
    }
    (rings, total_edges)
}

/// The ends of every ring edge, and how many edges touch each bucket.
struct RingEdges {
    ax: Vec<f64>,
    ay: Vec<f64>,
    bx: Vec<f64>,
    by: Vec<f64>,
    bucket_counts: Vec<u32>,
}

impl RingEdges {
    fn collect(state: &WorldState, rings: &[LandmassRingBox], total_edges: usize, grid: &BucketGrid) -> Self {
        let size = grid.size;
        let mut edges = Self {
            ax: vec![0.0; total_edges],
            ay: vec![0.0; total_edges],
            bx: vec![0.0; total_edges],
            by: vec![0.0; total_edges],
            bucket_counts: vec![0u32; size * size],
        };
        let mut ei = 0;
        for r in rings {
            let ring = &state.landmass_polygons[r.ring];
            for i in 0..ring.len() - 1 {
                let (ax, ay, bx, by) = (ring[i][0], ring[i][1], ring[i + 1][0], ring[i + 1][1]);
                edges.ax[ei] = ax;
                edges.ay[ei] = ay;
                edges.bx[ei] = bx;
                edges.by[ei] = by;
                let (x0, x1, y0, y1) = grid.bucket_range(ax, ay, bx, by);
                for by_cell in y0..=y1 {
                    let row = by_cell * size;
                    for bx_cell in x0..=x1 {
                        edges.bucket_counts[row + bx_cell] += 1;
                    }
                }
                ei += 1;
            }
        }
        edges
    }

    /// Lists the edges of each bucket: the offsets of each bucket's run, the edge ids, and the
    /// same entries with each edge's ends and first column.
    fn bucket_lists(&self, grid: &BucketGrid) -> (Vec<u32>, Vec<u32>, Vec<LandmassBucketEdge>) {
        let size = grid.size;
        let mut bucket_offsets = vec![0u32; size * size + 1];
        for b in 0..size * size {
            bucket_offsets[b + 1] = bucket_offsets[b] + self.bucket_counts[b];
        }
        let mut cursor = bucket_offsets.clone();
        let mut bucket_edges = vec![0u32; bucket_offsets[size * size] as usize];
        let mut bucket_entries =
            vec![LandmassBucketEdge { ay: 0.0, by: 0.0, ax: 0.0, bx: 0.0, first_col: 0 }; bucket_offsets[size * size] as usize];
        for e in 0..self.ax.len() {
            let (x0, x1, y0, y1) = grid.bucket_range(self.ax[e], self.ay[e], self.bx[e], self.by[e]);
            for by_cell in y0..=y1 {
                let row = by_cell * size;
                for bx_cell in x0..=x1 {
                    let b = row + bx_cell;
                    bucket_edges[cursor[b] as usize] = e as u32;
                    bucket_entries[cursor[b] as usize] =
                        LandmassBucketEdge { ay: self.ay[e], by: self.by[e], ax: self.ax[e], bx: self.bx[e], first_col: x0 as u32 };
                    cursor[b] += 1;
                }
            }
        }
        (bucket_offsets, bucket_edges, bucket_entries)
    }
}

/// Spreads `parity` from bucket `b` to every unclassified (status 255) bucket connected to it.
fn flood_bucket_status(bucket_status: &mut [u8], bfs_queue: &mut [usize], b: usize, parity: u8, size: usize) {
    let mut head = 0;
    let mut tail = 0;
    bfs_queue[tail] = b;
    tail += 1;
    while head < tail {
        let cur = bfs_queue[head];
        head += 1;
        let cx_b = cur % size;
        let cy_b = (cur - cx_b) / size;
        if cx_b > 0 && bucket_status[cur - 1] == 255 {
            bucket_status[cur - 1] = parity;
            bfs_queue[tail] = cur - 1;
            tail += 1;
        }
        if cx_b + 1 < size && bucket_status[cur + 1] == 255 {
            bucket_status[cur + 1] = parity;
            bfs_queue[tail] = cur + 1;
            tail += 1;
        }
        if cy_b > 0 && bucket_status[cur - size] == 255 {
            bucket_status[cur - size] = parity;
            bfs_queue[tail] = cur - size;
            tail += 1;
        }
        if cy_b + 1 < size && bucket_status[cur + size] == 255 {
            bucket_status[cur + size] = parity;
            bfs_queue[tail] = cur + size;
            tail += 1;
        }
    }
}

/// Classifies every bucket: 2 where a coastline edge passes, otherwise 1 inside / 0 outside the
/// landmass (tested once per connected group of edge-free buckets, at a bucket center).
fn classify_buckets(state: &WorldState, rings: &[LandmassRingBox], bucket_counts: &[u32], grid: &BucketGrid) -> Vec<u8> {
    let size = grid.size;
    let mut bucket_status = vec![255u8; size * size];
    for b in 0..size * size {
        if bucket_counts[b] > 0 {
            bucket_status[b] = 2;
        }
    }
    let mut bfs_queue = vec![0usize; size * size];
    for b in 0..size * size {
        if bucket_status[b] != 255 {
            continue;
        }
        let bx0 = b % size;
        let by0 = (b - bx0) / size;
        let cx = grid.min_lon + (bx0 as f64 + 0.5) * grid.step_lon;
        let cy = grid.min_lat + (by0 as f64 + 0.5) * grid.step_lat;
        let mut parity = 0u8;
        for r in rings {
            if cx < r.min_x || cx > r.max_x || cy < r.min_y || cy > r.max_y {
                continue;
            }
            if point_in_ring_2d(cx, cy, &state.landmass_polygons[r.ring]) {
                parity ^= 1;
            }
        }
        bucket_status[b] = parity;
        flood_bucket_status(&mut bucket_status, &mut bfs_queue, b, parity, size);
    }
    bucket_status
}

/// For each bucket, the first column at or after it (in its row) that has no coastline edge
/// (`size` when there is none, or when a ring is not closed).
fn plain_columns(state: &WorldState, rings: &[LandmassRingBox], bucket_status: &[u8], size: usize) -> Vec<i32> {
    let mut rings_closed = true;
    for r in rings {
        let ring = &state.landmass_polygons[r.ring];
        let first = ring[0];
        let last = ring[ring.len() - 1];
        if first[0] != last[0] || first[1] != last[1] {
            rings_closed = false;
        }
    }
    let mut plain_from = vec![0i32; size * size];
    for y in 0..size {
        let mut next = size as i32;
        for x in (0..size).rev() {
            if rings_closed && bucket_status[y * size + x] != 2 {
                next = x as i32;
            }
            plain_from[y * size + x] = next;
        }
    }
    plain_from
}

/// Builds the index over the world's `poly_count` landmass polygons.
pub(super) fn build_landmass_index(state: &WorldState, poly_count: usize) -> LandmassPolygonIndex {
    if poly_count == 0 {
        return empty_index();
    }

    let bounds = &state.meta.bounds;
    let grid = BucketGrid::over_map(state);
    let size = grid.size;
    let (rings, total_edges) = ring_boxes(state);
    let edges = RingEdges::collect(state, &rings, total_edges, &grid);
    let (bucket_offsets, bucket_edges, bucket_entries) = edges.bucket_lists(&grid);
    let bucket_status = classify_buckets(state, &rings, &edges.bucket_counts, &grid);
    let plain_from = plain_columns(state, &rings, &bucket_status, size);

    LandmassPolygonIndex {
        empty: false,
        ring_count: poly_count,
        rings,
        min_lon: bounds.min_lon,
        min_lat: bounds.min_lat,
        max_lon: bounds.max_lon,
        max_lat: bounds.max_lat,
        inv_step_lon: grid.inv_step_lon,
        inv_step_lat: grid.inv_step_lat,
        step_deg: f64::min(grid.step_lon, grid.step_lat),
        size,
        edge_ax: edges.ax,
        edge_ay: edges.ay,
        edge_bx: edges.bx,
        edge_by: edges.by,
        bucket_offsets,
        bucket_edges,
        bucket_status,
        edge_stamp: RefCell::new((vec![0; total_edges], 0)),
        plain_from,
        bucket_entries,
    }
}
