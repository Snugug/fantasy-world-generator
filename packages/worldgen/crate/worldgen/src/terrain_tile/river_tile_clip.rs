//! Fast Rust/Rayon per-tile clipping of pre-triangulated river water & gravel-bar meshes
//! (`PreTriPoly`) into WebGL2-ready interleaved `PolygonGpuBuffers`, bit-identical to
//! `packages/tiles/src/river-water-buffer.ts`.

use super::river_triangulate::PreTriPoly;

const TILE_EXTENT: f64 = 4096.0;
const TILE_BUFFER: f64 = 128.0;
const CLIP_MIN: f64 = -TILE_BUFFER;
const CLIP_MAX: f64 = TILE_EXTENT + TILE_BUFFER;

#[inline]
fn clip_half_plane(
    src: &[[f64; 3]; 8],
    src_n: usize,
    dst: &mut [[f64; 3]; 8],
    axis: usize,
    limit: f64,
    is_min: bool,
) -> usize {
    if src_n < 3 {
        return 0;
    }
    let mut out_n = 0usize;
    let mut p = src[src_n - 1];
    let mut prev_in = if is_min { p[axis] >= limit } else { p[axis] <= limit };
    for i in 0..src_n {
        let c = src[i];
        let curr_in = if is_min { c[axis] >= limit } else { c[axis] <= limit };
        if curr_in != prev_in {
            let denom = c[axis] - p[axis];
            let t = (limit - p[axis]) / if denom != 0.0 { denom } else { 1e-12 };
            dst[out_n] = [
                if axis == 0 { limit } else { p[0] + (c[0] - p[0]) * t },
                if axis == 1 { limit } else { p[1] + (c[1] - p[1]) * t },
                p[2] + (c[2] - p[2]) * t,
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
fn clip_tri_to_tile_box(
    x0: f64,
    y0: f64,
    b0: f64,
    x1: f64,
    y1: f64,
    b1: f64,
    x2: f64,
    y2: f64,
    b2: f64,
    out: &mut [[f64; 3]; 8],
) -> usize {
    let mut buf_b = [[0.0f64; 3]; 8];
    out[0] = [x0, y0, b0];
    out[1] = [x1, y1, b1];
    out[2] = [x2, y2, b2];
    let n = clip_half_plane(out, 3, &mut buf_b, 0, CLIP_MIN, true);
    if n < 3 {
        return 0;
    }
    let n = clip_half_plane(&buf_b, n, out, 0, CLIP_MAX, false);
    if n < 3 {
        return 0;
    }
    let n = clip_half_plane(out, n, &mut buf_b, 1, CLIP_MIN, true);
    if n < 3 {
        return 0;
    }
    clip_half_plane(&buf_b, n, out, 1, CLIP_MAX, false)
}

#[derive(Default)]
struct TriAcc {
    verts: Vec<f32>,
    indices: Vec<u32>,
    v_count: u32,
}

impl TriAcc {
    #[inline]
    #[allow(clippy::too_many_arguments)]
    fn push_tri(&mut self, x0: f64, y0: f64, b0: f64, x1: f64, y1: f64, b1: f64, x2: f64, y2: f64, b2: f64, fid: f32, mouth: f32) {
        let base = self.v_count;
        self.verts.extend_from_slice(&[
            x0 as f32, y0 as f32, fid, 1.0, b0 as f32, mouth,
            x1 as f32, y1 as f32, fid, 1.0, b1 as f32, mouth,
            x2 as f32, y2 as f32, fid, 1.0, b2 as f32, mouth,
        ]);
        self.v_count += 3;
        self.indices.extend_from_slice(&[base, base + 1, base + 2]);
    }

    #[inline]
    fn push_fan(&mut self, pts: &[[f64; 3]; 8], n: usize, fid: f32, mouth: f32) {
        let base = self.v_count;
        for pt in &pts[..n] {
            self.verts.extend_from_slice(&[pt[0] as f32, pt[1] as f32, fid, 1.0, pt[2] as f32, mouth]);
        }
        self.v_count += n as u32;
        for i in 1..(n - 1) as u32 {
            self.indices.extend_from_slice(&[base, base + i, base + i + 1]);
        }
    }
}

fn clip_poly(pre: &PreTriPoly, scale: f64, tile_x: f64, tile_y: f64, water: &mut TriAcc, bars: &mut TriAcc) {
    let fid = pre.river_id as f32;
    let mouth = pre.mouth_target as f32;
    let mut clipped = [[0.0f64; 3]; 8];

    let wt = &pre.water_tris;
    let mut i = 0usize;
    while i + 8 < wt.len() {
        let x0 = (wt[i] * scale - tile_x) * TILE_EXTENT;
        let y0 = (wt[i + 1] * scale - tile_y) * TILE_EXTENT;
        let x1 = (wt[i + 3] * scale - tile_x) * TILE_EXTENT;
        let y1 = (wt[i + 4] * scale - tile_y) * TILE_EXTENT;
        let x2 = (wt[i + 6] * scale - tile_x) * TILE_EXTENT;
        let y2 = (wt[i + 7] * scale - tile_y) * TILE_EXTENT;
        let max_x = x0.max(x1).max(x2);
        let min_x = x0.min(x1).min(x2);
        let max_y = y0.max(y1).max(y2);
        let min_y = y0.min(y1).min(y2);
        if max_x >= CLIP_MIN && min_x <= CLIP_MAX && max_y >= CLIP_MIN && min_y <= CLIP_MAX {
            let b0 = wt[i + 2];
            let b1 = wt[i + 5];
            let b2 = wt[i + 8];
            if min_x >= CLIP_MIN && max_x <= CLIP_MAX && min_y >= CLIP_MIN && max_y <= CLIP_MAX {
                water.push_tri(x0, y0, b0, x1, y1, b1, x2, y2, b2, fid, mouth);
            } else {
                let n = clip_tri_to_tile_box(x0, y0, b0, x1, y1, b1, x2, y2, b2, &mut clipped);
                if n >= 3 {
                    water.push_fan(&clipped, n, fid, mouth);
                }
            }
        }
        i += 9;
    }

    let bt = &pre.bar_tris;
    let mut j = 0usize;
    while j + 5 < bt.len() {
        let x0 = (bt[j] * scale - tile_x) * TILE_EXTENT;
        let y0 = (bt[j + 1] * scale - tile_y) * TILE_EXTENT;
        let x1 = (bt[j + 2] * scale - tile_x) * TILE_EXTENT;
        let y1 = (bt[j + 3] * scale - tile_y) * TILE_EXTENT;
        let x2 = (bt[j + 4] * scale - tile_x) * TILE_EXTENT;
        let y2 = (bt[j + 5] * scale - tile_y) * TILE_EXTENT;
        let max_x = x0.max(x1).max(x2);
        let min_x = x0.min(x1).min(x2);
        let max_y = y0.max(y1).max(y2);
        let min_y = y0.min(y1).min(y2);
        if max_x >= CLIP_MIN && min_x <= CLIP_MAX && max_y >= CLIP_MIN && min_y <= CLIP_MAX {
            if min_x >= CLIP_MIN && max_x <= CLIP_MAX && min_y >= CLIP_MIN && max_y <= CLIP_MAX {
                bars.push_tri(x0, y0, 0.0, x1, y1, 0.0, x2, y2, 0.0, fid, 0.0);
            } else {
                let n = clip_tri_to_tile_box(x0, y0, 0.0, x1, y1, 0.0, x2, y2, 0.0, &mut clipped);
                if n >= 3 {
                    bars.push_fan(&clipped, n, fid, 0.0);
                }
            }
        }
        j += 6;
    }
}

/// Clips all pre-triangulated river water & gravel-bar triangles intersecting tile `(z, x, y)`
/// and packs `[w_vlen, w_ilen, b_vlen, b_ilen, w_verts, w_indices, b_verts, b_indices]` LE.
pub fn compile_river_water_tile_binary(polys: &[PreTriPoly], z: u32, x: u32, y: u32) -> Vec<u8> {
    let scale = (1u64 << z.min(30)) as f64;
    let tile_x = x as f64;
    let tile_y = y as f64;
    let tile_min_nx = (tile_x + CLIP_MIN / TILE_EXTENT) / scale;
    let tile_max_nx = (tile_x + CLIP_MAX / TILE_EXTENT) / scale;
    let tile_min_ny = (tile_y + CLIP_MIN / TILE_EXTENT) / scale;
    let tile_max_ny = (tile_y + CLIP_MAX / TILE_EXTENT) / scale;

    let mut water = TriAcc::default();
    let mut bars = TriAcc::default();
    for pre in polys {
        if pre.max_nx >= tile_min_nx && pre.min_nx <= tile_max_nx && pre.max_ny >= tile_min_ny && pre.min_ny <= tile_max_ny {
            clip_poly(pre, scale, tile_x, tile_y, &mut water, &mut bars);
        }
    }

    let total_words = 4 + water.verts.len() + water.indices.len() + bars.verts.len() + bars.indices.len();
    let mut out = Vec::with_capacity(total_words * 4);
    out.extend_from_slice(&(water.verts.len() as u32).to_le_bytes());
    out.extend_from_slice(&(water.indices.len() as u32).to_le_bytes());
    out.extend_from_slice(&(bars.verts.len() as u32).to_le_bytes());
    out.extend_from_slice(&(bars.indices.len() as u32).to_le_bytes());
    for &v in &water.verts {
        out.extend_from_slice(&v.to_le_bytes());
    }
    for &i in &water.indices {
        out.extend_from_slice(&i.to_le_bytes());
    }
    for &v in &bars.verts {
        out.extend_from_slice(&v.to_le_bytes());
    }
    for &i in &bars.indices {
        out.extend_from_slice(&i.to_le_bytes());
    }
    out
}
