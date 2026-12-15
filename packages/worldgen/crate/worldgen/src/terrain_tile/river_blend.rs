//! Y-bucketed orthogonal outer-edge projection for river island `mouthBlend` interpolation,
//! matching `packages/tiles/src/y-strip-ring.ts` (`buildOuterEdgeBuckets`, `projectBlendWithBuckets`).

#[derive(Clone, Copy)]
pub(super) struct MercPt {
    pub x: f64,
    pub y: f64,
    pub b: f64,
}

pub(super) struct OuterEdgeBuckets {
    buckets: Vec<Vec<usize>>,
    inv_dy: f64,
    min_ny: f64,
}

impl OuterEdgeBuckets {
    pub(super) fn build(outer: &[MercPt], min_ny: f64, max_ny: f64) -> Self {
        const COUNT: usize = 64;
        let span_y = max_ny - min_ny;
        let inv_dy = if span_y > 1e-12 { COUNT as f64 / span_y } else { 0.0 };
        let mut buckets = vec![Vec::new(); COUNT];
        let n = outer.len();
        let mut j = n - 1;
        for i in 0..n {
            let ya = outer[j].y;
            let yb = outer[i].y;
            let lo = ya.min(yb);
            let hi = ya.max(yb);
            let s0 = if inv_dy > 0.0 {
                (((lo - min_ny) * inv_dy).floor() as isize).clamp(0, (COUNT - 1) as isize) as usize
            } else {
                0
            };
            let s1 = if inv_dy > 0.0 {
                (((hi - min_ny) * inv_dy).floor() as isize).clamp(0, (COUNT - 1) as isize) as usize
            } else {
                0
            };
            for s in s0..=s1 {
                buckets[s].push(i);
            }
            j = i;
        }
        Self { buckets, inv_dy, min_ny }
    }

    pub(super) fn project_blend(&self, outer: &[MercPt], px: f64, py: f64) -> Option<f64> {
        let count = self.buckets.len();
        let n = outer.len();
        let c = if self.inv_dy > 0.0 {
            (((py - self.min_ny) * self.inv_dy).floor() as isize).clamp(0, (count - 1) as isize)
        } else {
            0
        };
        let mut best_d2 = f64::INFINITY;
        let mut best_b = outer[0].b;
        let step_y = if self.inv_dy > 0.0 { 1.0 / self.inv_dy } else { f64::INFINITY };
        for rad in 0..count as isize {
            if rad > 1 {
                let d_min = (rad - 1) as f64 * step_y;
                if d_min * d_min > best_d2 {
                    break;
                }
            }
            let sides = if rad == 0 { 1 } else { 2 };
            for side in 0..sides {
                let s = if side == 0 { c - rad } else { c + rad };
                if s < 0 || s >= count as isize {
                    continue;
                }
                for &i in &self.buckets[s as usize] {
                    let j = if i == 0 { n - 1 } else { i - 1 };
                    let a = outer[j];
                    let b = outer[i];
                    let vx = b.x - a.x;
                    let vy = b.y - a.y;
                    let len_sq = vx * vx + vy * vy;
                    let t = if len_sq > 1e-24 {
                        (((px - a.x) * vx + (py - a.y) * vy) / len_sq).clamp(0.0, 1.0)
                    } else {
                        0.0
                    };
                    let dx = px - (a.x + vx * t);
                    let dy = py - (a.y + vy * t);
                    let d2 = dx * dx + dy * dy;
                    if d2 < best_d2 {
                        best_d2 = d2;
                        best_b = a.b + (b.b - a.b) * t;
                    }
                }
            }
        }
        if best_d2.is_finite() { Some(best_b) } else { None }
    }
}

pub(super) fn project_blend_linear(outer: &[MercPt], px: f64, py: f64) -> f64 {
    let n = outer.len();
    if n == 0 {
        return 0.0;
    }
    if n == 1 {
        return outer[0].b;
    }
    let mut best_d2 = f64::INFINITY;
    let mut best_b = outer[0].b;
    let mut j = n - 1;
    for i in 0..n {
        let a = outer[j];
        let b = outer[i];
        let vx = b.x - a.x;
        let vy = b.y - a.y;
        let len_sq = vx * vx + vy * vy;
        let t = if len_sq > 1e-24 {
            (((px - a.x) * vx + (py - a.y) * vy) / len_sq).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let dx = px - (a.x + vx * t);
        let dy = py - (a.y + vy * t);
        let d2 = dx * dx + dy * dy;
        if d2 < best_d2 {
            best_d2 = d2;
            best_b = a.b + (b.b - a.b) * t;
        }
        j = i;
    }
    best_b
}
