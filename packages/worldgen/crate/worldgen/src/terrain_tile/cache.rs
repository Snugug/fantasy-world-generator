//! Cached Delaunay terrain triangulation + ghost rings + grid index for fast terrain tile rasterization.

use super::escarpment::{build_world_escarpments, WaterfallEscarpmentRecord};
use crate::core::terrain_surface::compute_cell_elevation_gradients::GroundField;
use crate::core::terrain_surface::ground_candidate_ids::GroundCandidateIds;
use crate::core::terrain_surface::ground_candidates_of::{compute_ground_field_with_elev, get_ground_candidates_table};
use crate::core::terrain_surface::volcanic_relief::{
    build_volcano_relief_field, evaluate_volcanic_relief_at_lon_lat, VolcanoReliefField,
};
use crate::core::{GeoBounds, WorldState};
use crate::grid_buckets::GridBuckets;
use crate::gen::triangulation::{Neighbors, Triangulation};
use rayon::prelude::*;
use std::sync::OnceLock;

pub const TERRAIN_TILE_INNER: usize = 256;
pub const TERRAIN_TILE_SKIRT: usize = 2;
pub const TERRAIN_TILE_SIZE: usize = TERRAIN_TILE_INNER + TERRAIN_TILE_SKIRT * 2;

const GRID_DIM: usize = 64;

/// A 64×64 bucket grid over the real cells, for visiting every cell within a radius of a point.
pub struct CellSpatialGrid {
    min_lon: f64,
    min_lat: f64,
    inv_dx: f64,
    inv_dy: f64,
    buckets: GridBuckets<u32>,
}

impl CellSpatialGrid {
    fn build(state: &WorldState) -> Self {
        let b = &state.meta.bounds;
        let inv_dx = GRID_DIM as f64 / (b.max_lon - b.min_lon).max(1e-6);
        let inv_dy = GRID_DIM as f64 / (b.max_lat - b.min_lat).max(1e-6);
        let n = state.mesh.cell_count as usize;
        let bucket_of = |c: usize| {
            let gx = (((state.mesh.cell_lon[c] as f64 - b.min_lon) * inv_dx).floor() as isize)
                .clamp(0, (GRID_DIM - 1) as isize) as usize;
            let gy = (((state.mesh.cell_lat[c] as f64 - b.min_lat) * inv_dy).floor() as isize)
                .clamp(0, (GRID_DIM - 1) as isize) as usize;
            gy * GRID_DIM + gx
        };
        let buckets = GridBuckets::build(GRID_DIM * GRID_DIM, || (0..n).map(|c| (bucket_of(c), c as u32)));
        Self { min_lon: b.min_lon, min_lat: b.min_lat, inv_dx, inv_dy, buckets }
    }

    pub fn for_each_within(&self, state: &WorldState, lon: f64, lat: f64, radius: f64, mut f: impl FnMut(usize, f64)) -> usize {
        let r2 = radius * radius;
        let x0 = (((lon - radius - self.min_lon) * self.inv_dx).floor() as isize).clamp(0, (GRID_DIM - 1) as isize) as usize;
        let x1 = (((lon + radius - self.min_lon) * self.inv_dx).floor() as isize).clamp(0, (GRID_DIM - 1) as isize) as usize;
        let y0 = (((lat - radius - self.min_lat) * self.inv_dy).floor() as isize).clamp(0, (GRID_DIM - 1) as isize) as usize;
        let y1 = (((lat + radius - self.min_lat) * self.inv_dy).floor() as isize).clamp(0, (GRID_DIM - 1) as isize) as usize;
        let mut hits = 0usize;
        let mesh = &state.mesh;
        for gy in y0..=y1 {
            let row = gy * GRID_DIM;
            for gx in x0..=x1 {
                for &cid in self.buckets.of(row + gx) {
                    let c = cid as usize;
                    let dx = mesh.cell_lon[c] as f64 - lon;
                    let dy = mesh.cell_lat[c] as f64 - lat;
                    let d2 = dx * dx + dy * dy;
                    if d2 <= r2 {
                        f(c, d2);
                        hits += 1;
                    }
                }
            }
        }
        hits
    }
}

