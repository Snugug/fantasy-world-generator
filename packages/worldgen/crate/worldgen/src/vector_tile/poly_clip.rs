//! The static polygon layers (`map-ocean`, `landmass`, `lakes`, `biomes`, `polities`): each polygon
//! is triangulated once in normalized Mercator, and each tile clips those triangles to its box.

use super::voronoi_topo::Pt;
use crate::core::geo::lon_lat_to_mercator_normalized;
use super::tri_grid::TriangleGrid;
use crate::polygon_fill::fill_triangles;
use rayon::prelude::*;

pub const VT_EXTENT: f64 = 4096.0;
pub const VT_BUFFER: f64 = 128.0;
pub const VT_CLIP_MIN: f64 = -VT_BUFFER;
pub const VT_CLIP_MAX: f64 = VT_EXTENT + VT_BUFFER;

pub struct StaticPolyRaw {
    pub fid: f32,
    pub cat: f32,
    pub scalar_a: f32,
    pub scalar_b: f32,
    pub rings: Vec<Vec<Pt>>,
}

/// The attributes every vertex of a polygon carries: `[fid, cat, scalar_a, scalar_b]`.
type PolyAttrs = [f32; 4];

/// One static polygon layer, triangulated once in normalized Mercator: every triangle, the polygon
/// it belongs to, and a grid over them so a tile visits only the triangles near it.
pub struct StaticPolyLayer {
    tris: Vec<[[f64; 2]; 3]>,
    /// Per triangle, its polygon's index in `attrs`.
    owner: Vec<u32>,
    attrs: Vec<PolyAttrs>,
    grid: TriangleGrid,
}

/// `raw`'s rings in normalized Mercator and where each ring after the first starts; `None` without
/// a ring of three points.
fn project_rings(raw: &StaticPolyRaw) -> Option<(Vec<[f64; 2]>, Vec<usize>)> {
    let total_pts: usize = raw.rings.iter().map(Vec::len).sum();
    let mut pts: Vec<[f64; 2]> = Vec::with_capacity(total_pts);
    let mut ring_starts = Vec::with_capacity(raw.rings.len().saturating_sub(1));
    for ring in raw.rings.iter().filter(|r| r.len() >= 3) {
        if !pts.is_empty() {
            ring_starts.push(pts.len());
        }
        pts.extend(ring.iter().map(|pt| lon_lat_to_mercator_normalized(pt[0], pt[1])));
    }
    (pts.len() >= 3).then_some((pts, ring_starts))
}

/// `raw`'s attributes and fill triangles; `None` when it has no area.
fn pre_triangulate_one(raw: &StaticPolyRaw) -> Option<(PolyAttrs, Vec<[[f64; 2]; 3]>)> {
    let (pts, ring_starts) = project_rings(raw)?;
    let tris: Vec<[[f64; 2]; 3]> = fill_triangles(&pts, &ring_starts).into_iter().map(|t| t.map(|i| pts[i as usize])).collect();
    (!tris.is_empty()).then_some(([raw.fid, raw.cat, raw.scalar_a, raw.scalar_b], tris))
}

pub fn pre_triangulate_static_polys(raws: &[StaticPolyRaw]) -> StaticPolyLayer {
    let polys: Vec<(PolyAttrs, Vec<[[f64; 2]; 3]>)> = if raws.len() >= 4 {
        raws.par_iter().filter_map(pre_triangulate_one).collect()
    } else {
        raws.iter().filter_map(pre_triangulate_one).collect()
    };
    let total = polys.iter().map(|p| p.1.len()).sum();
    let (mut tris, mut owner, mut attrs) = (Vec::with_capacity(total), Vec::with_capacity(total), Vec::with_capacity(polys.len()));
    for (k, (poly_attrs, poly_tris)) in polys.into_iter().enumerate() {
        owner.extend(std::iter::repeat_n(k as u32, poly_tris.len()));
        tris.extend(poly_tris);
        attrs.push(poly_attrs);
    }
    let grid = TriangleGrid::build(&tris);
    StaticPolyLayer { tris, owner, attrs, grid }
}

#[inline]
fn clip_half_plane_2d(src: &[[f64; 2]; 8], src_n: usize, dst: &mut [[f64; 2]; 8], axis: usize, limit: f64, is_min: bool) -> usize {
    if src_n < 3 {
        return 0;
    }
    let mut out_n = 0usize;
    let mut p = src[src_n - 1];
    let mut prev_in = if is_min { p[axis] >= limit } else { p[axis] <= limit };
    for &c in &src[..src_n] {
        let curr_in = if is_min { c[axis] >= limit } else { c[axis] <= limit };
        if curr_in != prev_in {
            let denom = c[axis] - p[axis];
            let t = (limit - p[axis]) / if denom != 0.0 { denom } else { 1e-12 };
            dst[out_n] = [
                if axis == 0 { limit } else { p[0] + (c[0] - p[0]) * t },
                if axis == 1 { limit } else { p[1] + (c[1] - p[1]) * t },
            ];
            out_n += 1;
        }
        if curr_in {
            dst[out_n] = c;
            out_n += 1;
        }
        p = c;
        prev_in = curr_in;
    }
    out_n
}

