//! Deterministic 2D maximal Poisson-disk off-map phantom halo blockers (`OpenEdgeGhosts`) along
//! clipped dry map borders.
//!
//! In an unbounded 2D world viewed through a rectangular map frame, settlements and rural sites
//! outside the placeable dry boundary sit at the exact same 2D Poisson-disk packing density
//! (minimum separation `spacing_m`) as the interior and cast exclusion disks of radius `spacing_m`
//! across the cut line. Sampling a shuffled 2D maximal Poisson-disk continuation at the active
//! packing radius `spacing_m` across the off-map strip `[ -seam_inset(along), +1.25 * spacing_m ]`
//! (flush against the organically warped [`OpenEdgeField`] margin, with zero empty moat) and dry
//! corner quadrants gives near-edge candidates seamless 360-degree packing competition — eliminating
//! both `hop = 1` picket fences and inner-ring standing waves while leaving ocean coastlines and
//! all closed-boundary templates completely untouched.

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
    /// Returns an empty zero-allocation ghost set for closed-boundary maps.
    #[inline]
    pub const fn empty() -> Self {
        Self { coords: Vec::new() }
    }

    /// Generates a true 2D maximal Poisson-disk off-map continuation at active packing radius
    /// `spacing_m`, flush against the organically warped [`OpenEdgeField`] margin along every
    /// clipped dry frame stretch and dry corner quadrant.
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
        let mut darts = Vec::new();
        for (side_idx, cells_on_side) in sides.iter().enumerate() {
            collect_side_darts(
                mesh,
                bounds,
                open_edge,
                cells_on_side,
                side_idx,
                spacing_m,
                cell_span_m,
                m_per_deg_lat,
                &mut rng,
                &mut darts,
            );
        }
        collect_corner_darts(
            bounds,
            open_edge,
            dry_corners,
            spacing_m,
            m_per_deg_lat,
            &mut rng,
            &mut darts,
        );
        shuffle_darts(&mut darts, &mut rng);
        let coords = pack_poisson_darts(state, open_edge, &darts, spacing_m, radius);
        Self { coords }
    }

    /// True if cell `c` falls within `min_dist_m` of any off-map phantom blocker.
    #[inline]
    pub fn blocks_cell(&self, mesh: &MeshGraph, c: usize, min_dist_m: f64, planet_radius_m: f64) -> bool {
        if self.coords.is_empty() || min_dist_m <= 0.0 {
            return false;
        }
        self.blocks_lon_lat(
            mesh.cell_lon[c] as f64,
            mesh.cell_lat[c] as f64,
            min_dist_m,
            planet_radius_m,
        )
    }

    /// True if `(lon, lat)` falls within `min_dist_m` of any off-map phantom blocker.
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
/// `[0 = West (min_lon), 1 = East (max_lon), 2 = South (min_lat), 3 = North (max_lat)]`,
/// plus `[SW, NW, SE, NE]` flags indicating corners where two dry clipped borders meet.
fn collect_dry_frame_sides(mesh: &MeshGraph, cells: &WorldCells, bounds: &GeoBounds) -> ([Vec<usize>; 4], [bool; 4]) {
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
            if (lon - bounds.min_lon).abs() <= eps_lon {
                hit[0] = true;
            }
            if (bounds.max_lon - lon).abs() <= eps_lon {
                hit[1] = true;
            }
            if (lat - bounds.min_lat).abs() <= eps_lat {
                hit[2] = true;
            }
            if (bounds.max_lat - lat).abs() <= eps_lat {
                hit[3] = true;
            }
        }
        for s in 0..4 {
            if hit[s] {
                sides[s].push(c);
            }
        }
        if hit[0] && hit[2] { dry_corners[0] = true; }
        if hit[0] && hit[3] { dry_corners[1] = true; }
        if hit[1] && hit[2] { dry_corners[2] = true; }
        if hit[1] && hit[3] { dry_corners[3] = true; }
    }
    (sides, dry_corners)
}

/// Splits sorted boundary cells along one side into contiguous dry intervals (in degrees) so
/// ocean bays and strait mouths stay completely unblocked.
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
            let lon = mesh.cell_lon[c] as f64;
            let lat = mesh.cell_lat[c] as f64;
            if is_we { (lat, lon) } else { (lon, lat) }
        })
        .collect();
    ordered.sort_by(|a, b| a.0.total_cmp(&b.0));
    let max_gap_m = cell_span_m * 3.0;
    let mut stretches = Vec::new();
    let mut run_start = ordered[0].0;
    let mut run_end = ordered[0].0;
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

