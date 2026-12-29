//! Clipped map-frame boundary detection, stochastic spacing modulation, and micro-site jitter
//! shared by settlement placement, coastal/shoreline anchoring, and rural economy site placement.
//!
//! On closed-boundary templates (`continents`, `pangea`, `archipelago`, `shattered`, `volcano`,
//! etc.), every map-frame cell is ocean so [`OpenEdgeField::has_open_edge`] is `false` and all
//! queries short-circuit to zero-allocation no-ops (`false` / `INFINITY`). On open-boundary
//! templates where dry land meets the rectangular map frame, this field tracks geodesic distance
//! over dry land to clipped west/east and north/south frame edges so clipped `hop = 0` cells
//! compete as virtual super-domain candidates instead of producing clipped border cities or empty
//! moats.

use crate::core::{haversine_meters, GeoBounds, MeshGraph, WorldCells, WorldState};
use crate::gen::min_heap::MinHeap;

/// True when `p` lies on any side of the rectangular map frame `[min_lon, max_lon] x [min_lat, max_lat]`.
#[inline]
pub fn is_point_on_map_frame(p: [f64; 2], bounds: &GeoBounds) -> bool {
    let eps_lon = (bounds.max_lon - bounds.min_lon) * 1e-4;
    let eps_lat = (bounds.max_lat - bounds.min_lat) * 1e-4;
    (p[0] - bounds.min_lon).abs() <= eps_lon
        || (bounds.max_lon - p[0]).abs() <= eps_lon
        || (p[1] - bounds.min_lat).abs() <= eps_lat
        || (bounds.max_lat - p[1]).abs() <= eps_lat
}

/// True when segment `a -> b` runs along the same side of the rectangular map frame (a clipped
/// viewport cut in `landmass_polygons`, NOT a genuine ocean coastline).
#[inline]
pub fn is_edge_on_map_frame(a: [f64; 2], b: [f64; 2], bounds: &GeoBounds) -> bool {
    let eps_lon = (bounds.max_lon - bounds.min_lon) * 1e-4;
    let eps_lat = (bounds.max_lat - bounds.min_lat) * 1e-4;
    ((a[0] - bounds.min_lon).abs() <= eps_lon && (b[0] - bounds.min_lon).abs() <= eps_lon)
        || ((bounds.max_lon - a[0]).abs() <= eps_lon && (bounds.max_lon - b[0]).abs() <= eps_lon)
        || ((a[1] - bounds.min_lat).abs() <= eps_lat && (b[1] - bounds.min_lat).abs() <= eps_lat)
        || ((bounds.max_lat - a[1]).abs() <= eps_lat && (bounds.max_lat - b[1]).abs() <= eps_lat)
}

/// Map geographic area (square meters) across the map bounds.
pub fn map_area_sq_meters(state: &WorldState) -> f64 {
    let b = &state.meta.bounds;
    let r = state.meta.planet_radius_meters;
    let mid_lon = (b.min_lon + b.max_lon) * 0.5;
    let mid_lat = (b.min_lat + b.max_lat) * 0.5;
    let w = haversine_meters(b.min_lon, mid_lat, b.max_lon, mid_lat, r);
    let h = haversine_meters(mid_lon, b.min_lat, mid_lon, b.max_lat, r);
    w * h
}

/// Deterministic unit hash in `[0, 1)` for `(world_seed, salt, key)`.
#[inline]
pub(crate) fn hash_unit(world_seed: u32, salt: u64, key: u64) -> f64 {
    let mut x = (world_seed as u64).wrapping_mul(0x9e37_79b9_7f4a_7c15)
        ^ salt.wrapping_mul(0xbf58_476d_1ce4_e5b9)
        ^ key.wrapping_mul(0x94d0_49bb_1331_11eb);
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    x ^= x >> 31;
    ((x >> 11) as f64) * (1.0 / ((1u64 << 53) as f64))
}

/// Per-candidate deterministic spacing multiplier in `[0.82, 1.18]` (mean `1.0`) used on
/// open-boundary plains to break hard-disk hexagonal crystallization and directional sweep waves
/// while preserving exact target settlement density.
#[inline]
pub fn open_edge_spacing_jitter(world_seed: u32, key: u64) -> f64 {
    0.82 + 0.36 * hash_unit(world_seed, 0x517c_c1b7_2722_0a95, key)
}

