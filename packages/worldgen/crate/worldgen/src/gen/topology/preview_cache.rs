//! Cached full-resolution canonical mesh, triangle spatial index, screen-space raster lookup,
//! and per-template elevation cache for faithful template previews.

use super::get_blob_power::clamp;
use crate::core::{
    create_world_meta, LandmassTemplate, MapFormatId, MapOrientation, MeshGraph, WorldGenerationOverrides,
    EARTH_RADIUS_METERS,
};
use crate::gen::mesh::{build_mesh, invert_sheet_uv_transform};
use crate::gen::triangulation::{Neighbors, Triangulation};
use crate::grid_buckets::GridBuckets;

/// What uniquely determines the canonical Voronoi mesh before template sculpting:
/// `(seed, format_id, landmass_orientation, target_cell_count)`.
pub(super) type PreviewMeshKey = (u32, MapFormatId, MapOrientation, u32);

/// What uniquely determines pixel-to-cell barycentric sampling on screen:
/// `(mesh_key, width, height, rot_rel, flip_x, flip_y)`.
pub(super) type PreviewRasterKey = (PreviewMeshKey, usize, usize, u8, bool, bool);

/// Canonical mesh and its Delaunay spatial index in `[0, 1]²`, shared across all 14 templates and
/// all screen-space rotations/flips for a given `PreviewMeshKey`.
pub(super) struct PreviewMeshEntry {
    pub(super) mesh: MeshGraph,
    canonical_pts: Vec<f64>,
    delaunay: Triangulation,
    neighbors: Neighbors,
    buckets: GridBuckets<u32>,
}

/// For each output pixel `(px, py)`, the three canonical cells of its containing Delaunay triangle
/// (`tri_c*`) and its barycentric weights on the first two (`tri_w*`).
pub(super) struct PreviewRasterLookup {
    pub(super) tri_c0: Vec<u32>,
    pub(super) tri_c1: Vec<u32>,
    pub(super) tri_c2: Vec<u32>,
    pub(super) tri_w0: Vec<f32>,
    pub(super) tri_w1: Vec<f32>,
}

/// Side of the square grid of buckets used to index canonical Delaunay triangles (`64×64` gives
/// ~15 triangles per bucket on a 32,000-cell mesh).
const BUCKET_DIM: usize = 64;
const MAX_MESH_ENTRIES: usize = 2;
const MAX_RASTER_ENTRIES: usize = 4;
const MAX_ELEV_ENTRIES: usize = 16;

/// Thread-local preview cache storing canonical meshes, raster lookups, and computed elevations.
#[derive(Default)]
pub(super) struct PreviewCache {
    meshes: Vec<(PreviewMeshKey, PreviewMeshEntry)>,
    rasters: Vec<(PreviewRasterKey, PreviewRasterLookup)>,
    elevations: Vec<((PreviewMeshKey, LandmassTemplate), Vec<f32>)>,
}

impl PreviewCache {
    /// Returns the index of `key` in `self.meshes`, building (or reusing `borrowed_mesh`) on miss.
    pub(super) fn ensure_mesh(&mut self, key: PreviewMeshKey, borrowed_mesh: Option<&MeshGraph>) -> usize {
        if let Some(pos) = self.meshes.iter().position(|(k, _)| *k == key) {
            return pos;
        }
        if self.meshes.len() >= MAX_MESH_ENTRIES {
            let (evicted, _) = self.meshes.remove(0);
            self.rasters.retain(|(rk, _)| rk.0 != evicted);
            self.elevations.retain(|((mk, _), _)| *mk != evicted);
        }
        self.meshes.push((key, build_preview_mesh_entry(key, borrowed_mesh)));
        self.meshes.len() - 1
    }

    pub(super) fn mesh_at(&self, idx: usize) -> &PreviewMeshEntry {
        &self.meshes[idx].1
    }

    /// Returns the index of `rkey` in `self.rasters`, building from `self.meshes[mesh_idx]` on miss.
    pub(super) fn ensure_raster(&mut self, mesh_idx: usize, rkey: PreviewRasterKey) -> usize {
        if let Some(pos) = self.rasters.iter().position(|(k, _)| *k == rkey) {
            return pos;
        }
        if self.rasters.len() >= MAX_RASTER_ENTRIES {
            self.rasters.remove(0);
        }
        let (_, w, h, rot_rel, flip_x, flip_y) = rkey;
        let lookup = build_preview_raster_lookup(&self.meshes[mesh_idx].1, w, h, rot_rel, flip_x, flip_y);
        self.rasters.push((rkey, lookup));
        self.rasters.len() - 1
    }

