//! Y-bucketed orthogonal outer-edge projection for river island `mouthBlend` interpolation.

#[derive(Clone, Copy)]
pub(super) struct MercPt {
    pub x: f64,
    pub y: f64,
    pub b: f64,
}

/// The edges of an outer ring bucketed by the y they span, `COUNT` buckets over the ring's height.
/// Each edge is named by its end point `i` (it runs from point `i - 1`).
#[derive(Default)]
pub(super) struct OuterEdgeBuckets {
    /// Bucket `s` holds `edges[bucket_end[s - 1]..bucket_end[s]]` (from 0 for `s = 0`), edges in
    /// ring order.
    bucket_end: Vec<u32>,
    edges: Vec<u32>,
    inv_dy: f64,
    min_ny: f64,
}

const COUNT: usize = 64;

/// Buckets per unit of y for a ring whose y runs `min_ny..=max_ny` (0 for a flat ring, whose
/// edges all fall in bucket 0).
fn buckets_per_y(min_ny: f64, max_ny: f64) -> f64 {
    let span_y = max_ny - min_ny;
    if span_y > 1e-12 { COUNT as f64 / span_y } else { 0.0 }
}

/// The buckets that the edge from y `ya` to y `yb` spans.
fn edge_buckets(ya: f64, yb: f64, min_ny: f64, inv_dy: f64) -> std::ops::RangeInclusive<usize> {
    let bucket_of = |y: f64| {
        if inv_dy > 0.0 {
            (((y - min_ny) * inv_dy).floor() as isize).clamp(0, (COUNT - 1) as isize) as usize
        } else {
            0
        }
    };
    bucket_of(ya.min(yb))..=bucket_of(ya.max(yb))
}

/// How many bucket entries the `n`-point ring whose point `i` has y `y(i)` (running
/// `min_ny..=max_ny`) fills: each edge counts once per bucket it spans.
pub(super) fn bucket_entries(n: usize, y: impl Fn(usize) -> f64, min_ny: f64, max_ny: f64) -> usize {
    let inv_dy = buckets_per_y(min_ny, max_ny);
    (0..n).map(|i| edge_buckets(y((i + n - 1) % n), y(i), min_ny, inv_dy).count()).sum()
}

impl OuterEdgeBuckets {
    /// Buckets the edges of `outer` (whose y runs `min_ny..=max_ny`) by y, reusing the buffers of
    /// the outer ring bucketed before.
    pub(super) fn rebuild(&mut self, outer: &[MercPt], min_ny: f64, max_ny: f64) {
        let inv_dy = buckets_per_y(min_ny, max_ny);
        let n = outer.len();
        let span = |i: usize| edge_buckets(outer[(i + n - 1) % n].y, outer[i].y, min_ny, inv_dy);
        // Count each bucket's edges at `bucket_end[s + 1]`, sum them into starts, then fill each
        // bucket in ring order, advancing its start to its end.
        let ends = &mut self.bucket_end;
        ends.clear();
        ends.resize(COUNT + 1, 0);
        for i in 0..n {
            for s in span(i) {
                ends[s + 1] += 1;
            }
        }
        for s in 0..COUNT {
            ends[s + 1] += ends[s];
        }
        self.edges.clear();
        self.edges.resize(ends[COUNT] as usize, 0);
        for i in 0..n {
            for s in span(i) {
                self.edges[ends[s] as usize] = i as u32;
                ends[s] += 1;
            }
        }
        ends.truncate(COUNT);
        (self.inv_dy, self.min_ny) = (inv_dy, min_ny);
    }

    /// The bytes [`OuterEdgeBuckets::reserve`] asks for.
    pub(super) fn reserved_bytes(entries: usize) -> usize {
        (COUNT + 1 + entries) * std::mem::size_of::<u32>()
    }

    /// Reserves room for `entries` bucket entries (see [`bucket_entries`]).
    pub(super) fn reserve(&mut self, entries: usize) {
        self.bucket_end.reserve_exact(COUNT + 1);
        self.edges.reserve_exact(entries);
    }

    /// The edges of bucket `s`, in ring order.
    fn bucket(&self, s: usize) -> &[u32] {
        let start = if s == 0 { 0 } else { self.bucket_end[s - 1] as usize };
        &self.edges[start..self.bucket_end[s] as usize]
    }

    pub(super) fn project_blend(&self, outer: &[MercPt], px: f64, py: f64) -> Option<f64> {
        let count = COUNT;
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
                for &i in self.bucket(s as usize) {
                    let i = i as usize;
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
