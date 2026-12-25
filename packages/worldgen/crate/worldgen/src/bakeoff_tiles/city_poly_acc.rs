//! Reusable ping-pong Sutherland-Hodgman tile-rectangle polygon clipper and ear-clipping
//! polygon accumulator for city layers (with single-triangulation + shadow-offset emission).

use super::city_codes::{CITY_CLIP_MAX, CITY_CLIP_MIN};
use super::types::RawMesh;
use crate::core::city_geometry::CITY_METER_SCALE;
use crate::jsb::Int16Array;
use crate::polygon_fill::{fill_triangles, FillScratch};

/// Reusable scratch buffers held in `CityTileAcc` to eliminate per-feature heap allocations.
#[derive(Default)]
pub struct CityClipScratch {
    pub outer: Vec<[f64; 2]>,
    pub hole: Vec<[f64; 2]>,
    pub ping: Vec<[f64; 2]>,
    pub pong: Vec<[f64; 2]>,
    pub pts: Vec<[f64; 2]>,
    pub ring_starts: Vec<usize>,
    pub line_pts: Vec<[f64; 2]>,
}

/// Projects quantized city coordinates `[qx, qy, ...]` (0.25 m units) into `out` (reusing allocation).
pub fn project_quantized_into(coords: &[i16], ox: f64, oy: f64, scale: f64, out: &mut Vec<[f64; 2]>) {
    out.clear();
    let inv_s = scale / CITY_METER_SCALE;
    out.reserve(coords.len() / 2);
    for pair in coords.as_chunks::<2>().0 {
        out.push([ox + (pair[0] as f64) * inv_s, oy - (pair[1] as f64) * inv_s]);
    }
}

fn clip_half_plane_into(src: &[[f64; 2]], axis: usize, limit: f64, keep_ge: bool, out: &mut Vec<[f64; 2]>) {
    out.clear();
    if src.len() < 3 {
        return;
    }
    let inside = |p: [f64; 2]| if keep_ge { p[axis] >= limit } else { p[axis] <= limit };
    let mut prev = *src.last().unwrap();
    let mut prev_in = inside(prev);
    for &cur in src {
        let cur_in = inside(cur);
        if cur_in != prev_in {
            let d = cur[axis] - prev[axis];
            let t = if d.abs() > 1e-12 { (limit - prev[axis]) / d } else { 0.0 };
            let mut cut = [prev[0] + (cur[0] - prev[0]) * t, prev[1] + (cur[1] - prev[1]) * t];
            cut[axis] = limit;
            out.push(cut);
        }
        if cur_in {
            out.push(cur);
        }
        prev = cur;
        prev_in = cur_in;
    }
}

fn ring_bbox(ring: &[[f64; 2]]) -> [f64; 4] {
    let (mut x0, mut y0, mut x1, mut y1) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for &[x, y] in ring {
        x0 = x0.min(x);
        y0 = y0.min(y);
        x1 = x1.max(x);
        y1 = y1.max(y);
    }
    [x0, y0, x1, y1]
}

fn clip_ring_append(
    ring: &[[f64; 2]],
    shift: f64,
    ping: &mut Vec<[f64; 2]>,
    pong: &mut Vec<[f64; 2]>,
    dest: &mut Vec<[f64; 2]>,
) -> bool {
    if ring.len() < 3 {
        return false;
    }
    let [x0, y0, x1, y1] = ring_bbox(ring);
    let (sx0, sy0, sx1, sy1) = (x0 + shift, y0 + shift, x1 + shift, y1 + shift);
    if sx1 < CITY_CLIP_MIN || sx0 > CITY_CLIP_MAX || sy1 < CITY_CLIP_MIN || sy0 > CITY_CLIP_MAX {
        return false;
    }
    if sx0 >= CITY_CLIP_MIN && sx1 <= CITY_CLIP_MAX && sy0 >= CITY_CLIP_MIN && sy1 <= CITY_CLIP_MAX {
        dest.extend(ring.iter().map(|&[x, y]| [x + shift, y + shift]));
        return true;
    }
    pong.clear();
    pong.extend(ring.iter().map(|&[x, y]| [x + shift, y + shift]));
    clip_half_plane_into(pong, 0, CITY_CLIP_MIN, true, ping);
    clip_half_plane_into(ping, 0, CITY_CLIP_MAX, false, pong);
    clip_half_plane_into(pong, 1, CITY_CLIP_MIN, true, ping);
    clip_half_plane_into(ping, 1, CITY_CLIP_MAX, false, pong);
    if pong.len() >= 3 {
        dest.extend_from_slice(pong);
        true
    } else {
        false
    }
}

/// Accumulates triangulated 6-float city polygon vertices (`[x, y, fid, cat, scalar_a, scalar_b]`).
#[derive(Default)]
pub struct PolyMeshAcc {
    pub verts: Vec<f32>,
    pub indices: Vec<u32>,
    v_count: u32,
}

