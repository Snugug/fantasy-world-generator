//! The cached mini mesh of the template previews, and each preview pixel's place in it.

use super::get_blob_power::clamp;
use crate::core::{
    create_world_meta, MapFormatId, MapOrientation, MeshGraph, WorldGenerationOverrides, WorldGenerationOverridesKey,
    EARTH_RADIUS_METERS,
};
use crate::gen::mesh::{build_mesh, rotate_sheet_uv_cw};
use crate::gen::triangulation::Triangulation;

/// A 1,000-cell mesh and, for each pixel of a preview, the three cells of the triangle it falls
/// in (`tri_c*`) with its barycentric weights on the first two (`tri_w*`).
pub(super) struct PreviewCacheEntry {
    pub(super) mesh: MeshGraph,
    pub(super) orientation: MapOrientation,
    pub(super) tri_c0: Vec<u16>,
    pub(super) tri_c1: Vec<u16>,
    pub(super) tri_c2: Vec<u16>,
    pub(super) tri_w0: Vec<f32>,
    pub(super) tri_w1: Vec<f32>,
}

/// The side of the square grid of buckets the triangles are sorted into.
const BUCKET_DIM: usize = 16;

/// The 1,000-cell preview mesh of `seed` in `orientation`.
fn preview_mesh(seed: u32, orientation: MapOrientation) -> MeshGraph {
    let overrides = WorldGenerationOverrides {
        target_cell_count: Some(1000),
        format_id: Some(MapFormatId::R16x9),
        orientation: Some(orientation),
        key_order: vec![
            WorldGenerationOverridesKey::target_cell_count,
            WorldGenerationOverridesKey::format_id,
            WorldGenerationOverridesKey::orientation,
        ],
        ..Default::default()
    };
    let meta = create_world_meta(seed as f64, &overrides, EARTH_RADIUS_METERS);
    build_mesh(&meta)
}

/// The cells' sheet positions as the preview shows them (rotated for portrait), flattened.
fn sheet_points(mesh: &MeshGraph, rot: u8) -> Vec<f64> {
    let n = mesh.cell_count as usize;
    let cu = mesh.canonical_cell_u.as_ref().expect("preview mesh has canonical_cell_u");
    let cv = mesh.canonical_cell_v.as_ref().expect("preview mesh has canonical_cell_v");
    let mut su_pts = vec![0.0_f64; n * 2];
    for c in 0..n {
        let [su, sv] = rotate_sheet_uv_cw(cu[c] as f64, cv[c] as f64, rot);
        su_pts[c * 2] = su;
        su_pts[c * 2 + 1] = sv;
    }
    su_pts
}

/// The triangles overlapping each bucket of the grid over the sheet.
fn bucket_triangles(triangles: &[u32], su_pts: &[f64]) -> Vec<Vec<usize>> {
    let tri_count = triangles.len() / 3;
    let bucket_dim = BUCKET_DIM;
    let mut buckets: Vec<Vec<usize>> = vec![Vec::new(); bucket_dim * bucket_dim];

    for t in 0..tri_count {
        let i0 = triangles[t * 3] as usize;
        let i1 = triangles[t * 3 + 1] as usize;
        let i2 = triangles[t * 3 + 2] as usize;
        let (x0, y0) = (su_pts[i0 * 2], su_pts[i0 * 2 + 1]);
        let (x1, y1) = (su_pts[i1 * 2], su_pts[i1 * 2 + 1]);
        let (x2, y2) = (su_pts[i2 * 2], su_pts[i2 * 2 + 1]);

        let bx0 = clamp((x0.min(x1).min(x2) * bucket_dim as f64).floor(), 0.0, (bucket_dim - 1) as f64) as usize;
        let bx1 = clamp((x0.max(x1).max(x2) * bucket_dim as f64).floor(), 0.0, (bucket_dim - 1) as f64) as usize;
        let by0 = clamp((y0.min(y1).min(y2) * bucket_dim as f64).floor(), 0.0, (bucket_dim - 1) as f64) as usize;
        let by1 = clamp((y0.max(y1).max(y2) * bucket_dim as f64).floor(), 0.0, (bucket_dim - 1) as f64) as usize;
        for by in by0..=by1 {
            for bx in bx0..=bx1 {
                buckets[by * bucket_dim + bx].push(t);
            }
        }
    }
    buckets
}

