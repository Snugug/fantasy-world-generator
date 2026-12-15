//! Fold-free extruded GPU line mesh builder and Liang-Barsky tile clipper for continuous tapered
//! river runs, bit-identical to `packages/tiles/src/river-line-mesh.ts`.

pub const RIVER_TILE_EXTENT: f64 = 4096.0;
pub const RIVER_TILE_BUFFER: f64 = 1024.0;
pub const RIVER_CLIP_MIN: f64 = -RIVER_TILE_BUFFER;
pub const RIVER_CLIP_MAX: f64 = RIVER_TILE_EXTENT + RIVER_TILE_BUFFER;

#[derive(Clone, Copy, Debug)]
pub struct RiverPt {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub b: f64,
    pub d: f64,
}

/// Allocation-free Liang-Barsky segment clip against `[RIVER_CLIP_MIN, RIVER_CLIP_MAX]^2`.
#[inline]
pub fn clip_river_seg_interval(ax: f64, ay: f64, bx: f64, by: f64) -> Option<(f64, f64)> {
    let dx = bx - ax;
    let dy = by - ay;
    let mut t0 = 0.0_f64;
    let mut t1 = 1.0_f64;

    if dx.abs() < 1e-12 {
        if ax < RIVER_CLIP_MIN || ax > RIVER_CLIP_MAX {
            return None;
        }
    } else {
        let inv_dx = 1.0 / dx;
        let mut tx0 = (RIVER_CLIP_MIN - ax) * inv_dx;
        let mut tx1 = (RIVER_CLIP_MAX - ax) * inv_dx;
        if tx0 > tx1 {
            std::mem::swap(&mut tx0, &mut tx1);
        }
        if tx0 > t0 {
            t0 = tx0;
        }
        if tx1 < t1 {
            t1 = tx1;
        }
        if t0 > t1 {
            return None;
        }
    }

    if dy.abs() < 1e-12 {
        if ay < RIVER_CLIP_MIN || ay > RIVER_CLIP_MAX {
            return None;
        }
    } else {
        let inv_dy = 1.0 / dy;
        let mut ty0 = (RIVER_CLIP_MIN - ay) * inv_dy;
        let mut ty1 = (RIVER_CLIP_MAX - ay) * inv_dy;
        if ty0 > ty1 {
            std::mem::swap(&mut ty0, &mut ty1);
        }
        if ty0 > t0 {
            t0 = ty0;
        }
        if ty1 < t1 {
            t1 = ty1;
        }
        if t0 > t1 {
            return None;
        }
    }

    if t1 > t0 + 1e-9 { Some((t0, t1)) } else { None }
}

/// Fold-free extruded GPU line mesh builder for continuous per-vertex tapered river runs.
#[derive(Default)]
pub struct RiverLineMeshBuilder {
    pub verts: Vec<f32>,
    pub indices: Vec<u32>,
    v_count: u32,
}

impl RiverLineMeshBuilder {
    pub fn with_capacity(verts_cap: usize, idx_cap: usize) -> Self {
        Self { verts: Vec::with_capacity(verts_cap), indices: Vec::with_capacity(idx_cap), v_count: 0 }
    }

    #[inline]
    fn emit(&mut self, p: RiverPt, ex: f64, ey: f64, side_sign: f32, fid: f32, cat: f32) -> u32 {
        let idx = self.v_count;
        self.v_count += 1;
        self.verts.extend_from_slice(&[
            p.x as f32,
            p.y as f32,
            ex as f32,
            ey as f32,
            p.d as f32,
            side_sign,
            fid,
            cat,
            p.w as f32,
            p.b as f32,
        ]);
        idx
    }

    #[inline]
    fn tri(&mut self, a: u32, b: u32, c: u32) {
        self.indices.extend_from_slice(&[a, b, c]);
    }

