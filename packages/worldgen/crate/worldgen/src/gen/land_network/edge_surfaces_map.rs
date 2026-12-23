//! Half-edge-mirrored road surface map (`EdgeSurfaces`) extracted from `edge_surfaces.rs`.

use super::edge_surfaces::RoadSurface;
use crate::gen::road_graph::RoadEdgeKey;
use std::ops::Deref;
use std::sync::Arc;
use std::collections::BTreeMap;

fn surface_code(s: RoadSurface) -> u8 {
    match s {
        RoadSurface::Trail => 1,
        RoadSurface::UnpavedRoad => 2,
        RoadSurface::PavedRoad => 3,
    }
}

fn surface_of_code(c: u8) -> Option<RoadSurface> {
    match c {
        1 => Some(RoadSurface::Trail),
        2 => Some(RoadSurface::UnpavedRoad),
        3 => Some(RoadSurface::PavedRoad),
        _ => None,
    }
}

const GRID_DIM: usize = 32;
const GRID_CELLS: usize = GRID_DIM * GRID_DIM;
const GRID_WORDS: usize = GRID_CELLS / 64;

/// Shared immutable `32x32` spatial bucketing for a mesh's cell centers.
#[derive(Clone, Debug)]
struct SurfaceSpatialGrid {
    min_lon: f64,
    inv_lon: f64,
    min_lat: f64,
    inv_lat: f64,
    cell_bucket: Arc<[u16]>,
}

impl SurfaceSpatialGrid {
    fn from_mesh(mesh: &crate::core::MeshGraph) -> Self {
        let n = mesh.cell_count as usize;
        let (mut min_lon, mut max_lon) = (f64::INFINITY, f64::NEG_INFINITY);
        let (mut min_lat, mut max_lat) = (f64::INFINITY, f64::NEG_INFINITY);
        for c in 0..n {
            let (lon, lat) = (mesh.cell_lon[c] as f64, mesh.cell_lat[c] as f64);
            min_lon = min_lon.min(lon);
            max_lon = max_lon.max(lon);
            min_lat = min_lat.min(lat);
            max_lat = max_lat.max(lat);
        }
        let inv_lon = if max_lon > min_lon { GRID_DIM as f64 / (max_lon - min_lon) } else { 0.0 };
        let inv_lat = if max_lat > min_lat { GRID_DIM as f64 / (max_lat - min_lat) } else { 0.0 };
        let mut buckets = Vec::with_capacity(n);
        for c in 0..n {
            let bx = (((mesh.cell_lon[c] as f64 - min_lon) * inv_lon).floor() as isize).clamp(0, (GRID_DIM - 1) as isize) as u16;
            let by = (((mesh.cell_lat[c] as f64 - min_lat) * inv_lat).floor() as isize).clamp(0, (GRID_DIM - 1) as isize) as u16;
            buckets.push(by * (GRID_DIM as u16) + bx);
        }
        Self { min_lon, inv_lon, min_lat, inv_lat, cell_bucket: Arc::from(buckets) }
    }

    #[inline]
    fn box_range(&self, bbox: [f64; 4]) -> (usize, usize, usize, usize) {
        let max_i = (GRID_DIM - 1) as isize;
        let x0 = (((bbox[0] - self.min_lon) * self.inv_lon).floor() as isize - 1).clamp(0, max_i) as usize;
        let x1 = (((bbox[1] - self.min_lon) * self.inv_lon).floor() as isize + 1).clamp(0, max_i) as usize;
        let y0 = (((bbox[2] - self.min_lat) * self.inv_lat).floor() as isize - 1).clamp(0, max_i) as usize;
        let y1 = (((bbox[3] - self.min_lat) * self.inv_lat).floor() as isize + 1).clamp(0, max_i) as usize;
        (x0, x1, y0, y1)
    }
}

/// A network's road surfaces by edge key (a JS `Map` subclass), also kept by mesh half-edge.
/// Reads go through `Deref` to the map (insertion order = the TS Map's); writes through
/// `set` / `delete` / `clear`, which keep the half-edge mirror.
#[derive(Clone, Debug)]
pub struct EdgeSurfaces {
    map: BTreeMap<RoadEdgeKey, RoadSurface>,
    by_half_edge: Vec<u8>,
    offsets: Arc<[u32]>,
    ids: Arc<[u32]>,
    cell_count: usize,
    counts: [u32; 4],
    grid: SurfaceSpatialGrid,
    bucket_counts: Box<[[u16; GRID_CELLS]; 2]>,
    bucket_bits: [[u64; GRID_WORDS]; 2],
}

impl Deref for EdgeSurfaces {
    type Target = BTreeMap<RoadEdgeKey, RoadSurface>;
    fn deref(&self) -> &Self::Target {
        &self.map
    }
}

impl EdgeSurfaces {
    pub fn new(mesh: &crate::core::MeshGraph) -> Self {
        EdgeSurfaces {
            map: BTreeMap::new(),
            by_half_edge: vec![0; mesh.cell_neighbor_ids.len()],
            offsets: Arc::from(&mesh.cell_neighbor_offsets[..]),
            ids: Arc::from(&mesh.cell_neighbor_ids[..]),
            cell_count: mesh.cell_count as usize,
            counts: [0; 4],
            grid: SurfaceSpatialGrid::from_mesh(mesh),
            bucket_counts: Box::new([[0; GRID_CELLS]; 2]),
            bucket_bits: [[0; GRID_WORDS]; 2],
        }
    }

