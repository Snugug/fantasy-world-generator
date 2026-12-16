//! The static polygon layers (`map-ocean`, `landmass`, `lakes`, `biomes`, `polities`): each polygon
//! is triangulated once in normalized Mercator, and each tile clips those triangles to its box.

use super::voronoi_topo::Pt;
use crate::core::geo::lon_lat_to_mercator_normalized;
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

pub struct PreTriStaticPoly {
    pub fid: f32,
    pub cat: f32,
    pub scalar_a: f32,
    pub scalar_b: f32,
    pub min_nx: f64,
    pub min_ny: f64,
    pub max_nx: f64,
    pub max_ny: f64,
    /// Flat triangle vertices in normalized Mercator `[x0, y0, x1, y1, x2, y2, ...]`.
    pub tris: Vec<f64>,
}

/// A polygon's rings in normalized Mercator, as `fill_triangles` takes them, and the outer ring's
/// box `[min_x, min_y, max_x, max_y]`.
struct ProjectedRings {
    pts: Vec<[f64; 2]>,
    ring_starts: Vec<usize>,
    bbox: [f64; 4],
}

/// `raw`'s rings in normalized Mercator; `None` without a ring of three points.
fn project_rings(raw: &StaticPolyRaw) -> Option<ProjectedRings> {
    let total_pts: usize = raw.rings.iter().map(Vec::len).sum();
    let mut pts: Vec<[f64; 2]> = Vec::with_capacity(total_pts);
    let mut ring_starts = Vec::with_capacity(raw.rings.len().saturating_sub(1));
    let mut bbox = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
    for (ri, ring) in raw.rings.iter().enumerate() {
        if ring.len() < 3 {
            continue;
        }
        if !pts.is_empty() {
            ring_starts.push(pts.len());
        }
        for pt in ring {
            let p = lon_lat_to_mercator_normalized(pt[0], pt[1]);
            if ri == 0 {
                bbox = [bbox[0].min(p[0]), bbox[1].min(p[1]), bbox[2].max(p[0]), bbox[3].max(p[1])];
            }
            pts.push(p);
        }
    }
    (pts.len() >= 3 && bbox[0].is_finite()).then_some(ProjectedRings { pts, ring_starts, bbox })
}

fn pre_triangulate_one(raw: &StaticPolyRaw) -> Option<PreTriStaticPoly> {
    let ProjectedRings { pts, ring_starts, bbox: [min_nx, min_ny, max_nx, max_ny] } = project_rings(raw)?;
    let tris: Vec<f64> = fill_triangles(&pts, &ring_starts)
        .into_iter()
        .flat_map(|t| t.map(|i| pts[i as usize]))
        .flatten()
        .collect();
    if tris.is_empty() {
        return None;
    }
    Some(PreTriStaticPoly {
        fid: raw.fid,
        cat: raw.cat,
        scalar_a: raw.scalar_a,
        scalar_b: raw.scalar_b,
        min_nx,
        min_ny,
        max_nx,
        max_ny,
        tris,
    })
}

pub fn pre_triangulate_static_polys(raws: &[StaticPolyRaw]) -> Vec<PreTriStaticPoly> {
    if raws.len() >= 4 {
        return raws.par_iter().filter_map(pre_triangulate_one).collect();
    }
    raws.iter().filter_map(pre_triangulate_one).collect()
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
    #[allow(clippy::too_many_arguments)]
    fn push_tri(&mut self, x0: f32, y0: f32, x1: f32, y1: f32, x2: f32, y2: f32, fid: f32, cat: f32, sa: f32, sb: f32) {
        if (((x1 - x0) as f64) * ((y2 - y0) as f64) - ((x2 - x0) as f64) * ((y1 - y0) as f64)).abs() <= 1e-5 {
            return;
        }
        let base = self.v_count;
        self.verts.extend_from_slice(&[
            x0, y0, fid, cat, sa, sb,
            x1, y1, fid, cat, sa, sb,
            x2, y2, fid, cat, sa, sb,
        ]);
        self.v_count += 3;
        self.indices.extend_from_slice(&[base, base + 1, base + 2]);
    }

    #[inline]
    fn push_fan(&mut self, pts: &[[f64; 2]; 8], n: usize, fid: f32, cat: f32, sa: f32, sb: f32) {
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

pub fn clip_static_polys_for_tile(polys: &[PreTriStaticPoly], z: u32, x: u32, y: u32) -> PolyGpuAcc {
    let scale = (1u64 << z.min(30)) as f64;
    let tx = x as f64;
    let ty = y as f64;
    let tile_min_nx = (tx + VT_CLIP_MIN / VT_EXTENT) / scale;
    let tile_max_nx = (tx + VT_CLIP_MAX / VT_EXTENT) / scale;
    let tile_min_ny = (ty + VT_CLIP_MIN / VT_EXTENT) / scale;
    let tile_max_ny = (ty + VT_CLIP_MAX / VT_EXTENT) / scale;

    let mut acc = PolyGpuAcc::default();
    let mut clipped = [[0.0_f64; 2]; 8];

    for pre in polys {
        if pre.max_nx < tile_min_nx
            || pre.min_nx > tile_max_nx
            || pre.max_ny < tile_min_ny
            || pre.min_ny > tile_max_ny
        {
            continue;
        }
        let t = &pre.tris;
        let mut i = 0usize;
        while i + 5 < t.len() {
            let x0 = (t[i] * scale - tx) * VT_EXTENT;
            let y0 = (t[i + 1] * scale - ty) * VT_EXTENT;
            let x1 = (t[i + 2] * scale - tx) * VT_EXTENT;
            let y1 = (t[i + 3] * scale - ty) * VT_EXTENT;
            let x2 = (t[i + 4] * scale - tx) * VT_EXTENT;
            let y2 = (t[i + 5] * scale - ty) * VT_EXTENT;
            let max_x = x0.max(x1).max(x2);
            let min_x = x0.min(x1).min(x2);
            let max_y = y0.max(y1).max(y2);
            let min_y = y0.min(y1).min(y2);
            if max_x >= VT_CLIP_MIN && min_x <= VT_CLIP_MAX && max_y >= VT_CLIP_MIN && min_y <= VT_CLIP_MAX {
                if min_x >= VT_CLIP_MIN && max_x <= VT_CLIP_MAX && min_y >= VT_CLIP_MIN && max_y <= VT_CLIP_MAX {
                    acc.push_tri(
                        x0 as f32, y0 as f32, x1 as f32, y1 as f32, x2 as f32, y2 as f32,
                        pre.fid, pre.cat, pre.scalar_a, pre.scalar_b,
                    );
                } else {
                    let n = clip_tri_2d(x0, y0, x1, y1, x2, y2, &mut clipped);
                    if n >= 3 {
                        acc.push_fan(&clipped, n, pre.fid, pre.cat, pre.scalar_a, pre.scalar_b);
                    }
                }
            }
            i += 6;
        }
    }
    acc
}