/// The first of `cand_tris` holding the sheet point `(su, sv)`: its three cells and the point's
/// barycentric weights on the first two.
fn containing_triangle(triangles: &[u32], su_pts: &[f64], cand_tris: &[usize], su: f64, sv: f64) -> Option<([usize; 3], f64, f64)> {
    for &t in cand_tris {
        let i0 = triangles[t * 3] as usize;
        let i1 = triangles[t * 3 + 1] as usize;
        let i2 = triangles[t * 3 + 2] as usize;
        let (x0, y0) = (su_pts[i0 * 2], su_pts[i0 * 2 + 1]);
        let (x1, y1) = (su_pts[i1 * 2], su_pts[i1 * 2 + 1]);
        let (x2, y2) = (su_pts[i2 * 2], su_pts[i2 * 2 + 1]);
        let det = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
        if det.abs() < 1e-12 {
            continue;
        }
        let w0 = ((y1 - y2) * (su - x2) + (x2 - x1) * (sv - y2)) / det;
        let w1 = ((y2 - y0) * (su - x2) + (x0 - x2) * (sv - y2)) / det;
        let w2 = 1.0 - w0 - w1;
        if w0 >= -1e-4 && w1 >= -1e-4 && w2 >= -1e-4 {
            return Some(([i0, i1, i2], w0, w1));
        }
    }
    None
}

/// Builds the preview mesh of `seed` and locates each of the `width × height` pixels in it.
pub(super) fn build_preview_cache_entry(seed: u32, width: usize, height: usize) -> PreviewCacheEntry {
    let orientation = if height > width { MapOrientation::Portrait } else { MapOrientation::Landscape };
    let rot: u8 = if orientation == MapOrientation::Portrait { 1 } else { 0 };
    let mesh = preview_mesh(seed, orientation);
    let n = mesh.cell_count as usize;
    let su_pts = sheet_points(&mesh, rot);

    let sites = su_pts.as_chunks::<2>().0;
    let delaunay = Triangulation::new(sites);
    let neighbors = delaunay.neighbors(n);
    let triangles = &delaunay.triangles;
    let bucket_dim = BUCKET_DIM;
    let buckets = bucket_triangles(triangles, &su_pts);

    let total_pixels = width * height;
    let mut tri_c0 = vec![0u16; total_pixels];
    let mut tri_c1 = vec![0u16; total_pixels];
    let mut tri_c2 = vec![0u16; total_pixels];
    let mut tri_w0 = vec![0.0_f32; total_pixels];
    let mut tri_w1 = vec![0.0_f32; total_pixels];

    let mut find_hint: usize = 0;
    for py in 0..height {
        let sv = 1.0 - (py as f64 + 0.5) / height as f64;
        let by = clamp((sv * bucket_dim as f64).floor(), 0.0, (bucket_dim - 1) as f64) as usize;
        for px in 0..width {
            let su = (px as f64 + 0.5) / width as f64;
            let bx = clamp((su * bucket_dim as f64).floor(), 0.0, (bucket_dim - 1) as f64) as usize;
            let p_idx = py * width + px;
            let cand_tris = &buckets[by * bucket_dim + bx];

            if let Some(([i0, i1, i2], w0, w1)) = containing_triangle(triangles, &su_pts, cand_tris, su, sv) {
                tri_c0[p_idx] = i0 as u16;
                tri_c1[p_idx] = i1 as u16;
                tri_c2[p_idx] = i2 as u16;
                let cw0 = clamp(w0, 0.0, 1.0);
                let cw1 = clamp(w1, 0.0, 1.0 - cw0);
                tri_w0[p_idx] = cw0 as f32;
                tri_w1[p_idx] = cw1 as f32;
                find_hint = i0;
            } else {
                find_hint = neighbors.nearest(sites, [su, sv], find_hint);
                let idx = find_hint as u16;
                tri_c0[p_idx] = idx;
                tri_c1[p_idx] = idx;
                tri_c2[p_idx] = idx;
                tri_w0[p_idx] = 1.0;
                tri_w1[p_idx] = 0.0;
            }
        }
    }

    PreviewCacheEntry { mesh, orientation, tri_c0, tri_c1, tri_c2, tri_w0, tri_w1 }
}