    pub(super) fn raster_at(&self, idx: usize) -> &PreviewRasterLookup {
        &self.rasters[idx].1
    }

    pub(super) fn get_elevation(&self, key: PreviewMeshKey, template: LandmassTemplate) -> Option<&[f32]> {
        self.elevations
            .iter()
            .find(|((mk, tpl), _)| *mk == key && *tpl == template)
            .map(|(_, elev)| elev.as_slice())
    }

    pub(super) fn put_elevation(&mut self, key: PreviewMeshKey, template: LandmassTemplate, elev: Vec<f32>) {
        if let Some(slot) = self.elevations.iter_mut().find(|((mk, tpl), _)| *mk == key && *tpl == template) {
            slot.1 = elev;
            return;
        }
        if self.elevations.len() >= MAX_ELEV_ENTRIES {
            self.elevations.remove(0);
        }
        self.elevations.push(((key, template), elev));
    }
}

/// Builds the full-resolution canonical mesh for `(seed, format_id, landmass_orientation, cells)`.
fn build_canonical_mesh(key: PreviewMeshKey) -> MeshGraph {
    let (seed, format_id, landmass_orientation, target_cell_count) = key;
    let overrides = WorldGenerationOverrides {
        target_cell_count: Some(target_cell_count),
        format_id: Some(format_id),
        orientation: Some(landmass_orientation),
        landmass_orientation: Some(landmass_orientation),
        ..Default::default()
    };
    let meta = create_world_meta(seed as f64, &overrides, EARTH_RADIUS_METERS);
    build_mesh(&meta)
}

/// Flattens canonical `[cu, cv]` positions of `mesh` in `[0, 1]²`.
fn canonical_points(mesh: &MeshGraph) -> Vec<f64> {
    let n = mesh.cell_count as usize;
    let cu = mesh.canonical_cell_u.as_ref().expect("preview mesh has canonical_cell_u");
    let cv = mesh.canonical_cell_v.as_ref().expect("preview mesh has canonical_cell_v");
    let mut pts = vec![0.0_f64; n * 2];
    for c in 0..n {
        pts[c * 2] = cu[c] as f64;
        pts[c * 2 + 1] = cv[c] as f64;
    }
    pts
}

/// Indexes every Delaunay triangle into all `BUCKET_DIM × BUCKET_DIM` cells its AABB overlaps.
fn bucket_triangles(triangles: &[u32], pts: &[f64]) -> GridBuckets<u32> {
    let tri_count = triangles.len() / 3;
    let dim = BUCKET_DIM;
    let dim_f = dim as f64;
    let max_b = (dim - 1) as f64;
    GridBuckets::build(dim * dim, || {
        (0..tri_count).flat_map(move |t| {
            let i0 = triangles[t * 3] as usize;
            let i1 = triangles[t * 3 + 1] as usize;
            let i2 = triangles[t * 3 + 2] as usize;
            let (x0, y0) = (pts[i0 * 2], pts[i0 * 2 + 1]);
            let (x1, y1) = (pts[i1 * 2], pts[i1 * 2 + 1]);
            let (x2, y2) = (pts[i2 * 2], pts[i2 * 2 + 1]);
            let bx0 = clamp((x0.min(x1).min(x2) * dim_f).floor(), 0.0, max_b) as usize;
            let bx1 = clamp((x0.max(x1).max(x2) * dim_f).floor(), 0.0, max_b) as usize;
            let by0 = clamp((y0.min(y1).min(y2) * dim_f).floor(), 0.0, max_b) as usize;
            let by1 = clamp((y0.max(y1).max(y2) * dim_f).floor(), 0.0, max_b) as usize;
            let t_u32 = t as u32;
            (by0..=by1).flat_map(move |by| (bx0..=bx1).map(move |bx| (by * dim + bx, t_u32)))
        })
    })
}