    /// Creates an empty `EdgeSurfaces` sharing `self`'s immutable mesh offset/neighbor `Arc` slices.
    pub fn new_sharing(&self) -> Self {
        EdgeSurfaces {
            map: BTreeMap::new(),
            by_half_edge: vec![0; self.by_half_edge.len()],
            offsets: Arc::clone(&self.offsets),
            ids: Arc::clone(&self.ids),
            cell_count: self.cell_count,
            counts: [0; 4],
            grid: self.grid.clone(),
            bucket_counts: Box::new([[0; GRID_CELLS]; 2]),
            bucket_bits: [[0; GRID_WORDS]; 2],
        }
    }

    #[inline]
    fn road_slot(s: RoadSurface) -> Option<usize> {
        match s {
            RoadSurface::UnpavedRoad => Some(0),
            RoadSurface::PavedRoad => Some(1),
            RoadSurface::Trail => None,
        }
    }

    #[inline]
    fn bump_bucket(&mut self, slot: usize, cell: usize, delta: i32) {
        if cell >= self.cell_count {
            return;
        }
        let b = self.grid.cell_bucket[cell] as usize;
        let cnt = &mut self.bucket_counts[slot][b];
        if delta > 0 {
            if *cnt == 0 {
                self.bucket_bits[slot][b >> 6] |= 1u64 << (b & 63);
            }
            *cnt = cnt.saturating_add(1);
        } else if *cnt > 0 {
            *cnt -= 1;
            if *cnt == 0 {
                self.bucket_bits[slot][b >> 6] &= !(1u64 << (b & 63));
            }
        }
    }

    fn mirror(&mut self, key: RoadEdgeKey, code: u8) {
        let (u, v) = key;
        if !(u < self.cell_count && v < self.cell_count) {
            return;
        }
        for i in self.offsets[u] as usize..self.offsets[u + 1] as usize {
            if self.ids[i] as usize == v {
                self.by_half_edge[i] = code;
            }
        }
        for i in self.offsets[v] as usize..self.offsets[v + 1] as usize {
            if self.ids[i] as usize == u {
                self.by_half_edge[i] = code;
            }
        }
    }

    pub fn set(&mut self, key: RoadEdgeKey, surface: RoadSurface) {
        let code = surface_code(surface);
        if let Some(prev) = self.map.insert(key, surface) {
            if prev == surface {
                return;
            }
            self.counts[surface_code(prev) as usize] -= 1;
            if let Some(slot) = Self::road_slot(prev) {
                self.bump_bucket(slot, key.0, -1);
                self.bump_bucket(slot, key.1, -1);
            }
        }
        self.counts[code as usize] += 1;
        if let Some(slot) = Self::road_slot(surface) {
            self.bump_bucket(slot, key.0, 1);
            self.bump_bucket(slot, key.1, 1);
        }
        self.mirror(key, code);
    }

    #[inline]
    pub fn has_surface(&self, surface: RoadSurface) -> bool {
        self.counts[surface_code(surface) as usize] > 0
    }

    /// True if any edge of `surface` (`UnpavedRoad` or `PavedRoad`) has an endpoint within `bbox`
    /// (with a 1-bucket margin so edges near bucket borders are never missed).
    pub fn has_surface_in_box(&self, surface: RoadSurface, bbox: [f64; 4]) -> bool {
        if !self.has_surface(surface) {
            return false;
        }
        let Some(slot) = Self::road_slot(surface) else { return true };
        let (x0, x1, y0, y1) = self.grid.box_range(bbox);
        let row_mask = (((1u64 << (x1 - x0 + 1)) - 1) as u32) << x0;
        let bits = &self.bucket_bits[slot];
        for y in y0..=y1 {
            let word = bits[y >> 1];
            let shift = (y & 1) * GRID_DIM;
            if ((word >> shift) as u32) & row_mask != 0 {
                return true;
            }
        }
        false
    }

    pub fn has(&self, key: &RoadEdgeKey) -> bool {
        self.map.contains_key(key)
    }

    /// `get(key)` by value. When the key's cells are mesh neighbours the half-edge mirror (kept
    /// equal to the map by `set` / `delete` / `clear`) answers without hashing.
    #[inline]
    pub fn surface_of_key(&self, key: &RoadEdgeKey) -> Option<RoadSurface> {
        let (u, v) = *key;
        if u < v && v < self.cell_count {
            for i in self.offsets[u] as usize..self.offsets[u + 1] as usize {
                if self.ids[i] as usize == v {
                    return surface_of_code(self.by_half_edge[i]);
                }
            }
        }
        self.map.get(key).copied()
    }

    /// O(1) encoded surface for mesh half-edge `he`: `0` = none, `1` = trail, `2` = unpaved, `3` = paved.
    #[inline]
    pub fn code_of_he(&self, he: usize) -> u8 {
        self.by_half_edge[he]
    }

    /// The surface of the edge that half-edge `i` (from `u` to its neighbour `v`) lies on.
    pub fn of_step(&self, u: usize, v: usize, i: usize) -> Option<RoadSurface> {
        if self.ids.get(i).map(|&x| x as usize) != Some(v) || i < self.offsets[u] as usize || i >= self.offsets[u + 1] as usize {
            return self.map.get(&crate::gen::road_graph::road_edge_key(u, v)).copied();
        }
        surface_of_code(self.by_half_edge[i])
    }
}