pub struct TerrainTileCache {
    pub real_cell_count: usize,
    pub pts: Vec<f64>,
    pub elev: Vec<f32>,
    pub base_elev: Vec<f32>,
    pub volcano_relief: VolcanoReliefField,
    pub precip: Vec<f32>,
    pub temp: Vec<f32>,
    pub grad_lon: Vec<f32>,
    pub grad_lat: Vec<f32>,
    pub delaunay: Triangulation,
    /// Neighbours of every triangulated point, for nearest-point lookups.
    pub neighbors: Neighbors,
    pub site_start_tri: Vec<i32>,
    pub ground: GroundField,
    /// Every real cell's ground candidates, as ids.
    pub cand_ids: GroundCandidateIds,
    pub grid: CellSpatialGrid,
    pub avg_spacing: f64,
    pub decay_scale: f64,
    pub min_half_dist_sq: Vec<f64>,
    escarpments: OnceLock<Vec<WaterfallEscarpmentRecord>>,
    pub last_cell: usize,
    pub last_tri: i32,
}

fn sample_ghost_shepard(
    state: &WorldState,
    grid: &CellSpatialGrid,
    gx: f64,
    gy: f64,
    dist_from_bounds: f64,
    avg_spacing: f64,
    span: f64,
) -> (f32, f32, f32) {
    let cells = &state.cells;
    let search_r = (avg_spacing * 3.0).max(dist_from_bounds + avg_spacing * 2.5);
    let soft = 0.5 * avg_spacing * avg_spacing;
    let (mut w_sum, mut e_sum, mut p_sum, mut t_sum) = (0.0, 0.0, 0.0, 0.0);

    let mut hits = grid.for_each_within(state, gx, gy, search_r, |cid, d2| {
        let denom = d2 + soft;
        let w = 1.0 / (denom * denom);
        w_sum += w;
        e_sum += cells.elevation_meters[cid] as f64 * w;
        p_sum += cells.precip_mm[cid] as f64 * w;
        t_sum += cells.temp_mean_c[cid] as f64 * w;
    });
    if hits == 0 {
        hits = grid.for_each_within(state, gx, gy, span * 2.5 + dist_from_bounds, |cid, d2| {
            let denom = d2 + soft;
            let w = 1.0 / (denom * denom);
            w_sum += w;
            e_sum += cells.elevation_meters[cid] as f64 * w;
            p_sum += cells.precip_mm[cid] as f64 * w;
            t_sum += cells.temp_mean_c[cid] as f64 * w;
        });
    }
    if hits == 0 {
        for cid in 0..state.mesh.cell_count as usize {
            let dx = state.mesh.cell_lon[cid] as f64 - gx;
            let dy = state.mesh.cell_lat[cid] as f64 - gy;
            let denom = dx * dx + dy * dy + soft;
            let w = 1.0 / (denom * denom);
            w_sum += w;
            e_sum += cells.elevation_meters[cid] as f64 * w;
            p_sum += cells.precip_mm[cid] as f64 * w;
            t_sum += cells.temp_mean_c[cid] as f64 * w;
        }
    }
    if w_sum <= 0.0 {
        (-2200.0, 400.0, 12.0)
    } else {
        ((e_sum / w_sum) as f32, (p_sum / w_sum) as f32, (t_sum / w_sum) as f32)
    }
}

/// Ghost points on three rings around the map's bounds `b` (`(lon, lat, ring offset)`), so tiles off
/// the map fade into the abyss instead of ending at the hull.
fn ghost_ring_coords(b: &GeoBounds, avg_spacing: f64, decay_scale: f64, span: f64) -> Vec<(f64, f64, f64)> {
    let mut ghost_coords: Vec<(f64, f64, f64)> = Vec::new();
    let mut push_ring = |offset: f64, step: f64| {
        let x0 = b.min_lon - offset;
        let x1 = b.max_lon + offset;
        let y0 = b.min_lat - offset;
        let y1 = b.max_lat + offset;
        let nx = ((x1 - x0) / step).ceil().max(4.0) as usize;
        let ny = ((y1 - y0) / step).ceil().max(4.0) as usize;
        for i in 0..=nx {
            let x = x0 + ((x1 - x0) * i as f64) / nx as f64;
            ghost_coords.push((x, y0, offset));
            ghost_coords.push((x, y1, offset));
        }
        for j in 1..ny {
            let y = y0 + ((y1 - y0) * j as f64) / ny as f64;
            ghost_coords.push((x0, y, offset));
            ghost_coords.push((x1, y, offset));
        }
    };
    push_ring(avg_spacing * 1.15, avg_spacing * 1.25);
    push_ring(avg_spacing * 3.0, avg_spacing * 2.5);
    push_ring(decay_scale * 4.8, (avg_spacing * 4.0).max((span + decay_scale * 9.6) / 6.0));
    ghost_coords
}