/// Small deterministic micro-site suitability tie-breaker in `[-0.085, +0.085]`: preserves all real
/// geographic hierarchy (harbors +0.36, rivers +0.42, confluences +0.26, fall lines ×1.48, biome
/// tiers) while breaking smooth macro-climate gradient sweep waves across uniform plains/deserts
/// so greedy placement cannot crystallize into edge-parallel rows. Shared identically between real
/// in-map cells and virtual super-domain candidates.
#[inline]
pub fn micro_site_jitter(world_seed: u32, key: u64) -> f32 {
    (hash_unit(world_seed, 0xbf58_476d_1ce4_e5b9, key) as f32 - 0.5) * 0.17
}

/// Per-cell geodesic distances (meters) over dry land to clipped west/east and north/south map
/// frame edges. Empty when no dry cell touches the rectangular map border.
pub struct OpenEdgeField {
    has_open_edge: bool,
    cell_span_m: f64,
    frame_clear_m: f64,
    dist_we_m: Vec<f32>,
    dist_ns_m: Vec<f32>,
}

impl OpenEdgeField {
    /// Builds the bounded open-edge distance field out to `max_reach_m` from all clipped dry
    /// map-frame cells, with base clearance `frame_clear_m`. Returns a zero-allocation no-op field
    /// when no dry cell touches the frame.
    pub fn build(state: &WorldState, max_reach_m: f64, frame_clear_m: f64) -> Self {
        let (mesh, cells, bounds) = (&state.mesh, &state.cells, &state.meta.bounds);
        let n = mesh.cell_count as usize;
        let (seeds_we, seeds_ns) = classify_dry_frame_seeds(mesh, cells, bounds);
        if seeds_we.is_empty() && seeds_ns.is_empty() {
            return Self {
                has_open_edge: false,
                cell_span_m: 0.0,
                frame_clear_m: 0.0,
                dist_we_m: Vec::new(),
                dist_ns_m: Vec::new(),
            };
        }
        let radius = state.meta.planet_radius_meters;
        let cell_span_m = (map_area_sq_meters(state) / (n as f64).max(1.0)).sqrt();
        let reach = max_reach_m + frame_clear_m + cell_span_m * 2.0;
        let dist_we_m = bounded_dry_dijkstra(mesh, cells, &seeds_we, reach, radius, n);
        let dist_ns_m = bounded_dry_dijkstra(mesh, cells, &seeds_ns, reach, radius, n);
        Self { has_open_edge: true, cell_span_m, frame_clear_m, dist_we_m, dist_ns_m }
    }

    #[inline]
    pub fn has_open_edge(&self) -> bool {
        self.has_open_edge
    }

    #[inline]
    pub(crate) fn cell_span_m(&self) -> f64 {
        self.cell_span_m
    }

    /// True when dry cell `c` lies directly on the clipped rectangular map frame (`hop = 0`) or
    /// strictly inside an explicit `frame_clear_m` margin. When `frame_clear_m == 0.0`, ONLY
    /// clipped `hop = 0` dry border cells return `true` (zero artificial empty moat!).
    #[inline]
    pub fn is_in_clipped_margin(&self, c: usize) -> bool {
        if !self.has_open_edge {
            return false;
        }
        let d = self.dist_we_m[c].min(self.dist_ns_m[c]) as f64;
        d == 0.0 || (self.frame_clear_m > 0.0 && d < self.frame_clear_m)
    }

    /// Geodesic distance (meters) from `c` to the nearest clipped dry map-frame edge (`INFINITY`
    /// beyond `max_reach_m` or on closed-boundary templates).
    #[inline]
    pub fn edge_dist_meters(&self, c: usize) -> f64 {
        if !self.has_open_edge {
            return f64::INFINITY;
        }
        (self.dist_we_m[c].min(self.dist_ns_m[c])) as f64
    }
}

