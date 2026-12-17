//! Cutting world geometry to one tile: normalized Mercator to the tile's `4096`-unit square, and the
//! square (grown by a buffer so strokes and fills run past the edge) cut out of segments and
//! triangles. Used by the static vector layers and the river layers.

/// The tile's side in tile units.
pub const TILE_EXTENT: f64 = 4096.0;

/// The square `[lo, hi]²` (tile units) a layer keeps of each tile: the tile and a buffer around it.
#[derive(Clone, Copy, Debug)]
pub struct ClipBox {
    pub lo: f64,
    pub hi: f64,
}

/// Where a triangle lies against a [`ClipBox`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Placement {
    Outside,
    Inside,
    Crossing,
}

/// Keeps the part of the polygon `src` on one side of the line `p[axis] == limit` (`above`: where
/// `p[axis] >= limit`). Components other than x and y are interpolated along cut edges.
fn keep_side<const N: usize>(src: &[[f64; N]], dst: &mut [[f64; N]; 8], axis: usize, limit: f64, above: bool) -> usize {
    let inside = |p: &[f64; N]| if above { p[axis] >= limit } else { p[axis] <= limit };
    let Some(&last) = src.last() else { return 0 };
    let (mut prev, mut n) = (last, 0);
    for &c in src {
        if inside(&c) != inside(&prev) {
            let d = c[axis] - prev[axis];
            let t = (limit - prev[axis]) / if d != 0.0 { d } else { 1e-12 };
            let mut cut: [f64; N] = std::array::from_fn(|k| prev[k] + (c[k] - prev[k]) * t);
            cut[axis] = limit;
            dst[n] = cut;
            n += 1;
        }
        if inside(&c) {
            dst[n] = c;
            n += 1;
        }
        prev = c;
    }
    n
}

impl ClipBox {
    /// The tile and `buffer` tile units around it.
    pub const fn with_buffer(buffer: f64) -> Self {
        ClipBox { lo: -buffer, hi: TILE_EXTENT + buffer }
    }

    /// Where triangle `tri` (x and y its corners' first two components) lies against the box.
    pub fn place<const N: usize>(&self, tri: &[[f64; N]; 3]) -> Placement {
        let (min_x, max_x) = (tri[0][0].min(tri[1][0]).min(tri[2][0]), tri[0][0].max(tri[1][0]).max(tri[2][0]));
        let (min_y, max_y) = (tri[0][1].min(tri[1][1]).min(tri[2][1]), tri[0][1].max(tri[1][1]).max(tri[2][1]));
        if max_x < self.lo || min_x > self.hi || max_y < self.lo || min_y > self.hi {
            Placement::Outside
        } else if min_x >= self.lo && max_x <= self.hi && min_y >= self.lo && max_y <= self.hi {
            Placement::Inside
        } else {
            Placement::Crossing
        }
    }

    /// The part of segment `a`–`b` inside the box, as the range `(t0, t1)` of `a + t (b - a)`;
    /// `None` when less than a point of it is inside.
    pub fn segment(&self, a: [f64; 2], b: [f64; 2]) -> Option<(f64, f64)> {
        let (mut t0, mut t1) = (0.0_f64, 1.0_f64);
        for k in 0..2 {
            let d = b[k] - a[k];
            if d.abs() < 1e-12 {
                if a[k] < self.lo || a[k] > self.hi {
                    return None;
                }
                continue;
            }
            let (u, v) = ((self.lo - a[k]) / d, (self.hi - a[k]) / d);
            t0 = t0.max(u.min(v));
            t1 = t1.min(u.max(v));
            if t0 > t1 {
                return None;
            }
        }
        (t1 > t0 + 1e-9).then_some((t0, t1))
    }

    /// The part of triangle `tri` inside the box, as a convex polygon of up to 7 corners written to
    /// `out`; returns the corner count (0 when nothing of area is inside). Components after x and y
    /// are interpolated along cut edges.
    pub fn triangle<const N: usize>(&self, tri: [[f64; N]; 3], out: &mut [[f64; N]; 8]) -> usize {
        let mut poly = [[0.0; N]; 8];
        poly[..3].copy_from_slice(&tri);
        let mut n = 3;
        for (axis, limit, above) in [(0, self.lo, true), (0, self.hi, false), (1, self.lo, true), (1, self.hi, false)] {
            n = keep_side(&poly[..n], out, axis, limit, above);
            if n < 3 {
                return 0;
            }
            poly[..n].copy_from_slice(&out[..n]);
        }
        n
    }
}

