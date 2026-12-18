//! The valley axis a meandering channel migrates about. A point's place in the valley is the axis
//! station nearest to it, and its offset across the valley is its distance from the axis there,
//! both found by position through a bucket grid over the axis vertices. (A channel vertex's index
//! says nothing about where it lies along the valley once the channel has been resampled at a
//! different spacing from its axis, or has lengthened by meandering.)

use super::terrain_surface::{closest_point_on_segment, HydroSurface};
use crate::gen::spline::Point2D;

/// A valley axis, its floor elevation at each vertex, and a bucket grid over its vertices.
pub struct ValleyAxis<'a> {
    pub pts: &'a [Point2D],
    pub elev: &'a [f64],
    origin: Point2D,
    /// Bucket size in degrees of longitude and latitude; each spans at least `cell_m` meters.
    cell_deg: [f64; 2],
    cell_m: f64,
    /// The greatest |latitude| of any axis vertex (degrees).
    max_abs_lat: f64,
    dims: [usize; 2],
    /// Vertex indices by bucket (CSR: bucket `b` holds `items[starts[b]..starts[b + 1]]`).
    starts: Vec<u32>,
    items: Vec<u32>,
}

impl<'a> ValleyAxis<'a> {
    pub fn new(surf: &HydroSurface<'_>, pts: &'a [Point2D], elev: &'a [f64]) -> Self {
        let n = pts.len().max(1);
        let seg_sum: f64 = pts.windows(2).map(|w| surf.dist_m(w[0], w[1])).sum();
        let cell_m = (4.0 * seg_sum / n as f64).max(1_000.0);
        let (mut lo, mut hi) = ([f64::INFINITY; 2], [f64::NEG_INFINITY; 2]);
        for p in pts {
            for a in 0..2 {
                lo[a] = lo[a].min(p[a]);
                hi[a] = hi[a].max(p[a]);
            }
        }
        if pts.is_empty() {
            (lo, hi) = ([0.0; 2], [0.0; 2]);
        }
        let max_abs_lat = lo[1].abs().max(hi[1].abs());
        let cell_deg = [cell_m / surf.m_per_deg_lon(max_abs_lat.min(89.0)), cell_m / surf.m_per_deg_lat];
        let dims = [0, 1].map(|a| (((hi[a] - lo[a]) / cell_deg[a]).floor() as usize + 1).min(4096));
        let mut axis = ValleyAxis { pts, elev, origin: lo, cell_deg, cell_m, max_abs_lat, dims, starts: Vec::new(), items: Vec::new() };
        axis.fill_buckets();
        axis
    }

    /// Bucket of `p`, clamped to the grid.
    fn bucket(&self, p: Point2D) -> [usize; 2] {
        [0, 1].map(|a| (((p[a] - self.origin[a]) / self.cell_deg[a]).floor().max(0.0) as usize).min(self.dims[a] - 1))
    }

    fn fill_buckets(&mut self) {
        let nb = self.dims[0] * self.dims[1];
        let keys: Vec<usize> = self.pts.iter().map(|&p| {
            let [bx, by] = self.bucket(p);
            by * self.dims[0] + bx
        }).collect();
        // Counting sort: `starts[b]` first counts bucket `b`, then marks its end, then (filled
        // from the last vertex back) its start, so each bucket lists its vertices in order.
        let mut starts = vec![0u32; nb + 1];
        for &k in &keys {
            starts[k] += 1;
        }
        for b in 1..=nb {
            starts[b] += starts[b - 1];
        }
        let mut items = vec![0u32; keys.len()];
        for (i, &k) in keys.iter().enumerate().rev() {
            starts[k] -= 1;
            items[starts[k] as usize] = i as u32;
        }
        (self.starts, self.items) = (starts, items);
    }

    /// The axis vertex nearest to `p` and `p`'s distance (m) from the axis polyline beside it.
    pub fn station(&self, surf: &HydroSurface<'_>, p: Point2D) -> (usize, f64) {
        let m = self.pts.len();
        if m < 2 {
            return (0, self.pts.first().map_or(0.0, |&a| surf.dist_m(p, a)));
        }
        let (nearest, mut d) = self.nearest_vertex(surf, p);
        let seg_d = |a: usize| surf.dist_m(p, closest_point_on_segment(p, self.pts[a], self.pts[a + 1]));
        if nearest > 0 {
            d = d.min(seg_d(nearest - 1));
        }
        if nearest + 1 < m {
            d = d.min(seg_d(nearest));
        }
        (nearest, d)
    }

    /// Nearest axis vertex to `p` and its distance (m): buckets searched in growing square rings
    /// until no unsearched bucket can hold a nearer vertex.
    ///
    /// A vertex's distance is measured only when it could be nearest. It is at least its north
    /// offset, and at least its east offset at the highest latitude `p` or the axis reaches, where
    /// a degree of longitude is shortest; a vertex either bound puts beyond the nearest so far is
    /// passed over, which leaves the answer the same and spares its cosine.
    fn nearest_vertex(&self, surf: &HydroSurface<'_>, p: Point2D) -> (usize, f64) {
        // Just under the true bounds, so rounding in the measured distance never tips a skip.
        const UNDER: f64 = 1.0 - 1e-9;
        let m_lat = surf.m_per_deg_lat * UNDER;
        let m_lon = surf.m_per_deg_lon(self.max_abs_lat.max(p[1].abs())) * UNDER;
        let [cx, cy] = self.bucket(p);
        let (mut best, mut best_d) = (0usize, f64::INFINITY);
        let max_r = self.dims[0].max(self.dims[1]);
        for r in 0..=max_r {
            if best_d.is_finite() && (r as f64 - 1.0) * self.cell_m > best_d {
                break;
            }
            let (x0, x1) = (cx.saturating_sub(r), (cx + r).min(self.dims[0] - 1));
            let (y0, y1) = (cy.saturating_sub(r), (cy + r).min(self.dims[1] - 1));
            for by in y0..=y1 {
                for bx in x0..=x1 {
                    if bx.abs_diff(cx) != r && by.abs_diff(cy) != r {
                        continue;
                    }
                    let b = by * self.dims[0] + bx;
                    for &i in &self.items[self.starts[b] as usize..self.starts[b + 1] as usize] {
                        let v = self.pts[i as usize];
                        if (v[1] - p[1]).abs() * m_lat > best_d || (v[0] - p[0]).abs() * m_lon > best_d {
                            continue;
                        }
                        let d = surf.dist_m(p, v);
                        if d < best_d || (d == best_d && (i as usize) < best) {
                            (best, best_d) = (i as usize, d);
                        }
                    }
                }
            }
        }
        (best, best_d)
    }
}
