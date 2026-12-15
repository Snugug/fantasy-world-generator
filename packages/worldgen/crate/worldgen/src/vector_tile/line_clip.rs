//! Preprojected static polyline clipping (Liang-Barsky against `[-128, 4224]`) and fold-free
//! bevel/miter GPU extrusion matching `packages/tiles/src/line-buffer.ts::extrudeVtLines`.

use super::coastlines::StaticLineRaw;
use super::poly_clip::{VT_CLIP_MAX, VT_CLIP_MIN, VT_EXTENT};
use crate::core::geo::lon_lat_to_mercator_normalized;

const MAX_MITER_LENGTH: f64 = 2.5;

pub struct PreprojectedStaticLine {
    pub fid: f32,
    pub cat: f32,
    pub scalar_a: f32,
    pub scalar_b: f32,
    pub min_nx: f64,
    pub min_ny: f64,
    pub max_nx: f64,
    pub max_ny: f64,
    pub nx: Vec<f64>,
    pub ny: Vec<f64>,
}

pub fn preproject_static_lines(raws: &[StaticLineRaw]) -> Vec<PreprojectedStaticLine> {
    let mut out = Vec::with_capacity(raws.len());
    for raw in raws {
        if raw.pts.len() < 2 {
            continue;
        }
        let n = raw.pts.len();
        let mut nx = Vec::with_capacity(n);
        let mut ny = Vec::with_capacity(n);
        let (mut min_nx, mut min_ny, mut max_nx, mut max_ny) =
            (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
        for &[lon, lat] in &raw.pts {
            let [mx, my] = lon_lat_to_mercator_normalized(lon, lat);
            nx.push(mx);
            ny.push(my);
            min_nx = min_nx.min(mx);
            min_ny = min_ny.min(my);
            max_nx = max_nx.max(mx);
            max_ny = max_ny.max(my);
        }
        out.push(PreprojectedStaticLine {
            fid: raw.fid,
            cat: raw.cat,
            scalar_a: raw.scalar_a,
            scalar_b: raw.scalar_b,
            min_nx,
            min_ny,
            max_nx,
            max_ny,
            nx,
            ny,
        });
    }
    out
}

#[inline]
fn clip_seg_box(ax: f64, ay: f64, bx: f64, by: f64) -> Option<(f64, f64)> {
    let dx = bx - ax;
    let dy = by - ay;
    let (mut t0, mut t1) = (0.0_f64, 1.0_f64);
    if dx.abs() < 1e-12 {
        if ax < VT_CLIP_MIN || ax > VT_CLIP_MAX {
            return None;
        }
    } else {
        let inv = 1.0 / dx;
        let mut tx0 = (VT_CLIP_MIN - ax) * inv;
        let mut tx1 = (VT_CLIP_MAX - ax) * inv;
        if tx0 > tx1 {
            std::mem::swap(&mut tx0, &mut tx1);
        }
        t0 = t0.max(tx0);
        t1 = t1.min(tx1);
        if t0 > t1 {
            return None;
        }
    }
    if dy.abs() < 1e-12 {
        if ay < VT_CLIP_MIN || ay > VT_CLIP_MAX {
            return None;
        }
    } else {
        let inv = 1.0 / dy;
        let mut ty0 = (VT_CLIP_MIN - ay) * inv;
        let mut ty1 = (VT_CLIP_MAX - ay) * inv;
        if ty0 > ty1 {
            std::mem::swap(&mut ty0, &mut ty1);
        }
        t0 = t0.max(ty0);
        t1 = t1.min(ty1);
        if t0 > t1 {
            return None;
        }
    }
    if t1 > t0 + 1e-9 { Some((t0, t1)) } else { None }
}

#[derive(Default)]
pub struct LineGpuAcc {
    pub verts: Vec<f32>,
    pub indices: Vec<u32>,
    v_count: u32,
}

impl LineGpuAcc {
    #[inline]
    #[allow(clippy::too_many_arguments)]
    fn emit(&mut self, x: f64, y: f64, ex: f64, ey: f64, dist: f64, side: f32, fid: f32, cat: f32, sa: f32, sb: f32) -> u32 {
        let idx = self.v_count;
        self.v_count += 1;
        self.verts.extend_from_slice(&[x as f32, y as f32, ex as f32, ey as f32, dist as f32, side, fid, cat, sa, sb]);
        idx
    }

    #[inline]
    fn tri(&mut self, a: u32, b: u32, c: u32) {
        self.indices.extend_from_slice(&[a, b, c]);
    }

    fn push_run(&mut self, pts: &[[f64; 2]], fid: f32, cat: f32, sa: f32, sb: f32) {
        let n = pts.len();
        if n < 2 {
            return;
        }
        let mut dist_along = 0.0_f64;
        let mut prev_l: Option<u32> = None;
        let mut prev_r: Option<u32> = None;

        for i in 0..n {
            let [cx, cy] = pts[i];
            let (mut has_prev, mut dpx, mut dpy, mut len_prev) = (false, 0.0, 0.0, f64::INFINITY);
            let (mut has_next, mut dnx, mut dny, mut len_next) = (false, 0.0, 0.0, f64::INFINITY);
            if i > 0 {
                let dx = cx - pts[i - 1][0];
                let dy = cy - pts[i - 1][1];
                let l = (dx * dx + dy * dy).sqrt();
                len_prev = l;
                dist_along += l;
                let inv = if l > 0.0 { 1.0 / l } else { 1.0 };
                dpx = dx * inv;
                dpy = dy * inv;
                has_prev = true;
            }
            if i + 1 < n {
                let dx = pts[i + 1][0] - cx;
                let dy = pts[i + 1][1] - cy;
                let l = (dx * dx + dy * dy).sqrt();
                len_next = l;
                let inv = if l > 0.0 { 1.0 / l } else { 1.0 };
                dnx = dx * inv;
                dny = dy * inv;
                has_next = true;
            }
            let dir_dot = if has_prev && has_next { dpx * dnx + dpy * dny } else { 1.0 };
            let min_seg = len_prev.min(len_next);
            if has_prev && has_next && (dir_dot < 0.906 || (min_seg < 12.0 && dir_dot < 0.995)) {
                let (n1x, n1y) = (-dpy, dpx);
                let (n2x, n2y) = (-dny, dnx);
                let (mut nmx, mut nmy) = (n1x + n2x, n1y + n2y);
                let nm_len = (nmx * nmx + nmy * nmy).sqrt();
                if nm_len < 1e-4 {
                    nmx = dpx;
                    nmy = dpy;
                } else {
                    nmx /= nm_len;
                    nmy /= nm_len;
                }
                let cross = dpx * dny - dpy * dnx;
                if min_seg < 16.0 || dir_dot <= -0.25 {
                    let vl1 = self.emit(cx, cy, -n1x, -n1y, dist_along, -1.0, fid, cat, sa, sb);
                    let vr1 = self.emit(cx, cy, n1x, n1y, dist_along, 1.0, fid, cat, sa, sb);
                    if let (Some(pl), Some(pr)) = (prev_l, prev_r) {
                        self.tri(pl, pr, vl1);
                        self.tri(pr, vr1, vl1);
                    }
                    let vc = self.emit(cx, cy, 0.0, 0.0, dist_along, 0.0, fid, cat, sa, sb);
                    let vl2 = self.emit(cx, cy, -n2x, -n2y, dist_along, -1.0, fid, cat, sa, sb);
                    let vr2 = self.emit(cx, cy, n2x, n2y, dist_along, 1.0, fid, cat, sa, sb);
                    if cross > 0.0 {
                        let vm = self.emit(cx, cy, -nmx, -nmy, dist_along, -1.0, fid, cat, sa, sb);
                        self.tri(vl1, vc, vm);
                        self.tri(vm, vc, vl2);
                    } else {
                        let vm = self.emit(cx, cy, nmx, nmy, dist_along, 1.0, fid, cat, sa, sb);
                        self.tri(vc, vr1, vm);
                        self.tri(vc, vm, vr2);
                    }
                    prev_l = Some(vl2);
                    prev_r = Some(vr2);
                } else {
                    let miter_dot = (nmx * n1x + nmy * n1y).max(0.55);
                    let inner_scale = (1.0 / miter_dot).min(1.4);
                    let (in_x, in_y) = (nmx * inner_scale, nmy * inner_scale);
                    if cross > 0.0 {
                        let v_in = self.emit(cx, cy, in_x, in_y, dist_along, 1.0, fid, cat, sa, sb);
                        let vo1 = self.emit(cx, cy, -n1x, -n1y, dist_along, -1.0, fid, cat, sa, sb);
                        let vom = self.emit(cx, cy, -nmx, -nmy, dist_along, -1.0, fid, cat, sa, sb);
                        let vo2 = self.emit(cx, cy, -n2x, -n2y, dist_along, -1.0, fid, cat, sa, sb);
                        if let (Some(pl), Some(pr)) = (prev_l, prev_r) {
                            self.tri(pl, pr, vo1);
                            self.tri(pr, v_in, vo1);
                        }
                        self.tri(vo1, v_in, vom);
                        self.tri(vom, v_in, vo2);
                        prev_l = Some(vo2);
                        prev_r = Some(v_in);
                    } else {
                        let v_in = self.emit(cx, cy, -in_x, -in_y, dist_along, -1.0, fid, cat, sa, sb);
                        let vo1 = self.emit(cx, cy, n1x, n1y, dist_along, 1.0, fid, cat, sa, sb);
                        let vom = self.emit(cx, cy, nmx, nmy, dist_along, 1.0, fid, cat, sa, sb);
                        let vo2 = self.emit(cx, cy, n2x, n2y, dist_along, 1.0, fid, cat, sa, sb);
                        if let (Some(pl), Some(pr)) = (prev_l, prev_r) {
                            self.tri(pl, pr, v_in);
                            self.tri(pr, vo1, v_in);
                        }
                        self.tri(v_in, vo1, vom);
                        self.tri(v_in, vom, vo2);
                        prev_l = Some(v_in);
                        prev_r = Some(vo2);
                    }
                }
                continue;
            }
            let (mut ex, mut ey) = (0.0, 0.0);
            if !has_prev && has_next {
                ex = -dny;
                ey = dnx;
            } else if has_prev && !has_next {
                ex = -dpy;
                ey = dpx;
            } else if has_prev && has_next {
                let (n1x, n1y) = (-dpy, dpx);
                let (n2x, n2y) = (-dny, dnx);
                let (mut mx, mut my) = (n1x + n2x, n1y + n2y);
                let m_len = (mx * mx + my * my).sqrt();
                if m_len < 1e-4 {
                    ex = n1x;
                    ey = n1y;
                } else {
                    mx /= m_len;
                    my /= m_len;
                    let dot = (mx * n1x + my * n1y).max(1.0 / MAX_MITER_LENGTH);
                    let scale = (1.0 / dot).min(MAX_MITER_LENGTH);
                    ex = mx * scale;
                    ey = my * scale;
                }
            }
            let vl = self.emit(cx, cy, -ex, -ey, dist_along, -1.0, fid, cat, sa, sb);
            let vr = self.emit(cx, cy, ex, ey, dist_along, 1.0, fid, cat, sa, sb);
            if let (Some(pl), Some(pr)) = (prev_l, prev_r) {
                self.tri(pl, pr, vl);
                self.tri(pr, vr, vl);
            }
            prev_l = Some(vl);
            prev_r = Some(vr);
        }
    }
}

pub fn compile_static_lines_for_tile(lines: &[PreprojectedStaticLine], z: u32, x: u32, y: u32) -> LineGpuAcc {
    let scale = (1u64 << z.min(30)) as f64;
    let tx = x as f64;
    let ty = y as f64;
    let tile_min_nx = (tx + VT_CLIP_MIN / VT_EXTENT) / scale;
    let tile_max_nx = (tx + VT_CLIP_MAX / VT_EXTENT) / scale;
    let tile_min_ny = (ty + VT_CLIP_MIN / VT_EXTENT) / scale;
    let tile_max_ny = (ty + VT_CLIP_MAX / VT_EXTENT) / scale;

    let mut acc = LineGpuAcc::default();
    let mut run: Vec<[f64; 2]> = Vec::with_capacity(256);

    for line in lines {
        if line.max_nx < tile_min_nx
            || line.min_nx > tile_max_nx
            || line.max_ny < tile_min_ny
            || line.min_ny > tile_max_ny
        {
            continue;
        }
        run.clear();
        let n = line.nx.len();
        for i in 0..n - 1 {
            let ax = (line.nx[i] * scale - tx) * VT_EXTENT;
            let ay = (line.ny[i] * scale - ty) * VT_EXTENT;
            let bx = (line.nx[i + 1] * scale - tx) * VT_EXTENT;
            let by = (line.ny[i + 1] * scale - ty) * VT_EXTENT;
            let Some((t0, t1)) = clip_seg_box(ax, ay, bx, by) else {
                if run.len() >= 2 {
                    acc.push_run(&run, line.fid, line.cat, line.scalar_a, line.scalar_b);
                }
                run.clear();
                continue;
            };
            if t0 > 1e-6 && !run.is_empty() {
                if run.len() >= 2 {
                    acc.push_run(&run, line.fid, line.cat, line.scalar_a, line.scalar_b);
                }
                run.clear();
            }
            if run.is_empty() {
                run.push([ax + (bx - ax) * t0, ay + (by - ay) * t0]);
            }
            let end_pt = [ax + (bx - ax) * t1, ay + (by - ay) * t1];
            let prev = *run.last().unwrap();
            let dx = end_pt[0] - prev[0];
            let dy = end_pt[1] - prev[1];
            if dx * dx + dy * dy > 1e-6 {
                run.push(end_pt);
            }
            if t1 < 1.0 - 1e-6 {
                if run.len() >= 2 {
                    acc.push_run(&run, line.fid, line.cat, line.scalar_a, line.scalar_b);
                }
                run.clear();
            }
        }
        if run.len() >= 2 {
            acc.push_run(&run, line.fid, line.cat, line.scalar_a, line.scalar_b);
        }
    }
    acc
}
