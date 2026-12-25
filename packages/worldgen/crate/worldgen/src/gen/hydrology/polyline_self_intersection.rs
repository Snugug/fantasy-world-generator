//! The first place a polyline crosses itself, found on a grid of its segments' start points.

use super::fractal_displace_chain::clamp;

#[allow(clippy::too_many_arguments)]
fn compute_segment_intersection_param(ax: f64, ay: f64, bx: f64, by: f64, cx: f64, cy: f64, dx: f64, dy: f64) -> Option<f64> {
    let r_x = bx - ax;
    let r_y = by - ay;
    let s_x = dx - cx;
    let s_y = dy - cy;
    let denom = r_x * s_y - r_y * s_x;
    if denom.abs() <= 1e-12 {
        return None;
    }
    let qp_x = cx - ax;
    let qp_y = cy - ay;
    let t = (qp_x * s_y - qp_y * s_x) / denom;
    let u = (qp_x * r_y - qp_y * r_x) / denom;
    if t > -1e-7 && t < 1.0 + 1e-7 && u > -1e-7 && u < 1.0 + 1e-7 {
        return Some(clamp(t, 0.0, 1.0));
    }
    None
}

/// Where segment `i` of `pts` meets segment `j`, as the parameter along segment `i`.
#[inline]
fn segments_meet(pts: &[[f64; 2]], i: usize, j: usize) -> Option<f64> {
    let (a, b, c, d) = (pts[i], pts[i + 1], pts[j], pts[j + 1]);
    compute_segment_intersection_param(a[0], a[1], b[0], b[1], c[0], c[1], d[0], d[1])
}

/// The first two segments of `pts` that meet, `(i, j, parameter along i)` with `j >= i + 2`:
/// the lowest such `i`, and for it the lowest `j`.
pub(super) fn first_self_intersection(pts: &[[f64; 2]]) -> Option<(usize, usize, f64)> {
    let n = pts.len();
    let longest = pts.windows(2).map(|w| crate::math::len2(w[1][0] - w[0][0], w[1][1] - w[0][1])).fold(0.0, |m, l| {
        if l > m || l.is_nan() {
            l
        } else {
            m
        }
    });
    // The grid's reach is proven for segments up to a degree long; few segments are not worth one.
    if n < 48 || longest.is_nan() || longest > 1.0 || longest <= 0.0 {
        return first_self_intersection_among(pts, |_| 0..n.saturating_sub(1));
    }
    SEGMENT_STARTS.with_borrow_mut(|grid| {
        grid.fill(pts, longest * MEETING_REACH);
        (0..n.saturating_sub(3)).find_map(|i| {
            let mut first: Option<(usize, f64)> = None;
            grid.for_each_near(pts[i], |j| {
                if j >= i + 2 && first.is_none_or(|(fj, _)| j < fj) {
                    if let Some(t) = segments_meet(pts, i, j) {
                        first = Some((j, t));
                    }
                }
            });
            first.map(|(j, t)| (i, j, t))
        })
    })
}

/// `first_self_intersection`, trying for each segment `i` the later segments of `candidates(i)`
/// in ascending order.
fn first_self_intersection_among(
    pts: &[[f64; 2]],
    candidates: impl Fn(usize) -> std::ops::Range<usize>,
) -> Option<(usize, usize, f64)> {
    (0..pts.len().saturating_sub(3)).find_map(|i| {
        candidates(i).filter(|&j| j >= i + 2).find_map(|j| segments_meet(pts, i, j).map(|t| (i, j, t)))
    })
}

/// Two segments that `compute_segment_intersection_param` finds meeting start within this many
/// lengths of the longer one of each other, on each axis.
///
/// The parameters it accepts lie in `[-1e-7, 1 + 1e-7]` and are computed from cross products of
/// the segments `r`, `s` and the offset `q` between their starts, over a denominator above
/// `1e-12`. Rounding moves a numerator by at most `6.7e-16 |q| L` and the denominator by at most
/// `6.7e-16 L^2` (`L` the longer length, at most 1), so the exact parameters `t`, `u` of the
/// lines' meeting point are within `(1 + 1e-7 + 6.7e-4 |q| L) / (1 - 6.7e-4)` in size. As
/// `q = t r - u s` exactly, `|q| <= L (|t| + |u|)`, which gives `|q| <= 2.005 L`.
const MEETING_REACH: f64 = 2.1;

