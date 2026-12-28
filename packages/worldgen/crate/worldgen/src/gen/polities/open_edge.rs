//! Clipped map-frame boundary detection and Ripley isotropic edge-correction geometry shared by
//! settlement placement, coastal/shoreline anchoring, and rural economy site placement.
//!
//! On closed-boundary templates (`continents`, `pangea`, `archipelago`, `shattered`, `volcano`,
//! etc.), every map-frame cell is ocean so [`OpenEdgeField::has_open_edge`] is `false` and all
//! queries short-circuit to no-ops (`1.0` / `false` / `INFINITY`). On open-boundary templates
//! where dry land meets the rectangular map frame, this field tracks the geodesic distance along
//! dry land to clipped west/east and north/south frame edges so placement never crowds onto
//! arbitrary rectangular crop lines while keeping authentic ocean coastlines untouched.

use crate::core::{haversine_meters, GeoBounds, MeshGraph, WorldCells, WorldState};
use crate::gen::min_heap::MinHeap;
use std::f64::consts::PI;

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

/// Fraction of a unit circle lying on one side of a straight line at signed distance `t` (`0..=1`).
/// Equal to `0.5` at `t = 0` (center on the cut line) and `1.0` for `t >= 1` (`C¹`-smooth at 1).
#[inline]
fn half_plane_disk_fraction(d_edge_m: f64, radius_m: f64) -> f64 {
    if !d_edge_m.is_finite() || radius_m <= 0.0 || d_edge_m >= radius_m {
        return 1.0;
    }
    let t = (d_edge_m / radius_m).clamp(0.0, 1.0);
    let outside = (t.acos() - t * (1.0 - t * t).max(0.0).sqrt()) / PI;
    (1.0 - outside).clamp(0.5, 1.0)
}

/// Per-cell geodesic distances (meters) over dry land to clipped west/east and north/south map
/// frame edges. Empty when no dry cell touches the rectangular map border.
pub struct OpenEdgeField {
    has_open_edge: bool,
    frame_clear_m: f64,
    dist_we_m: Vec<f32>,
    dist_ns_m: Vec<f32>,
}

/// Shortest geographic span (width or height, in meters) across the map bounds.
pub fn map_short_span_meters(state: &WorldState) -> f64 {
    let b = &state.meta.bounds;
    let r = state.meta.planet_radius_meters;
    let mid_lon = (b.min_lon + b.max_lon) * 0.5;
    let mid_lat = (b.min_lat + b.max_lat) * 0.5;
    let w = haversine_meters(b.min_lon, mid_lat, b.max_lon, mid_lat, r);
    let h = haversine_meters(mid_lon, b.min_lat, mid_lon, b.max_lat, r);
    w.min(h)
}

impl OpenEdgeField {
    /// Builds the bounded open-edge distance field out to `max_reach_m` from all clipped dry
    /// map-frame cells, with physical clipped-border clearance `frame_clear_m`. Returns a
    /// zero-allocation no-op field when no dry cell touches the frame.
    pub fn build(state: &WorldState, max_reach_m: f64, frame_clear_m: f64) -> Self {
        let (mesh, cells, bounds) = (&state.mesh, &state.cells, &state.meta.bounds);
        let n = mesh.cell_count as usize;
        let (seeds_we, seeds_ns) = classify_dry_frame_seeds(mesh, cells, bounds);
        if seeds_we.is_empty() && seeds_ns.is_empty() {
            return Self { has_open_edge: false, frame_clear_m: 0.0, dist_we_m: Vec::new(), dist_ns_m: Vec::new() };
        }
        let radius = state.meta.planet_radius_meters;
        let reach = max_reach_m + frame_clear_m;
        let dist_we_m = bounded_dry_dijkstra(mesh, cells, &seeds_we, reach, radius, n);
        let dist_ns_m = bounded_dry_dijkstra(mesh, cells, &seeds_ns, reach, radius, n);
        Self { has_open_edge: true, frame_clear_m, dist_we_m, dist_ns_m }
    }

    #[inline]
    pub fn has_open_edge(&self) -> bool {
        self.has_open_edge
    }

    /// True when dry cell `c` lies directly on the clipped rectangular map frame (`hop 0`) or
    /// within the physical clipped-frame clearance `frame_clear_m` of a clipped dry map border.
    #[inline]
    pub fn is_in_clipped_margin(&self, c: usize) -> bool {
        if !self.has_open_edge {
            return false;
        }
        let d = self.dist_we_m[c].min(self.dist_ns_m[c]) as f64;
        d == 0.0 || d < self.frame_clear_m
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

    /// Exact Ripley isotropic equal-area spacing multiplier `1 / sqrt(f_in_map)` for a spacing
    /// disk of radius `spacing_m` centered at cell `c`, measured relative to the effective
    /// placement boundary (`frame_clear_m`). Conserves effective in-map exclusion area near
    /// clipped straight edges (`1.0` -> `1.414`) and corners (`1.0` -> `2.0`), eliminating
    /// hard-wall circle-packing crystallization along rectangular map boundaries.
    #[inline]
    pub fn ripley_multiplier(&self, c: usize, spacing_m: f64) -> f64 {
        if !self.has_open_edge || spacing_m <= 0.0 {
            return 1.0;
        }
        let d_we = (self.dist_we_m[c] as f64 - self.frame_clear_m).max(0.0);
        let d_ns = (self.dist_ns_m[c] as f64 - self.frame_clear_m).max(0.0);
        let f_we = half_plane_disk_fraction(d_we, spacing_m);
        let f_ns = half_plane_disk_fraction(d_ns, spacing_m);
        let in_map_frac = (f_we * f_ns).max(0.25);
        1.0 / in_map_frac.sqrt()
    }

    /// Smooth `C¹` Hermite suitability factor in `[floor, 1.0]` reflecting reduced in-map
    /// catchment/hinterland near clipped dry map borders (`1.0` everywhere beyond `taper_m` of
    /// the effective boundary and on all closed-boundary templates).
    #[inline]
    pub fn suitability_factor(&self, c: usize, taper_m: f64, floor: f64) -> f64 {
        if !self.has_open_edge || taper_m <= 0.0 {
            return 1.0;
        }
        let d_raw = self.edge_dist_meters(c);
        if !d_raw.is_finite() {
            return 1.0;
        }
        let d = (d_raw - self.frame_clear_m).max(0.0);
        if d >= taper_m {
            return 1.0;
        }
        let u = (d / taper_m).clamp(0.0, 1.0);
        let smooth = u * u * (3.0 - 2.0 * u);
        floor + (1.0 - floor) * smooth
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
    fn half_plane_disk_fraction_matches_exact_geometry() {
        assert!((half_plane_disk_fraction(0.0, 100.0) - 0.5).abs() < 1e-9);
        assert!((half_plane_disk_fraction(100.0, 100.0) - 1.0).abs() < 1e-9);
        assert!((half_plane_disk_fraction(250.0, 100.0) - 1.0).abs() < 1e-9);
        assert!((half_plane_disk_fraction(f64::INFINITY, 100.0) - 1.0).abs() < 1e-9);
        let mid = half_plane_disk_fraction(50.0, 100.0);
        assert!(mid > 0.80 && mid < 0.81, "expected ~0.8045, got {mid}");
    }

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
}
