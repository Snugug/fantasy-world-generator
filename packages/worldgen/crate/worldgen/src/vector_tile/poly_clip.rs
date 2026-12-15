//! Parallel world-space Mercator pre-triangulation (`earcut_2d`) and per-tile Sutherland-Hodgman
//! convex triangle clipping for static polygon layers (`map-ocean`, `landmass`, `lakes`, `biomes`, `polities`).

use super::voronoi_topo::Pt;
use crate::core::geo::lon_lat_to_mercator_normalized;
use crate::earcut::earcut_2d;
#[cfg(feature = "parallel")]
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

fn pre_triangulate_one(raw: &StaticPolyRaw) -> Option<PreTriStaticPoly> {
    if raw.rings.is_empty() {
        return None;
    }
    let total_pts: usize = raw.rings.iter().map(Vec::len).sum();
    let mut flat = Vec::with_capacity(total_pts * 2);
    let mut holes: Vec<u32> = Vec::with_capacity(raw.rings.len().saturating_sub(1));
    let mut min_nx = f64::INFINITY;
    let mut min_ny = f64::INFINITY;
    let mut max_nx = f64::NEG_INFINITY;
    let mut max_ny = f64::NEG_INFINITY;

    for (ri, ring) in raw.rings.iter().enumerate() {
        let mut n = ring.len();
        if n > 3 && (ring[0][0] - ring[n - 1][0]).abs() <= 1e-12 && (ring[0][1] - ring[n - 1][1]).abs() <= 1e-12 {
            n -= 1;
        }
        if n < 3 {
            continue;
        }
        if ri > 0 && !flat.is_empty() {
            holes.push((flat.len() >> 1) as u32);
        }
        for pt in &ring[..n] {
            let [nx, ny] = lon_lat_to_mercator_normalized(pt[0], pt[1]);
            flat.push(nx);
            flat.push(ny);
            if ri == 0 {
                min_nx = min_nx.min(nx);
                min_ny = min_ny.min(ny);
                max_nx = max_nx.max(nx);
                max_ny = max_ny.max(ny);
            }
        }
    }
    if flat.len() < 6 || !min_nx.is_finite() {
        return None;
    }
    let idx = earcut_2d(&flat, &holes);
    if idx.is_empty() {
        return None;
    }
    let mut tris = Vec::with_capacity(idx.len() * 2);
    let mut k = 0usize;
    while k + 2 < idx.len() {
        let i0 = idx[k] as usize * 2;
        let i1 = idx[k + 1] as usize * 2;
        let i2 = idx[k + 2] as usize * 2;
        let (ax, ay) = (flat[i0], flat[i0 + 1]);
        let (bx, by) = (flat[i1], flat[i1 + 1]);
        let (cx, cy) = (flat[i2], flat[i2 + 1]);
        if ((bx - ax) * (cy - ay) - (cx - ax) * (by - ay)).abs() > 1e-22 {
            tris.extend_from_slice(&[ax, ay, bx, by, cx, cy]);
        }
        k += 3;
    }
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
    #[cfg(feature = "parallel")]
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
