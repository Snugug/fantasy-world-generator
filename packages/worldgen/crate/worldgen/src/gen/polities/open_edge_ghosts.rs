//! Off-map 2D Poisson-disk continuum phantom blockers (`OpenEdgeGhosts`) and shared clipped-frame
//! apron point emitters along dry rectangular map borders.
//!
//! Used directly by capital and rural-site placement (where candidates are partitioned across
//! distinct cultural or kind buckets), and shares the dry-stretch / corner-quadrant emitters with
//! [`super::open_edge_super_domain`] for joint super-domain settlement placement.

use super::open_edge::OpenEdgeField;
use crate::core::{create_prng, derive_seed, haversine_meters, GeoBounds, MeshGraph, Prng, WorldCells, WorldState};
use std::f64::consts::PI;

const DEG_TO_RAD: f64 = PI / 180.0;

/// Off-map 2D Poisson-disk continuum phantom blocker coordinates (`[lon, lat]`) outside clipped
/// dry borders.
pub struct OpenEdgeGhosts {
    coords: Vec<[f64; 2]>,
}

impl OpenEdgeGhosts {
    #[inline]
    pub const fn empty() -> Self {
        Self { coords: Vec::new() }
    }

    /// Builds a flush-outside 2D Poisson-disk off-map continuation (`d_out ∈ [0, 1.25 * spacing]`)
    /// along every clipped dry frame stretch and dry corner quadrant (strictly outside the frame
    /// so no empty interior moat is carved).
    pub fn build_continuum(
        state: &WorldState,
        open_edge: &OpenEdgeField,
        spacing_m: f64,
        seed_tag: &str,
    ) -> Self {
        if !open_edge.has_open_edge() || spacing_m <= 0.0 {
            return Self::empty();
        }
        let (mesh, cells, bounds) = (&state.mesh, &state.cells, &state.meta.bounds);
        let (sides, dry_corners) = collect_dry_frame_sides(mesh, cells, bounds);
        if sides.iter().all(|s| s.is_empty()) {
            return Self::empty();
        }
        let mut rng = create_prng(derive_seed(state.meta.world_seed as f64, seed_tag));
        let radius = state.meta.planet_radius_meters;
        let m_per_deg_lat = radius * DEG_TO_RAD;
        let cell_span_m = open_edge.cell_span_m();
        let dart_step = (spacing_m * 0.34).max(cell_span_m * 0.65);
        let max_out = spacing_m * 1.25;
        let mut darts = Vec::new();
        for (side_idx, cells_on_side) in sides.iter().enumerate() {
            emit_side_points(mesh, bounds, cells_on_side, side_idx, cell_span_m, dart_step, 0.0, max_out, m_per_deg_lat, &mut rng, &mut darts);
        }
        emit_corner_points(bounds, dry_corners, dart_step, 0.0, max_out, m_per_deg_lat, &mut rng, &mut darts);
        shuffle_points(&mut darts, &mut rng);
        Self { coords: pack_poisson_points(&darts, spacing_m, radius) }
    }

    #[inline]
    pub fn blocks_cell(&self, mesh: &MeshGraph, c: usize, min_dist_m: f64, planet_radius_m: f64) -> bool {
        if self.coords.is_empty() || min_dist_m <= 0.0 {
            return false;
        }
        self.blocks_lon_lat(mesh.cell_lon[c] as f64, mesh.cell_lat[c] as f64, min_dist_m, planet_radius_m)
    }

    #[inline]
    pub fn blocks_lon_lat(&self, lon: f64, lat: f64, min_dist_m: f64, planet_radius_m: f64) -> bool {
        if self.coords.is_empty() || min_dist_m <= 0.0 {
            return false;
        }
        let m_per_deg_lat = DEG_TO_RAD * planet_radius_m;
        for &[glon, glat] in &self.coords {
            if (lat - glat).abs() * m_per_deg_lat * 0.999 >= min_dist_m {
                continue;
            }
            if haversine_meters(lon, lat, glon, glat, planet_radius_m) < min_dist_m {
                return true;
            }
        }
        false
    }
}