/// Tile `(z, x, y)` of the normalized Mercator square.
#[derive(Clone, Copy, Debug)]
pub struct TileFrame {
    /// Tiles per side at this zoom.
    pub scale: f64,
    x: f64,
    y: f64,
}

impl TileFrame {
    pub fn new(z: u32, x: u32, y: u32) -> Self {
        TileFrame { scale: (1u64 << z.min(30)) as f64, x: x as f64, y: y as f64 }
    }

    /// Normalized Mercator point `p` in this tile's units.
    #[inline]
    pub fn to_tile(&self, p: [f64; 2]) -> [f64; 2] {
        [(p[0] * self.scale - self.x) * TILE_EXTENT, (p[1] * self.scale - self.y) * TILE_EXTENT]
    }

    /// `clip` in normalized Mercator, as its lowest and highest corners.
    pub fn normalized(&self, clip: ClipBox) -> [[f64; 2]; 2] {
        let at = |v: f64, origin: f64| (origin + v / TILE_EXTENT) / self.scale;
        [[at(clip.lo, self.x), at(clip.lo, self.y)], [at(clip.hi, self.x), at(clip.hi, self.y)]]
    }

    /// Whether the normalized Mercator box `[lo, hi]` touches `clip`.
    pub fn touches(&self, clip: ClipBox, lo: [f64; 2], hi: [f64; 2]) -> bool {
        let [c_lo, c_hi] = self.normalized(clip);
        hi[0] >= c_lo[0] && lo[0] <= c_hi[0] && hi[1] >= c_lo[1] && lo[1] <= c_hi[1]
    }
}

#[cfg(test)]
mod tests {
    use super::{ClipBox, Placement};

    fn area(poly: &[[f64; 3]]) -> f64 {
        (0..poly.len()).map(|i| {
            let (a, b) = (poly[i], poly[(i + 1) % poly.len()]);
            a[0] * b[1] - b[0] * a[1]
        }).sum::<f64>() / 2.0
    }

    /// A triangle sticking out of the box keeps exactly its part inside: corners in the box, area
    /// equal to the overlap, and the third component interpolated linearly (here it is `x + 2y`,
    /// so it must stay equal to that at every corner).
    #[test]
    fn a_triangle_keeps_exactly_its_part_inside() {
        let clip = ClipBox { lo: 0.0, hi: 10.0 };
        let f = |x: f64, y: f64| [x, y, x + 2.0 * y];
        // x ≥ -2, y ≥ -2, x + y ≤ 12: the box minus its corner beyond x + y = 12 (area 32).
        let tri = [f(-2.0, -2.0), f(14.0, -2.0), f(-2.0, 14.0)];
        assert_eq!(clip.place(&tri), Placement::Crossing);
        let mut out = [[0.0; 3]; 8];
        let n = clip.triangle(tri, &mut out);
        for p in &out[..n] {
            assert!((0.0..=10.0).contains(&p[0]) && (0.0..=10.0).contains(&p[1]), "{p:?} is outside");
            assert!((p[2] - (p[0] + 2.0 * p[1])).abs() < 1e-9, "{p:?} is not interpolated");
        }
        assert!((area(&out[..n]) - 68.0).abs() < 1e-9, "area {}", area(&out[..n]));
        let inside = [f(1.0, 1.0), f(9.0, 1.0), f(1.0, 9.0)];
        assert_eq!(clip.place(&inside), Placement::Inside);
        let far = [f(20.0, 20.0), f(30.0, 20.0), f(20.0, 30.0)];
        assert_eq!(clip.place(&far), Placement::Outside);
        assert_eq!(clip.triangle(far, &mut out), 0);
    }

    /// The kept range of a segment ends on the box's edges, and segments outside give `None`.
    #[test]
    fn a_segment_keeps_the_range_inside() {
        let clip = ClipBox { lo: 0.0, hi: 10.0 };
        let (t0, t1) = clip.segment([-10.0, 5.0], [20.0, 5.0]).unwrap();
        assert!((t0 - 1.0 / 3.0).abs() < 1e-12 && (t1 - 2.0 / 3.0).abs() < 1e-12);
        assert_eq!(clip.segment([2.0, 2.0], [8.0, 8.0]), Some((0.0, 1.0)));
        assert_eq!(clip.segment([-5.0, 12.0], [15.0, 12.0]), None);
        assert_eq!(clip.segment([-5.0, 0.0], [5.0, -10.0]), None);
    }
}