/// Emits stratified 2D candidate darts along every contiguous dry stretch on `side_idx`, spanning
/// from the flush inner organic seam (`-seam_inset`) outward to `+1.25 * spacing_m`.
#[allow(clippy::too_many_arguments)]
fn collect_side_darts(
    mesh: &MeshGraph,
    bounds: &GeoBounds,
    open_edge: &OpenEdgeField,
    cells_on_side: &[usize],
    side_idx: usize,
    spacing_m: f64,
    cell_span_m: f64,
    m_per_deg_lat: f64,
    rng: &mut Prng,
    out: &mut Vec<([f64; 2], bool)>,
) {
    if cells_on_side.is_empty() {
        return;
    }
    let is_we = side_idx < 2;
    let dart_step = (spacing_m * 0.34).max(cell_span_m * 0.65);
    let max_out = spacing_m * 1.25;
    for (deg0, deg1, ref_lat) in dry_stretches_deg(mesh, cells_on_side, side_idx, cell_span_m, m_per_deg_lat) {
        let m_per_deg_along = if is_we {
            m_per_deg_lat
        } else {
            m_per_deg_lat * (ref_lat * DEG_TO_RAD).cos().max(0.15)
        };
        let len_m = ((deg1 - deg0) * m_per_deg_along).max(cell_span_m);
        let n_along = ((len_m / dart_step).ceil() as usize).max(1);
        let max_seam = cell_span_m * 2.2;
        let n_depth = (((max_out + max_seam) / dart_step).ceil() as usize).max(2);
        for ia in 0..n_along {
            let a_frac = (ia as f64 + rng.next_unit()) / n_along as f64;
            let coord = deg0 + (deg1 - deg0) * a_frac;
            let lat_here = if is_we { coord } else { ref_lat };
            let m_per_deg_lon = m_per_deg_lat * (lat_here * DEG_TO_RAD).cos().max(0.15);
            let along_m = coord * if is_we { m_per_deg_lat } else { m_per_deg_lon };
            let seam_in = open_edge.seam_inset_m(side_idx, along_m);
            let span_d = max_out + seam_in;
            for id in 0..n_depth {
                let d_out = -seam_in + ((id as f64 + rng.next_unit()) / n_depth as f64) * span_d;
                let pt = match side_idx {
                    0 => [bounds.min_lon - d_out / m_per_deg_lon, coord],
                    1 => [bounds.max_lon + d_out / m_per_deg_lon, coord],
                    2 => [coord, bounds.min_lat - d_out / m_per_deg_lat],
                    _ => [coord, bounds.max_lat + d_out / m_per_deg_lat],
                };
                out.push((pt, d_out < 0.0));
            }
        }
    }
}

/// Emits 2D candidate darts in each dry corner quadrant `[SW, NW, SE, NE]` so corners share the
/// exact same 360-degree Poisson-disk density as edges and interior.
fn collect_corner_darts(
    bounds: &GeoBounds,
    open_edge: &OpenEdgeField,
    dry_corners: [bool; 4],
    spacing_m: f64,
    m_per_deg_lat: f64,
    rng: &mut Prng,
    out: &mut Vec<([f64; 2], bool)>,
) {
    let specs: [(bool, f64, f64, f64, f64, usize, usize); 4] = [
        (dry_corners[0], bounds.min_lon, -1.0, bounds.min_lat, -1.0, 0, 2),
        (dry_corners[1], bounds.min_lon, -1.0, bounds.max_lat, 1.0, 0, 3),
        (dry_corners[2], bounds.max_lon, 1.0, bounds.min_lat, -1.0, 1, 2),
        (dry_corners[3], bounds.max_lon, 1.0, bounds.max_lat, 1.0, 1, 3),
    ];
    let dart_step = (spacing_m * 0.34).max(open_edge.cell_span_m() * 0.65);
    let max_out = spacing_m * 1.25;
    for (active, clon, sx, clat, sy, swe, sns) in specs {
        if !active {
            continue;
        }
        let m_per_deg_lon = m_per_deg_lat * (clat * DEG_TO_RAD).cos().max(0.15);
        let seam_we = open_edge.seam_inset_m(swe, clat * m_per_deg_lat);
        let seam_ns = open_edge.seam_inset_m(sns, clon * m_per_deg_lon);
        let nx = (((max_out + seam_we) / dart_step).ceil() as usize).max(2);
        let ny = (((max_out + seam_ns) / dart_step).ceil() as usize).max(2);
        for ix in 0..nx {
            for iy in 0..ny {
                let d_we = -seam_we + ((ix as f64 + rng.next_unit()) / nx as f64) * (max_out + seam_we);
                let d_ns = -seam_ns + ((iy as f64 + rng.next_unit()) / ny as f64) * (max_out + seam_ns);
                if d_we < 0.0 && d_ns < 0.0 {
                    continue;
                }
                let pt = [clon + sx * d_we / m_per_deg_lon, clat + sy * d_ns / m_per_deg_lat];
                out.push((pt, d_we < 0.0 || d_ns < 0.0));
            }
        }
    }
}

fn shuffle_darts(darts: &mut [([f64; 2], bool)], rng: &mut Prng) {
    let mut i = darts.len();
    while i > 1 {
        i -= 1;
        let j = (rng.next_unit() * (i + 1) as f64).floor() as usize;
        darts.swap(i, j.min(i));
    }
}

/// Accepts shuffled darts subject to minimum separation `spacing_m` (true 2D maximal Poisson-disk
/// packing) while ensuring any inside-frame seam dart stays strictly on dry clipped-margin cells.
fn pack_poisson_darts(
    state: &WorldState,
    open_edge: &OpenEdgeField,
    darts: &[([f64; 2], bool)],
    spacing_m: f64,
    planet_radius_m: f64,
) -> Vec<[f64; 2]> {
    let m_per_deg_lat = DEG_TO_RAD * planet_radius_m;
    let mut accepted: Vec<[f64; 2]> = Vec::new();
    let mut hint = 0usize;
    for &(pt, inside_seam) in darts {
        if inside_seam {
            let c = state.mesh.nearest_cell(pt[0], pt[1], hint);
            hint = c;
            if state.cells.waterbody_id[c] != -1
                || (state.cells.elevation_meters[c] as f64) < 0.0
                || !open_edge.is_in_clipped_margin(c)
            {
                continue;
            }
        }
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
