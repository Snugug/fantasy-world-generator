//! Shared tile-space polyline clipping (preserving arc-length phase), CPU line extrusion via
//! `crate::tile_lines::LineMesh`, and 16-float `ClippedSegment` packing for Candidate A's GPU
//! compute line-extrusion shader.

use super::types::RawMesh;
use crate::math::len2;
use crate::tile_clip::ClipBox;
use crate::tile_lines::{LineMesh, LinePt};

/// Default miter limit matching `vector_tile/line_clip.rs` and `packages/tiles/src/line-strip.ts`.
pub const DEFAULT_MAX_MITER: f64 = 2.5;

/// Bitflag in `ClippedSegment.flags`: segment has a valid previous join point `(join_prev_x, join_prev_y)`.
pub const SEG_FLAG_HAS_PREV: u32 = 1;
/// Bitflag in `ClippedSegment.flags`: segment has a valid next join point `(join_next_x, join_next_y)`.
pub const SEG_FLAG_HAS_NEXT: u32 = 2;

/// A single clipped polyline run in tile units with its cumulative arc-length offset at `pts[0]`.
#[derive(Clone, Debug)]
pub struct TileLineRun {
    pub pts: Vec<[f64; 2]>,
    pub start_dist: f64,
}

/// Converts `crate::tile_lines::LineMesh` directly into `RawMesh` with zero extra copies.
#[inline]
pub fn line_mesh_into_raw(mesh: LineMesh) -> RawMesh {
    RawMesh { vertices: mesh.verts, indices: mesh.indices }
}

/// Clips a tile-space polyline `pts` against `clip`, preserving continuous cumulative arc-length
/// `start_dist` across tile boundaries so dashes, sleepers, and bridges stay phase-locked.
pub fn clip_tile_polyline_with_phase(pts: &[[f64; 2]], clip: ClipBox, base_dist: f64) -> Vec<TileLineRun> {
    if pts.len() < 2 {
        return Vec::new();
    }
    let mut runs = Vec::new();
    let mut cur: Vec<[f64; 2]> = Vec::new();
    let mut cur_start = base_dist;
    let mut cum = base_dist;

    for win in pts.windows(2) {
        let (a, b) = (win[0], win[1]);
        let seg_len = len2(b[0] - a[0], b[1] - a[1]);
        let Some((t0, t1)) = clip.segment(a, b) else {
            if cur.len() >= 2 {
                runs.push(TileLineRun { pts: std::mem::take(&mut cur), start_dist: cur_start });
            } else {
                cur.clear();
            }
            cum += seg_len;
            continue;
        };
        let p0 = [a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0];
        let p1 = [a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1];
        if cur.is_empty() || t0 > 1e-6 {
            if cur.len() >= 2 {
                runs.push(TileLineRun { pts: std::mem::take(&mut cur), start_dist: cur_start });
            } else {
                cur.clear();
            }
            cur_start = cum + t0 * seg_len;
            cur.push(p0);
        }
        let prev = *cur.last().unwrap();
        if (p1[0] - prev[0]).powi(2) + (p1[1] - prev[1]).powi(2) > 1e-6 {
            cur.push(p1);
        }
        if t1 < 1.0 - 1e-6 {
            if cur.len() >= 2 {
                runs.push(TileLineRun { pts: std::mem::take(&mut cur), start_dist: cur_start });
            } else {
                cur.clear();
            }
        }
        cum += seg_len;
    }
    if cur.len() >= 2 {
        runs.push(TileLineRun { pts: cur, start_dist: cur_start });
    }
    runs
}

/// Converts a `TileLineRun` into `LinePt`s with cumulative tile-unit distance and uniform `(a, b)`.
pub fn build_line_pts(run: &TileLineRun, scalar_a: f64, scalar_b: f64, out: &mut Vec<LinePt>) {
    out.clear();
    let mut d = run.start_dist;
    for (i, &p) in run.pts.iter().enumerate() {
        if i > 0 {
            d += len2(p[0] - run.pts[i - 1][0], p[1] - run.pts[i - 1][1]);
        }
        out.push(LinePt { x: p[0], y: p[1], d, a: scalar_a, b: scalar_b });
    }
}

/// Target that either extrudes clipped runs into a CPU `LineMesh` or appends 16-float GPU compute
/// `ClippedSegment` records for Candidate A.
pub enum LineSink<'a> {
    Cpu(&'a mut LineMesh),
    GpuSegments(&'a mut Vec<f32>),
}

impl LineSink<'_> {
    /// Emits a `LinePt` run into either the CPU `LineMesh` or the GPU `ClippedSegment` buffer.
    pub fn push_line_pts(&mut self, pts: &[LinePt], style: [f32; 2], max_miter: f64) {
        if pts.len() < 2 {
            return;
        }
        match self {
            Self::Cpu(mesh) => mesh.push_run(pts, style, max_miter),
            Self::GpuSegments(buf) => append_run_as_clipped_segments(pts, style, max_miter as f32, buf),
        }
    }

    /// Emits a `TileLineRun` with uniform `(scalar_a, scalar_b)` using reusable `scratch`.
    pub fn push_tile_run(
        &mut self,
        run: &TileLineRun,
        style: [f32; 2],
        scalar_a: f64,
        scalar_b: f64,
        max_miter: f64,
        scratch: &mut Vec<LinePt>,
    ) {
        build_line_pts(run, scalar_a, scalar_b, scratch);
        self.push_line_pts(scratch, style, max_miter);
    }
}

/// Packs each segment of `pts` into 16 floats matching Candidate A's WGSL compute input layout:
/// `[x0, y0, x1, y1, dist0, dist1, fid, cat, scalar_a, scalar_b,
///   join_prev_x, join_prev_y, join_next_x, join_next_y, flags, max_miter]`.
pub fn append_run_as_clipped_segments(pts: &[LinePt], [fid, cat]: [f32; 2], max_miter: f32, out: &mut Vec<f32>) {
    if pts.len() < 2 {
        return;
    }
    let last_seg = pts.len() - 2;
    out.reserve(pts.len().saturating_sub(1) * 16);
    for i in 0..=last_seg {
        let p0 = pts[i];
        let p1 = pts[i + 1];
        if (p1.x - p0.x).powi(2) + (p1.y - p0.y).powi(2) <= 1e-10 {
            continue;
        }
        let mut flags = 0u32;
        let (px, py) = if i > 0 {
            flags |= SEG_FLAG_HAS_PREV;
            (pts[i - 1].x as f32, pts[i - 1].y as f32)
        } else {
            (p0.x as f32, p0.y as f32)
        };
        let (nx, ny) = if i < last_seg {
            flags |= SEG_FLAG_HAS_NEXT;
            (pts[i + 2].x as f32, pts[i + 2].y as f32)
        } else {
            (p1.x as f32, p1.y as f32)
        };
        // Average per-vertex scalar_a/scalar_b (uniform on static/city/route lines, smooth on rivers).
        let sa = ((p0.a + p1.a) * 0.5) as f32;
        let sb = ((p0.b + p1.b) * 0.5) as f32;
        out.extend_from_slice(&[
            p0.x as f32,
            p0.y as f32,
            p1.x as f32,
            p1.y as f32,
            p0.d as f32,
            p1.d as f32,
            fid,
            cat,
            sa,
            sb,
            px,
            py,
            nx,
            ny,
            flags as f32,
            max_miter,
        ]);
    }
}