    pub fn push_run(&mut self, pts: &[RiverPt], fid: f32, cat: f32) {
        let n = pts.len();
        if n < 2 {
            return;
        }
        let mut prev_l: Option<u32> = None;
        let mut prev_r: Option<u32> = None;

        for i in 0..n {
            let curr = pts[i];
            let mut has_prev = false;
            let (mut dpx, mut dpy) = (0.0, 0.0);
            let mut len_prev = f64::INFINITY;
            let mut has_next = false;
            let (mut dnx, mut dny) = (0.0, 0.0);
            let mut len_next = f64::INFINITY;

            if i > 0 {
                let prev = pts[i - 1];
                let dx = curr.x - prev.x;
                let dy = curr.y - prev.y;
                len_prev = (dx * dx + dy * dy).sqrt();
                if len_prev > 1e-6 {
                    dpx = dx / len_prev;
                    dpy = dy / len_prev;
                    has_prev = true;
                }
            }
            if i + 1 < n {
                let next = pts[i + 1];
                let dx = next.x - curr.x;
                let dy = next.y - curr.y;
                len_next = (dx * dx + dy * dy).sqrt();
                if len_next > 1e-6 {
                    dnx = dx / len_next;
                    dny = dy / len_next;
                    has_next = true;
                }
            }

            let dir_dot = if has_prev && has_next { dpx * dnx + dpy * dny } else { 1.0 };
            let min_seg = len_prev.min(len_next);
            if has_prev && has_next && (dir_dot < 0.906 || (min_seg < 12.0 && dir_dot < 0.995)) {
                let (n1x, n1y) = (-dpy, dpx);
                let (n2x, n2y) = (-dny, dnx);
                let mut nmx = n1x + n2x;
                let mut nmy = n1y + n2y;
                let nm_len = (nmx * nmx + nmy * nmy).sqrt();
                if nm_len < 1e-4 {
                    nmx = dpx;
                    nmy = dpy;
                } else {
                    nmx /= nm_len;
                    nmy /= nm_len;
                }
                let cross = dpx * dny - dpy * dnx;
                let use_center_bevel = min_seg < 16.0 || dir_dot <= -0.25;

                if use_center_bevel {
                    let vl1 = self.emit(curr, -n1x, -n1y, -1.0, fid, cat);
                    let vr1 = self.emit(curr, n1x, n1y, 1.0, fid, cat);
                    if let (Some(pl), Some(pr)) = (prev_l, prev_r) {
                        self.tri(pl, pr, vl1);
                        self.tri(pr, vr1, vl1);
                    }
                    let vc = self.emit(curr, 0.0, 0.0, 0.0, fid, cat);
                    let vl2 = self.emit(curr, -n2x, -n2y, -1.0, fid, cat);
                    let vr2 = self.emit(curr, n2x, n2y, 1.0, fid, cat);
                    if cross > 0.0 {
                        let v_out_m = self.emit(curr, -nmx, -nmy, -1.0, fid, cat);
                        self.tri(vl1, vc, v_out_m);
                        self.tri(v_out_m, vc, vl2);
                    } else {
                        let v_out_m = self.emit(curr, nmx, nmy, 1.0, fid, cat);
                        self.tri(vc, vr1, v_out_m);
                        self.tri(vc, v_out_m, vr2);
                    }
                    prev_l = Some(vl2);
                    prev_r = Some(vr2);
                } else {
                    let miter_dot = (nmx * n1x + nmy * n1y).max(0.55);
                    let inner_scale = (1.0 / miter_dot).min(1.4);
                    let in_x = nmx * inner_scale;
                    let in_y = nmy * inner_scale;
                    if cross > 0.0 {
                        let v_in = self.emit(curr, in_x, in_y, 1.0, fid, cat);
                        let v_out1 = self.emit(curr, -n1x, -n1y, -1.0, fid, cat);
                        let v_out_m = self.emit(curr, -nmx, -nmy, -1.0, fid, cat);
                        let v_out2 = self.emit(curr, -n2x, -n2y, -1.0, fid, cat);
                        if let (Some(pl), Some(pr)) = (prev_l, prev_r) {
                            self.tri(pl, pr, v_out1);
                            self.tri(pr, v_in, v_out1);
                        }
                        self.tri(v_out1, v_in, v_out_m);
                        self.tri(v_out_m, v_in, v_out2);
                        prev_l = Some(v_out2);
                        prev_r = Some(v_in);
                    } else {
                        let v_in = self.emit(curr, -in_x, -in_y, -1.0, fid, cat);
                        let v_out1 = self.emit(curr, n1x, n1y, 1.0, fid, cat);
                        let v_out_m = self.emit(curr, nmx, nmy, 1.0, fid, cat);
                        let v_out2 = self.emit(curr, n2x, n2y, 1.0, fid, cat);
                        if let (Some(pl), Some(pr)) = (prev_l, prev_r) {
                            self.tri(pl, pr, v_in);
                            self.tri(pr, v_out1, v_in);
                        }
                        self.tri(v_in, v_out1, v_out_m);
                        self.tri(v_in, v_out_m, v_out2);
                        prev_l = Some(v_in);
                        prev_r = Some(v_out2);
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
                let mut mx = n1x + n2x;
                let mut my = n1y + n2y;
                let m_len = (mx * mx + my * my).sqrt();
                if m_len < 1e-4 {
                    ex = n1x;
                    ey = n1y;
                } else {
                    mx /= m_len;
                    my /= m_len;
                    let dot = (mx * n1x + my * n1y).max(0.55);
                    let scale = (1.0 / dot).min(1.8);
                    ex = mx * scale;
                    ey = my * scale;
                }
            }
            let vl = self.emit(curr, -ex, -ey, -1.0, fid, cat);
            let vr = self.emit(curr, ex, ey, 1.0, fid, cat);
            if let (Some(pl), Some(pr)) = (prev_l, prev_r) {
                self.tri(pl, pr, vl);
                self.tri(pr, vr, vl);
            }
            prev_l = Some(vl);
            prev_r = Some(vr);
        }
    }

    /// Packs `[vert_len, idx_len, verts..., indices...]` little-endian 4-byte-aligned buffer.
    pub fn pack_binary(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity((2 + self.verts.len() + self.indices.len()) * 4);
        out.extend_from_slice(&(self.verts.len() as u32).to_le_bytes());
        out.extend_from_slice(&(self.indices.len() as u32).to_le_bytes());
        for &v in &self.verts {
            out.extend_from_slice(&v.to_le_bytes());
        }
        for &i in &self.indices {
            out.extend_from_slice(&i.to_le_bytes());
        }
        out
    }
}