/// Splits dry boundary cells into those touching the west/east frame and those touching the
/// north/south frame (corner cells belong to both).
fn classify_dry_frame_seeds(mesh: &MeshGraph, cells: &WorldCells, bounds: &GeoBounds) -> (Vec<usize>, Vec<usize>) {
    let n = mesh.cell_count as usize;
    let eps_lon = (bounds.max_lon - bounds.min_lon) * 1e-4;
    let eps_lat = (bounds.max_lat - bounds.min_lat) * 1e-4;
    let mut seeds_we = Vec::new();
    let mut seeds_ns = Vec::new();

    for c in 0..n {
        if mesh.cell_boundary_flags[c] != 1
            || cells.waterbody_id[c] != -1
            || (cells.elevation_meters[c] as f64) < 0.0
        {
            continue;
        }
        let vs = mesh.cell_vertex_offsets[c] as usize;
        let ve = mesh.cell_vertex_offsets[c + 1] as usize;
        let (mut we, mut ns) = (false, false);
        for vi in vs..ve {
            let vid = mesh.cell_vertex_ids[vi] as usize;
            let lon = mesh.vertex_lon[vid] as f64;
            let lat = mesh.vertex_lat[vid] as f64;
            if (lon - bounds.min_lon).abs() <= eps_lon || (bounds.max_lon - lon).abs() <= eps_lon {
                we = true;
            }
            if (lat - bounds.min_lat).abs() <= eps_lat || (bounds.max_lat - lat).abs() <= eps_lat {
                ns = true;
            }
        }
        if we {
            seeds_we.push(c);
        }
        if ns {
            seeds_ns.push(c);
        }
    }
    (seeds_we, seeds_ns)
}

/// Multi-source Dijkstra over dry land cells from `seeds`, stopping once distance exceeds `max_reach_m`.
fn bounded_dry_dijkstra(
    mesh: &MeshGraph,
    cells: &WorldCells,
    seeds: &[usize],
    max_reach_m: f64,
    planet_radius: f64,
    n: usize,
) -> Vec<f32> {
    let mut dist = vec![f32::INFINITY; n];
    if seeds.is_empty() {
        return dist;
    }
    let mut heap = MinHeap::new();
    for &s in seeds {
        dist[s] = 0.0;
        heap.push(s as u32, 0.0);
    }
    while let Some((u, d_u)) = heap.pop() {
        let u = u as usize;
        if d_u > dist[u] as f64 + 1e-3 || d_u >= max_reach_m {
            continue;
        }
        let u_lon = mesh.cell_lon[u] as f64;
        let u_lat = mesh.cell_lat[u] as f64;
        let ns = mesh.cell_neighbor_offsets[u] as usize;
        let ne = mesh.cell_neighbor_offsets[u + 1] as usize;
        for i in ns..ne {
            let v = mesh.cell_neighbor_ids[i] as usize;
            if cells.waterbody_id[v] != -1 || (cells.elevation_meters[v] as f64) < 0.0 {
                continue;
            }
            let step = haversine_meters(u_lon, u_lat, mesh.cell_lon[v] as f64, mesh.cell_lat[v] as f64, planet_radius);
            let nd = d_u + step;
            if nd < dist[v] as f64 && nd <= max_reach_m {
                dist[v] = nd as f32;
                heap.push(v as u32, nd);
            }
        }
    }
    dist
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn map_frame_predicates_distinguish_frame_cuts_from_interior_coasts() {
        let b = GeoBounds { min_lon: -10.0, max_lon: 10.0, min_lat: 30.0, max_lat: 50.0 };
        assert!(is_point_on_map_frame([-10.0, 40.0], &b));
        assert!(is_point_on_map_frame([0.0, 50.0], &b));
        assert!(!is_point_on_map_frame([0.0, 40.0], &b));
        assert!(is_edge_on_map_frame([10.0, 32.0], [10.0, 38.0], &b));
        assert!(!is_edge_on_map_frame([10.0, 32.0], [9.2, 33.0], &b));
        assert!(!is_edge_on_map_frame([-10.0, 30.5], [-9.5, 30.0], &b));
    }

    #[test]
    fn spacing_jitter_is_bounded_and_centered_near_one() {
        let sum: f64 = (0..1024).map(|c| open_edge_spacing_jitter(847939, c)).sum();
        let mean = sum / 1024.0;
        assert!((mean - 1.0).abs() < 0.02, "expected mean ~1.0, got {mean}");
        for c in 0..1024 {
            let j = open_edge_spacing_jitter(847939, c);
            assert!((0.82..=1.18).contains(&j));
        }
    }
}