impl PolyMeshAcc {
    fn emit_triangulated(&mut self, pts: &[[f64; 2]], tris: &[[u32; 3]], shift: f64, [fid, cat, sa, sb]: [f32; 4]) {
        let base = self.v_count;
        self.verts.reserve(pts.len() * 6);
        for &[x, y] in pts {
            self.verts.extend_from_slice(&[(x + shift) as f32, (y + shift) as f32, fid, cat, sa, sb]);
        }
        self.indices.reserve(tris.len() * 3);
        for &[a, b, c] in tris {
            self.indices.extend_from_slice(&[base + a, base + b, base + c]);
        }
        self.v_count += pts.len() as u32;
    }

    /// Clips and triangulates a quantized polygon (outer ring + optional holes) using zero-alloc scratch.
    #[allow(clippy::too_many_arguments)]
    pub fn push_quantized_poly(
        &mut self,
        outer_q: &[i16],
        holes_q: Option<&Option<Vec<Int16Array>>>,
        ox: f64,
        oy: f64,
        scale: f64,
        shift: f64,
        attrs: [f32; 4],
        clip: &mut CityClipScratch,
        fill: &mut FillScratch,
    ) -> bool {
        project_quantized_into(outer_q, ox, oy, scale, &mut clip.outer);
        clip.pts.clear();
        clip.ring_starts.clear();
        if !clip_ring_append(&clip.outer, shift, &mut clip.ping, &mut clip.pong, &mut clip.pts) {
            return false;
        }
        if let Some(Some(hlist)) = holes_q {
            for h in hlist {
                project_quantized_into(&h[..], ox, oy, scale, &mut clip.hole);
                let start = clip.pts.len();
                if clip_ring_append(&clip.hole, shift, &mut clip.ping, &mut clip.pong, &mut clip.pts) {
                    clip.ring_starts.push(start);
                }
            }
        }
        let tris = fill_triangles(&clip.pts, &clip.ring_starts, fill);
        if tris.is_empty() {
            return false;
        }
        self.emit_triangulated(&clip.pts, tris, 0.0, attrs);
        true
    }

    /// Triangulates an interior building/landmark ONCE and emits both building & offset shadow.
    #[allow(clippy::too_many_arguments)]
    pub fn push_with_shadow(
        &mut self,
        shadows: &mut Self,
        outer_q: &[i16],
        holes_q: Option<&Option<Vec<Int16Array>>>,
        ox: f64,
        oy: f64,
        scale: f64,
        sh: f64,
        b_attrs: [f32; 4],
        sh_attrs: [f32; 4],
        clip: &mut CityClipScratch,
        fill: &mut FillScratch,
    ) {
        project_quantized_into(outer_q, ox, oy, scale, &mut clip.outer);
        if clip.outer.len() < 3 {
            return;
        }
        let [x0, y0, x1, y1] = ring_bbox(&clip.outer);
        let lo_x = x0.min(x0 + sh);
        let lo_y = y0.min(y0 + sh);
        let hi_x = x1.max(x1 + sh);
        let hi_y = y1.max(y1 + sh);
        if hi_x < CITY_CLIP_MIN || lo_x > CITY_CLIP_MAX || hi_y < CITY_CLIP_MIN || lo_y > CITY_CLIP_MAX {
            return;
        }
        if lo_x >= CITY_CLIP_MIN && lo_y >= CITY_CLIP_MIN && hi_x <= CITY_CLIP_MAX && hi_y <= CITY_CLIP_MAX {
            clip.pts.clear();
            clip.ring_starts.clear();
            clip.pts.extend_from_slice(&clip.outer);
            if let Some(Some(hlist)) = holes_q {
                for h in hlist {
                    project_quantized_into(&h[..], ox, oy, scale, &mut clip.hole);
                    if clip.hole.len() >= 3 {
                        clip.ring_starts.push(clip.pts.len());
                        clip.pts.extend_from_slice(&clip.hole);
                    }
                }
            }
            let tris = fill_triangles(&clip.pts, &clip.ring_starts, fill);
            if !tris.is_empty() {
                shadows.emit_triangulated(&clip.pts, tris, sh, sh_attrs);
                self.emit_triangulated(&clip.pts, tris, 0.0, b_attrs);
            }
            return;
        }
        shadows.push_quantized_poly(outer_q, holes_q, ox, oy, scale, sh, sh_attrs, clip, fill);
        self.push_quantized_poly(outer_q, holes_q, ox, oy, scale, 0.0, b_attrs, clip, fill);
    }

    pub fn append(&mut self, other: &Self) {
        if other.indices.is_empty() {
            return;
        }
        let base = self.v_count;
        self.verts.extend_from_slice(&other.verts);
        self.indices.reserve(other.indices.len());
        for &i in &other.indices {
            self.indices.push(base + i);
        }
        self.v_count += other.v_count;
    }

    pub fn into_raw(self) -> RawMesh {
        RawMesh { vertices: self.verts, indices: self.indices }
    }
}
