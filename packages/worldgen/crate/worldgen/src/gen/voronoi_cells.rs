//! Voronoi cells of a point set, clipped to a rectangle.
//!
//! Four guard points far outside the rectangle are triangulated with the input so that every input
//! point is interior and its cell is the closed ring of circumcentres around it. The guards sit more
//! than 1.5 times the extent of the rectangle and the points away, so no point of the rectangle is
//! nearer a guard than its nearest input point: inside the rectangle the cells are exact.

use super::triangulation::{circumcenter, next, Neighbors, Triangulation, NONE};

pub struct VoronoiCells {
    /// Input point count; the guards follow them.
    n: usize,
    tri: Triangulation,
    inedge: Vec<u32>,
    centers: Vec<[f64; 2]>,
    bounds: [f64; 4],
}

impl VoronoiCells {
    /// Cells of `pts` within `bounds` = `[x_min, y_min, x_max, y_max]`.
    pub fn new(pts: &[[f64; 2]], bounds: [f64; 4]) -> VoronoiCells {
        let [mut x0, mut y0, mut x1, mut y1] = bounds;
        for p in pts {
            (x0, y0, x1, y1) = (x0.min(p[0]), y0.min(p[1]), x1.max(p[0]), y1.max(p[1]));
        }
        let r = 10.0 * (x1 - x0).max(y1 - y0).max(f64::MIN_POSITIVE);
        let (cx, cy) = ((x0 + x1) / 2.0, (y0 + y1) / 2.0);
        let mut all = Vec::with_capacity(pts.len() + 4);
        all.extend_from_slice(pts);
        all.extend([[cx - r, cy - r], [cx + r, cy - r], [cx + r, cy + r], [cx - r, cy + r]]);
        let tri = Triangulation::new(&all);
        let inedge = tri.inedges(all.len());
        let centers = tri
            .triangles
            .chunks_exact(3)
            .map(|t| circumcenter(all[t[0] as usize], all[t[1] as usize], all[t[2] as usize]))
            .collect();
        VoronoiCells { n: pts.len(), tri, inedge, centers, bounds }
    }

    /// Point `i`'s cell within the bounds, counter-clockwise and not closed (last != first); `None`
    /// for a duplicate point or a cell outside the bounds.
    pub fn cell(&self, i: usize) -> Option<Vec<[f64; 2]>> {
        let e0 = self.inedge[i];
        if e0 == NONE {
            return None;
        }
        let mut ring = Vec::with_capacity(8);
        let mut e = e0;
        loop {
            ring.push(self.centers[e as usize / 3]);
            e = self.tri.halfedges[next(e as usize)];
            if e == e0 || e == NONE {
                break;
            }
        }
        // The walk turns clockwise.
        ring.reverse();
        let ring = clip_to_rect(ring, self.bounds);
        (ring.len() >= 3).then_some(ring)
    }

    /// Each input point's neighbours (points whose cells share an edge), counter-clockwise.
    pub fn neighbors(&self) -> Neighbors {
        let all = self.tri.neighbors(self.n + 4);
        let mut offsets = Vec::with_capacity(self.n + 1);
        let mut list = Vec::with_capacity(all.list.len());
        for i in 0..self.n {
            offsets.push(list.len() as u32);
            list.extend(all.of(i).iter().filter(|&&j| (j as usize) < self.n));
        }
        offsets.push(list.len() as u32);
        Neighbors { offsets, list }
    }
}

/// A convex polygon clipped to `[x_min, y_min, x_max, y_max]` (Sutherland-Hodgman).
fn clip_to_rect(mut poly: Vec<[f64; 2]>, [x0, y0, x1, y1]: [f64; 4]) -> Vec<[f64; 2]> {
    // Each side as (axis, limit, keep the side above the limit).
    for (axis, limit, above) in [(0, x0, true), (0, x1, false), (1, y0, true), (1, y1, false)] {
        let inside = |p: &[f64; 2]| if above { p[axis] >= limit } else { p[axis] <= limit };
        let mut out = Vec::with_capacity(poly.len() + 2);
        for k in 0..poly.len() {
            let (a, b) = (poly[k], poly[(k + 1) % poly.len()]);
            if inside(&a) {
                out.push(a);
            }
            if inside(&a) != inside(&b) {
                let t = (limit - a[axis]) / (b[axis] - a[axis]);
                let mut p = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
                p[axis] = limit;
                out.push(p);
            }
        }
        out.dedup();
        if out.len() > 1 && out.first() == out.last() {
            out.pop();
        }
        poly = out;
    }
    poly
}