thread_local! {
    /// This thread's grid of segment starts, reused from one polyline to the next.
    static SEGMENT_STARTS: std::cell::RefCell<SegmentStarts> = std::cell::RefCell::default();
}

/// The segments of a polyline bucketed by their start point in a square grid whose cells are at
/// least the reach asked for: segments starting within that reach of a point on each axis are in
/// the 3x3 cells around the point's.
#[derive(Default)]
struct SegmentStarts {
    origin: [f64; 2],
    inv_cell: f64,
    dims: [usize; 2],
    /// Cell `b` holds `segments[offsets[b]..offsets[b + 1]]`, ascending.
    offsets: Vec<u32>,
    segments: Vec<u32>,
    cursor: Vec<u32>,
}

impl SegmentStarts {
    /// Buckets the segments of `pts` (each by its first point) in cells at least `reach` wide.
    fn fill(&mut self, pts: &[[f64; 2]], reach: f64) {
        let lo = pts.iter().fold([f64::INFINITY; 2], |m, p| [m[0].min(p[0]), m[1].min(p[1])]);
        let hi = pts.iter().fold([f64::NEG_INFINITY; 2], |m, p| [m[0].max(p[0]), m[1].max(p[1])]);
        let span = (hi[0] - lo[0]).max(hi[1] - lo[1]);
        // No more cells than a few per segment, however small the reach.
        let cell = reach.max(span / (2.0 * (pts.len() as f64).sqrt()));
        self.origin = lo;
        self.inv_cell = 1.0 / cell;
        self.dims = [0, 1].map(|k| ((hi[k] - lo[k]) * self.inv_cell) as usize + 1);
        let segment_count = pts.len() - 1;
        self.offsets.clear();
        self.offsets.resize(self.dims[0] * self.dims[1] + 1, 0);
        for p in &pts[..segment_count] {
            let b = self.bucket(*p);
            self.offsets[b + 1] += 1;
        }
        for b in 1..self.offsets.len() {
            self.offsets[b] += self.offsets[b - 1];
        }
        self.cursor.clear();
        self.cursor.extend_from_slice(&self.offsets[..self.offsets.len() - 1]);
        self.segments.clear();
        self.segments.resize(segment_count, 0);
        for (j, p) in pts[..segment_count].iter().enumerate() {
            let b = self.bucket(*p);
            self.segments[self.cursor[b] as usize] = j as u32;
            self.cursor[b] += 1;
        }
    }

    /// The column and row of the cell holding `p`.
    #[inline]
    fn cell_of(&self, p: [f64; 2]) -> [usize; 2] {
        [0, 1].map(|k| (((p[k] - self.origin[k]) * self.inv_cell) as usize).min(self.dims[k] - 1))
    }

    #[inline]
    fn bucket(&self, p: [f64; 2]) -> usize {
        let [cx, cy] = self.cell_of(p);
        cy * self.dims[0] + cx
    }

    /// Calls `visit` with every segment starting in the 3x3 cells around `p`'s.
    #[inline]
    fn for_each_near(&self, p: [f64; 2], mut visit: impl FnMut(usize)) {
        let [cx, cy] = self.cell_of(p);
        for by in cy.saturating_sub(1)..=(cy + 1).min(self.dims[1] - 1) {
            for bx in cx.saturating_sub(1)..=(cx + 1).min(self.dims[0] - 1) {
                let b = by * self.dims[0] + bx;
                for &j in &self.segments[self.offsets[b] as usize..self.offsets[b + 1] as usize] {
                    visit(j as usize);
                }
            }
        }
    }
}