/// First triangle in `cand_tris` containing canonical point `(cu, cv)` with barycentric weights.
fn containing_triangle(
    triangles: &[u32],
    pts: &[f64],
    cand_tris: &[u32],
    cu: f64,
    cv: f64,
) -> Option<([u32; 3], f64, f64)> {
    for &t_u32 in cand_tris {
        let t = t_u32 as usize;
        let i0 = triangles[t * 3];
        let i1 = triangles[t * 3 + 1];
        let i2 = triangles[t * 3 + 2];
        let (x0, y0) = (pts[i0 as usize * 2], pts[i0 as usize * 2 + 1]);
        let (x1, y1) = (pts[i1 as usize * 2], pts[i1 as usize * 2 + 1]);
        let (x2, y2) = (pts[i2 as usize * 2], pts[i2 as usize * 2 + 1]);
        let det = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
        if det.abs() < 1e-12 {
            continue;
        }
        let w0 = ((y1 - y2) * (cu - x2) + (x2 - x1) * (cv - y2)) / det;
        let w1 = ((y2 - y0) * (cu - x2) + (x0 - x2) * (cv - y2)) / det;
        let w2 = 1.0 - w0 - w1;
        if w0 >= -1e-4 && w1 >= -1e-4 && w2 >= -1e-4 {
            return Some(([i0, i1, i2], w0, w1));
        }
    }
    None
}

fn build_preview_mesh_entry(key: PreviewMeshKey, borrowed_mesh: Option<&MeshGraph>) -> PreviewMeshEntry {
    let mesh = match borrowed_mesh {
        Some(m) => m.clone(),
        None => build_canonical_mesh(key),
    };
    let n = mesh.cell_count as usize;
    let canonical_pts = canonical_points(&mesh);
    let sites = canonical_pts.as_chunks::<2>().0;
    let delaunay = Triangulation::new(sites);
    let neighbors = delaunay.neighbors(n);
    let buckets = bucket_triangles(&delaunay.triangles, &canonical_pts);
    PreviewMeshEntry { mesh, canonical_pts, delaunay, neighbors, buckets }
}

/// Locates every screen-space pixel `(px, py)` in canonical `(cu, cv)` space after undoing
/// screen-space rotation and East/West / North/South reflections.
fn build_preview_raster_lookup(
    entry: &PreviewMeshEntry,
    width: usize,
    height: usize,
    rot_rel: u8,
    flip_x: bool,
    flip_y: bool,
) -> PreviewRasterLookup {
    let triangles = &entry.delaunay.triangles;
    let pts = &entry.canonical_pts;
    let sites = pts.as_chunks::<2>().0;
    let dim = BUCKET_DIM;
    let dim_f = dim as f64;
    let max_b = (dim - 1) as f64;

    let total_pixels = width * height;
    let mut tri_c0 = vec![0u32; total_pixels];
    let mut tri_c1 = vec![0u32; total_pixels];
    let mut tri_c2 = vec![0u32; total_pixels];
    let mut tri_w0 = vec![0.0_f32; total_pixels];
    let mut tri_w1 = vec![0.0_f32; total_pixels];

    let mut find_hint: usize = 0;
    for py in 0..height {
        let sv = 1.0 - (py as f64 + 0.5) / height as f64;
        for px in 0..width {
            let su = (px as f64 + 0.5) / width as f64;
            let [cu, cv] = invert_sheet_uv_transform(su, sv, rot_rel, flip_x, flip_y);
            let bx = clamp((cu * dim_f).floor(), 0.0, max_b) as usize;
            let by = clamp((cv * dim_f).floor(), 0.0, max_b) as usize;
            let p_idx = py * width + px;
            let cand_tris = entry.buckets.of(by * dim + bx);

            if let Some(([i0, i1, i2], w0, w1)) = containing_triangle(triangles, pts, cand_tris, cu, cv) {
                tri_c0[p_idx] = i0;
                tri_c1[p_idx] = i1;
                tri_c2[p_idx] = i2;
                let cw0 = clamp(w0, 0.0, 1.0);
                let cw1 = clamp(w1, 0.0, 1.0 - cw0);
                tri_w0[p_idx] = cw0 as f32;
                tri_w1[p_idx] = cw1 as f32;
                find_hint = i0 as usize;
            } else {
                find_hint = entry.neighbors.nearest(sites, [cu, cv], find_hint);
                let idx = find_hint as u32;
                tri_c0[p_idx] = idx;
                tri_c1[p_idx] = idx;
                tri_c2[p_idx] = idx;
                tri_w0[p_idx] = 1.0;
                tri_w1[p_idx] = 0.0;
            }
        }
    }

    PreviewRasterLookup { tri_c0, tri_c1, tri_c2, tri_w0, tri_w1 }
}
