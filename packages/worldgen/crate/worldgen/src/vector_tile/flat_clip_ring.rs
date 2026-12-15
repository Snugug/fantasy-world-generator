//! 64-strip Y-bucketed CSR spatial index for flat `[x0, y0, x1, y1, ...]` polygon rings,
//! mirroring `YStripFlatRing` (`packages/tiles/src/y-strip-ring.ts`) for coastline mouth clipping.

pub(super) struct FlatClipRing<'a> {
    ring: &'a [f32],
    n: usize,
    pub min_x: f64,
    pub min_y: f64,
    pub max_x: f64,
    pub max_y: f64,
    inv_dy: f64,
    offsets: [u32; 65],
    edges: Vec<u32>,
    pub coast_cat: u8,
}

impl<'a> FlatClipRing<'a> {
    pub(super) fn new(ring: &'a [f32], coast_cat: u8) -> Option<Self> {
        let n = ring.len() >> 1;
        if n < 3 {
            return None;
        }
        let (mut min_x, mut min_y, mut max_x, mut max_y) =
            (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
        for i in 0..n {
            let x = ring[i * 2] as f64;
            let y = ring[i * 2 + 1] as f64;
            min_x = min_x.min(x);
            min_y = min_y.min(y);
            max_x = max_x.max(x);
            max_y = max_y.max(y);
        }
        let span_y = max_y - min_y;
        let inv_dy = if span_y > 1e-12 { 64.0 / span_y } else { 0.0 };
        let mut counts = [0u32; 64];
        let mut s0_arr = vec![0u8; n];
        let mut s1_arr = vec![0u8; n];
        let mut j = n - 1;
        for i in 0..n {
            let yi = ring[i * 2 + 1] as f64;
            let yj = ring[j * 2 + 1] as f64;
            let s0 = if inv_dy > 0.0 {
                (((yi.min(yj) - min_y) * inv_dy).floor() as isize).clamp(0, 63) as usize
            } else {
                0
            };
            let s1 = if inv_dy > 0.0 {
                (((yi.max(yj) - min_y) * inv_dy).floor() as isize).clamp(0, 63) as usize
            } else {
                0
            };
            s0_arr[i] = s0 as u8;
            s1_arr[i] = s1 as u8;
            for c in &mut counts[s0..=s1] {
                *c += 1;
            }
            j = i;
        }
        let mut offsets = [0u32; 65];
        for s in 0..64 {
            offsets[s + 1] = offsets[s] + counts[s];
        }
        let mut edges = vec![0u32; offsets[64] as usize];
        let mut cursor: [u32; 64] = std::array::from_fn(|s| offsets[s]);
        for i in 0..n {
            for s in s0_arr[i] as usize..=s1_arr[i] as usize {
                edges[cursor[s] as usize] = i as u32;
                cursor[s] += 1;
            }
        }
        Some(Self { ring, n, min_x, min_y, max_x, max_y, inv_dy, offsets, edges, coast_cat })
    }

    pub(super) fn contains(&self, x: f64, y: f64) -> bool {
        if x < self.min_x || x > self.max_x || y < self.min_y || y > self.max_y {
            return false;
        }
        let st = if self.inv_dy > 0.0 {
            (((y - self.min_y) * self.inv_dy).floor() as isize).clamp(0, 63) as usize
        } else {
            0
        };
        let mut inside = false;
        for &ei in &self.edges[self.offsets[st] as usize..self.offsets[st + 1] as usize] {
            let i = ei as usize;
            let j = if i == 0 { self.n - 1 } else { i - 1 };
            let xi = self.ring[i * 2] as f64;
            let xj = self.ring[j * 2] as f64;
            if xi.max(xj) < x {
                continue;
            }
            let yi = self.ring[i * 2 + 1] as f64;
            let yj = self.ring[j * 2 + 1] as f64;
            if (yi > y) != (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-18) + xi {
                inside = !inside;
            }
        }
        inside
    }

    pub(super) fn clip_segment(&self, ax: f64, ay: f64, bx: f64, by: f64, out: &mut Vec<(f64, f64)>) {
        let (s_min_x, s_max_x) = (ax.min(bx), ax.max(bx));
        let (s_min_y, s_max_y) = (ay.min(by), ay.max(by));
        if s_max_x < self.min_x || s_min_x > self.max_x || s_max_y < self.min_y || s_min_y > self.max_y {
            return;
        }
        let st0 = if self.inv_dy > 0.0 {
            (((s_min_y - self.min_y) * self.inv_dy).floor() as isize).clamp(0, 63) as usize
        } else {
            0
        };
        let st1 = if self.inv_dy > 0.0 {
            (((s_max_y - self.min_y) * self.inv_dy).floor() as isize).clamp(0, 63) as usize
        } else {
            0
        };
        let (rx, ry) = (bx - ax, by - ay);
        let mut hits: Vec<f64> = vec![0.0, 1.0];
        for st in st0..=st1 {
            for &ei in &self.edges[self.offsets[st] as usize..self.offsets[st + 1] as usize] {
                let i = ei as usize;
                let j = if i == 0 { self.n - 1 } else { i - 1 };
                let (cx, cy) = (self.ring[j * 2] as f64, self.ring[j * 2 + 1] as f64);
                let (dx, dy) = (self.ring[i * 2] as f64, self.ring[i * 2 + 1] as f64);
                if cx.max(dx) < s_min_x || cx.min(dx) > s_max_x || cy.max(dy) < s_min_y || cy.min(dy) > s_max_y {
                    continue;
                }
                let (sx, sy) = (dx - cx, dy - cy);
                let denom = rx * sy - ry * sx;
                if denom.abs() < 1e-15 {
                    continue;
                }
                let (qpx, qpy) = (cx - ax, cy - ay);
                let t = (qpx * sy - qpy * sx) / denom;
                let u = (qpx * ry - qpy * rx) / denom;
                if t > 1e-6 && t < 1.0 - 1e-6 && (-1e-6..=1.0 + 1e-6).contains(&u) {
                    hits.push(t);
                }
            }
        }
        if hits.len() > 2 {
            hits.sort_unstable_by(|p, q| p.total_cmp(q));
        }
        for w in hits.windows(2) {
            if w[1] - w[0] < 1e-6 {
                continue;
            }
            let tm = (w[0] + w[1]) * 0.5;
            if self.contains(ax + rx * tm, ay + ry * tm) {
                out.push((w[0], w[1]));
            }
        }
    }
}