/// Groups dry map-frame cells by the frame side(s) their vertices touch:
/// `[0 = West, 1 = East, 2 = South, 3 = North]` and dry corner flags `[SW, NW, SE, NE]`.
pub(crate) fn collect_dry_frame_sides(mesh: &MeshGraph, cells: &WorldCells, bounds: &GeoBounds) -> ([Vec<usize>; 4], [bool; 4]) {
    let n = mesh.cell_count as usize;
    let eps_lon = (bounds.max_lon - bounds.min_lon) * 1e-4;
    let eps_lat = (bounds.max_lat - bounds.min_lat) * 1e-4;
    let mut sides: [Vec<usize>; 4] = [Vec::new(), Vec::new(), Vec::new(), Vec::new()];
    let mut dry_corners = [false; 4];

    for c in 0..n {
        if mesh.cell_boundary_flags[c] != 1
            || cells.waterbody_id[c] != -1
            || (cells.elevation_meters[c] as f64) < 0.0
        {
            continue;
        }
        let vs = mesh.cell_vertex_offsets[c] as usize;
        let ve = mesh.cell_vertex_offsets[c + 1] as usize;
        let mut hit = [false; 4];
        for vi in vs..ve {
            let vid = mesh.cell_vertex_ids[vi] as usize;
            let lon = mesh.vertex_lon[vid] as f64;
            let lat = mesh.vertex_lat[vid] as f64;
            if (lon - bounds.min_lon).abs() <= eps_lon { hit[0] = true; }
            if (bounds.max_lon - lon).abs() <= eps_lon { hit[1] = true; }
            if (lat - bounds.min_lat).abs() <= eps_lat { hit[2] = true; }
            if (bounds.max_lat - lat).abs() <= eps_lat { hit[3] = true; }
        }
        for s in 0..4 {
            if hit[s] { sides[s].push(c); }
        }
        if hit[0] && hit[2] { dry_corners[0] = true; }
        if hit[0] && hit[3] { dry_corners[1] = true; }
        if hit[1] && hit[2] { dry_corners[2] = true; }
        if hit[1] && hit[3] { dry_corners[3] = true; }
    }
    (sides, dry_corners)
}