#[inline]
fn clip_tri_2d(x0: f64, y0: f64, x1: f64, y1: f64, x2: f64, y2: f64, out: &mut [[f64; 2]; 8]) -> usize {
    let mut buf_b = [[0.0_f64; 2]; 8];
    out[0] = [x0, y0];
    out[1] = [x1, y1];
    out[2] = [x2, y2];
    let n = clip_half_plane_2d(out, 3, &mut buf_b, 0, VT_CLIP_MIN, true);
    if n < 3 {
        return 0;
    }
    let n = clip_half_plane_2d(&buf_b, n, out, 0, VT_CLIP_MAX, false);
    if n < 3 {
        return 0;
    }
    let n = clip_half_plane_2d(out, n, &mut buf_b, 1, VT_CLIP_MIN, true);
    if n < 3 {
        return 0;
    }
    clip_half_plane_2d(&buf_b, n, out, 1, VT_CLIP_MAX, false)
}

#[derive(Default)]
pub struct PolyGpuAcc {
    pub verts: Vec<f32>,
    pub indices: Vec<u32>,
    v_count: u32,
}

impl PolyGpuAcc {
    #[inline]
    fn push_tri(&mut self, tri: [[f64; 2]; 3], [fid, cat, sa, sb]: PolyAttrs) {
        let [a, b, c] = tri.map(|p| p.map(|v| v as f32));
        let area2 = (b[0] - a[0]) as f64 * (c[1] - a[1]) as f64 - (c[0] - a[0]) as f64 * (b[1] - a[1]) as f64;
        if area2.abs() <= 1e-5 {
            return;
        }
        let base = self.v_count;
        for p in [a, b, c] {
            self.verts.extend_from_slice(&[p[0], p[1], fid, cat, sa, sb]);
        }
        self.v_count += 3;
        self.indices.extend_from_slice(&[base, base + 1, base + 2]);
    }

    #[inline]
    fn push_fan(&mut self, pts: &[[f64; 2]; 8], n: usize, [fid, cat, sa, sb]: PolyAttrs) {
        let base = self.v_count;
        let v_start = self.verts.len();
        for pt in &pts[..n] {
            self.verts.extend_from_slice(&[pt[0] as f32, pt[1] as f32, fid, cat, sa, sb]);
        }
        let mut kept = 0u32;
        let ax = self.verts[v_start] as f64;
        let ay = self.verts[v_start + 1] as f64;
        for i in 1..(n - 1) {
            let bx = self.verts[v_start + i * 6] as f64;
            let by = self.verts[v_start + i * 6 + 1] as f64;
            let cx = self.verts[v_start + (i + 1) * 6] as f64;
            let cy = self.verts[v_start + (i + 1) * 6 + 1] as f64;
            if ((bx - ax) * (cy - ay) - (cx - ax) * (by - ay)).abs() <= 1e-5 {
                continue;
            }
            self.indices.extend_from_slice(&[base, base + i as u32, base + i as u32 + 1]);
            kept += 1;
        }
        if kept == 0 {
            self.verts.truncate(v_start);
        } else {
            self.v_count += n as u32;
        }
    }
}

/// The triangles of `layer` inside tile `(z, x, y)` (with its buffer), in tile units, clipped to it.
pub fn clip_static_polys_for_tile(layer: &StaticPolyLayer, z: u32, x: u32, y: u32) -> PolyGpuAcc {
    let scale = (1u64 << z.min(30)) as f64;
    let (tx, ty) = (x as f64, y as f64);
    let lo = [(tx + VT_CLIP_MIN / VT_EXTENT) / scale, (ty + VT_CLIP_MIN / VT_EXTENT) / scale];
    let hi = [(tx + VT_CLIP_MAX / VT_EXTENT) / scale, (ty + VT_CLIP_MAX / VT_EXTENT) / scale];
    let to_tile = |p: [f64; 2]| [(p[0] * scale - tx) * VT_EXTENT, (p[1] * scale - ty) * VT_EXTENT];
    let mut acc = PolyGpuAcc::default();
    let mut clipped = [[0.0_f64; 2]; 8];
    layer.grid.for_each_near(lo, hi, |t| {
        let tri = layer.tris[t].map(to_tile);
        let attrs = layer.attrs[layer.owner[t] as usize];
        let (min_x, max_x) = (tri[0][0].min(tri[1][0]).min(tri[2][0]), tri[0][0].max(tri[1][0]).max(tri[2][0]));
        let (min_y, max_y) = (tri[0][1].min(tri[1][1]).min(tri[2][1]), tri[0][1].max(tri[1][1]).max(tri[2][1]));
        if max_x < VT_CLIP_MIN || min_x > VT_CLIP_MAX || max_y < VT_CLIP_MIN || min_y > VT_CLIP_MAX {
            return;
        }
        if min_x >= VT_CLIP_MIN && max_x <= VT_CLIP_MAX && min_y >= VT_CLIP_MIN && max_y <= VT_CLIP_MAX {
            acc.push_tri(tri, attrs);
        } else {
            let [[x0, y0], [x1, y1], [x2, y2]] = tri;
            let n = clip_tri_2d(x0, y0, x1, y1, x2, y2, &mut clipped);
            if n >= 3 {
                acc.push_fan(&clipped, n, attrs);
            }
        }
    });
    acc
}