/// Cell elevations with the volcanic relief taken off (the relief is added back per pixel).
fn volcano_base_elev(state: &WorldState, volcano_relief: &VolcanoReliefField) -> Vec<f32> {
    let (mesh, cells) = (&state.mesh, &state.cells);
    let mut base_elev = cells.elevation_meters.as_slice().to_vec();
    if !volcano_relief.specs.is_empty() {
        for c in 0..mesh.cell_count as usize {
            let delta = evaluate_volcanic_relief_at_lon_lat(volcano_relief, mesh.cell_lon[c] as f64, mesh.cell_lat[c] as f64);
            if delta > 0.0 {
                base_elev[c] = (cells.elevation_meters[c] as f64 - delta) as f32;
            }
        }
    }
    base_elev
}

/// The triangulated points: the cells, then the ghosts. `[lon, lat]` pairs, elevation, rain,
/// temperature and the ground's gradients (zero at the ghosts).
struct SitePoints {
    pts: Vec<f64>,
    elev: Vec<f32>,
    precip: Vec<f32>,
    temp: Vec<f32>,
    grad_lon: Vec<f32>,
    grad_lat: Vec<f32>,
}

impl SitePoints {
    /// The cells' points, with room for `ghosts` more.
    fn of_cells(state: &WorldState, ground: &GroundField, ghosts: usize) -> Self {
        let (mesh, cells) = (&state.mesh, &state.cells);
        let n = mesh.cell_count as usize;
        let total = n + ghosts;
        let mut p = SitePoints {
            pts: vec![0.0_f64; total * 2],
            elev: vec![0.0_f32; total],
            precip: vec![0.0_f32; total],
            temp: vec![0.0_f32; total],
            grad_lon: vec![0.0_f32; total],
            grad_lat: vec![0.0_f32; total],
        };
        for c in 0..n {
            p.pts[c * 2] = mesh.cell_lon[c] as f64;
            p.pts[c * 2 + 1] = mesh.cell_lat[c] as f64;
            p.elev[c] = cells.elevation_meters[c];
            p.precip[c] = cells.precip_mm[c];
            p.temp[c] = cells.temp_mean_c[c];
        }
        p.grad_lon[..n].copy_from_slice(&ground.grad_lon[..n]);
        p.grad_lat[..n].copy_from_slice(&ground.grad_lat[..n]);
        p
    }

    /// Puts the ghosts at `ghost_coords` after the `n` cells, their values interpolated from the cells.
    fn add_ghosts(&mut self, state: &WorldState, grid: &CellSpatialGrid, ghost_coords: &[(f64, f64, f64)], avg_spacing: f64, span: f64) {
        let n = state.mesh.cell_count as usize;
        let ghost_vals: Vec<(f32, f32, f32)> = ghost_coords
            .par_iter()
            .map(|&(gx, gy, offset)| sample_ghost_shepard(state, grid, gx, gy, offset, avg_spacing, span))
            .collect();
        for (g, (&(gx, gy, _), (ge, gp, gt))) in ghost_coords.iter().zip(ghost_vals).enumerate() {
            let idx = n + g;
            self.pts[idx * 2] = gx;
            self.pts[idx * 2 + 1] = gy;
            self.elev[idx] = ge;
            self.precip[idx] = gp;
            self.temp[idx] = gt;
        }
    }
}

/// A triangle each of the `total` points is a corner of (-1 for none).
fn site_start_triangles(delaunay: &Triangulation, total: usize) -> Vec<i32> {
    let mut site_start_tri = vec![-1i32; total];
    for (e, &v) in delaunay.triangles.iter().enumerate() {
        if site_start_tri[v as usize] == -1 {
            site_start_tri[v as usize] = (e / 3) as i32;
        }
    }
    site_start_tri
}