fn dry_stretches_deg(
    mesh: &MeshGraph,
    cells_on_side: &[usize],
    side_idx: usize,
    cell_span_m: f64,
    m_per_deg_lat: f64,
) -> Vec<(f64, f64, f64)> {
    let is_we = side_idx < 2;
    let mut ordered: Vec<(f64, f64)> = cells_on_side
        .iter()
        .map(|&c| {
            let (lon, lat) = (mesh.cell_lon[c] as f64, mesh.cell_lat[c] as f64);
            if is_we { (lat, lon) } else { (lon, lat) }
        })
        .collect();
    ordered.sort_by(|a, b| a.0.total_cmp(&b.0));
    let max_gap_m = cell_span_m * 3.0;
    let mut stretches = Vec::new();
    let (mut run_start, mut run_end) = (ordered[0].0, ordered[0].0);
    let mut ref_lat = if is_we { ordered[0].0 } else { ordered[0].1 };
    for &(coord, other) in &ordered[1..] {
        let lat = if is_we { coord } else { other };
        let m_per_deg = if is_we { m_per_deg_lat } else { m_per_deg_lat * (lat * DEG_TO_RAD).cos().max(0.15) };
        if (coord - run_end) * m_per_deg > max_gap_m {
            stretches.push((run_start, run_end, ref_lat));
            run_start = coord;
            ref_lat = lat;
        }
        run_end = coord;
    }
    stretches.push((run_start, run_end, ref_lat));
    stretches
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn emit_side_points(
    mesh: &MeshGraph,
    bounds: &GeoBounds,
    cells_on_side: &[usize],
    side_idx: usize,
    cell_span_m: f64,
    step_m: f64,
    min_out: f64,
    max_out: f64,
    m_per_deg_lat: f64,
    rng: &mut Prng,
    out: &mut Vec<[f64; 2]>,
) {
    if cells_on_side.is_empty() || max_out <= min_out {
        return;
    }
    let is_we = side_idx < 2;
    let span_d = max_out - min_out;
    let n_depth = ((span_d / step_m).ceil() as usize).max(1);
    for (deg0, deg1, ref_lat) in dry_stretches_deg(mesh, cells_on_side, side_idx, cell_span_m, m_per_deg_lat) {
        let m_per_deg_along = if is_we { m_per_deg_lat } else { m_per_deg_lat * (ref_lat * DEG_TO_RAD).cos().max(0.15) };
        let len_m = ((deg1 - deg0) * m_per_deg_along).max(cell_span_m);
        let n_along = ((len_m / step_m).ceil() as usize).max(1);
        for ia in 0..n_along {
            let coord = deg0 + (deg1 - deg0) * ((ia as f64 + rng.next_unit()) / n_along as f64);
            let lat_here = if is_we { coord } else { ref_lat };
            let m_per_deg_lon = m_per_deg_lat * (lat_here * DEG_TO_RAD).cos().max(0.15);
            for id in 0..n_depth {
                let d_out = min_out + ((id as f64 + rng.next_unit()) / n_depth as f64) * span_d;
                let pt = match side_idx {
                    0 => [bounds.min_lon - d_out / m_per_deg_lon, coord],
                    1 => [bounds.max_lon + d_out / m_per_deg_lon, coord],
                    2 => [coord, bounds.min_lat - d_out / m_per_deg_lat],
                    _ => [coord, bounds.max_lat + d_out / m_per_deg_lat],
                };
                out.push(pt);
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn emit_corner_points(
    bounds: &GeoBounds,
    dry_corners: [bool; 4],
    step_m: f64,
    min_out: f64,
    max_out: f64,
    m_per_deg_lat: f64,
    rng: &mut Prng,
    out: &mut Vec<[f64; 2]>,
) {
    if max_out <= min_out {
        return;
    }
    let specs: [(bool, f64, f64, f64, f64); 4] = [
        (dry_corners[0], bounds.min_lon, -1.0, bounds.min_lat, -1.0),
        (dry_corners[1], bounds.min_lon, -1.0, bounds.max_lat, 1.0),
        (dry_corners[2], bounds.max_lon, 1.0, bounds.min_lat, -1.0),
        (dry_corners[3], bounds.max_lon, 1.0, bounds.max_lat, 1.0),
    ];
    let span_d = max_out - min_out;
    let n_side = ((span_d / step_m).ceil() as usize).max(1);
    for (active, clon, sx, clat, sy) in specs {
        if !active {
            continue;
        }
        let m_per_deg_lon = m_per_deg_lat * (clat * DEG_TO_RAD).cos().max(0.15);
        for ix in 0..n_side {
            for iy in 0..n_side {
                let d_we = min_out + ((ix as f64 + rng.next_unit()) / n_side as f64) * span_d;
                let d_ns = min_out + ((iy as f64 + rng.next_unit()) / n_side as f64) * span_d;
                out.push([clon + sx * d_we / m_per_deg_lon, clat + sy * d_ns / m_per_deg_lat]);
            }
        }
    }
}

fn shuffle_points(pts: &mut [[f64; 2]], rng: &mut Prng) {
    let mut i = pts.len();
    while i > 1 {
        i -= 1;
        let j = (rng.next_unit() * (i + 1) as f64).floor() as usize;
        pts.swap(i, j.min(i));
    }
}

fn pack_poisson_points(darts: &[[f64; 2]], spacing_m: f64, planet_radius_m: f64) -> Vec<[f64; 2]> {
    let m_per_deg_lat = DEG_TO_RAD * planet_radius_m;
    let mut accepted: Vec<[f64; 2]> = Vec::new();
    for &pt in darts {
        let too_close = accepted.iter().any(|&[ax, ay]| {
            (pt[1] - ay).abs() * m_per_deg_lat * 0.999 < spacing_m
                && haversine_meters(pt[0], pt[1], ax, ay, planet_radius_m) < spacing_m
        });
        if !too_close {
            accepted.push(pt);
        }
    }
    accepted
}