/// Per real cell (the first `n` points), just under a quarter of the squared distance to its nearest
/// triangulation neighbour: a point that close is nearer it than any other cell.
fn min_half_dist_sq(delaunay: &Triangulation, pts: &[f64], n: usize) -> Vec<f64> {
    let mut min_half_dist_sq = vec![f64::INFINITY; n];
    for tri in delaunay.triangles.chunks_exact(3) {
        let (a, b, c) = (tri[0] as usize, tri[1] as usize, tri[2] as usize);
        let (ax, ay) = (pts[a * 2], pts[a * 2 + 1]);
        let (bx, by) = (pts[b * 2], pts[b * 2 + 1]);
        let (cx, cy) = (pts[c * 2], pts[c * 2 + 1]);
        let dab = (ax - bx) * (ax - bx) + (ay - by) * (ay - by);
        if a < n && dab < min_half_dist_sq[a] { min_half_dist_sq[a] = dab; }
        if b < n && dab < min_half_dist_sq[b] { min_half_dist_sq[b] = dab; }
        let dbc = (bx - cx) * (bx - cx) + (by - cy) * (by - cy);
        if b < n && dbc < min_half_dist_sq[b] { min_half_dist_sq[b] = dbc; }
        if c < n && dbc < min_half_dist_sq[c] { min_half_dist_sq[c] = dbc; }
        let dca = (cx - ax) * (cx - ax) + (cy - ay) * (cy - ay);
        if c < n && dca < min_half_dist_sq[c] { min_half_dist_sq[c] = dca; }
        if a < n && dca < min_half_dist_sq[a] { min_half_dist_sq[a] = dca; }
    }
    for v in &mut min_half_dist_sq {
        *v = if v.is_finite() { *v * 0.249999 } else { 0.0 };
    }
    min_half_dist_sq
}

impl TerrainTileCache {
    pub fn build(state: &WorldState) -> Self {
        let n = state.mesh.cell_count as usize;
        let b = &state.meta.bounds;
        let span_lon = (b.max_lon - b.min_lon).max(1e-3);
        let span_lat = (b.max_lat - b.min_lat).max(1e-3);
        let span = span_lon.max(span_lat);
        let avg_spacing = ((span_lon * span_lat) / n.max(1) as f64).sqrt().max(1e-3);
        let decay_scale = (span * 0.25).max(0.5);
        let ghost_coords = ghost_ring_coords(b, avg_spacing, decay_scale, span);
        let total = n + ghost_coords.len();

        let volcano_relief = build_volcano_relief_field(state);
        let base_elev = volcano_base_elev(state, &volcano_relief);
        let ground = compute_ground_field_with_elev(state, &base_elev);
        let mut sites = SitePoints::of_cells(state, &ground, ghost_coords.len());
        let grid = CellSpatialGrid::build(state);
        sites.add_ghosts(state, &grid, &ghost_coords, avg_spacing, span);

        let delaunay = Triangulation::new(sites.pts.as_chunks::<2>().0);
        let neighbors = delaunay.neighbors(total);
        let site_start_tri = site_start_triangles(&delaunay, total);
        let min_half_dist_sq = min_half_dist_sq(&delaunay, &sites.pts, n);
        let SitePoints { pts, elev, precip, temp, grad_lon, grad_lat } = sites;
        Self {
            real_cell_count: n,
            pts,
            elev,
            base_elev,
            volcano_relief,
            precip,
            temp,
            grad_lon,
            grad_lat,
            delaunay,
            neighbors,
            site_start_tri,
            ground,
            cand_ids: GroundCandidateIds::new(n),
            grid,
            avg_spacing,
            decay_scale,
            min_half_dist_sq,
            escarpments: OnceLock::new(),
            last_cell: 0,
            last_tri: 0,
        }
    }

    pub fn escarpments(&self, state: &WorldState) -> &[WaterfallEscarpmentRecord] {
        self.escarpments.get_or_init(|| build_world_escarpments(state, &self.ground, &get_ground_candidates_table(state), &self.base_elev))
    }
}
