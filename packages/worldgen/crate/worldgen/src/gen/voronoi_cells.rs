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
            .as_chunks::<3>().0.iter()
            .map(|t| circumcenter(all[t[0] as usize], all[t[1] as usize], all[t[2] as usize]))
            .collect();
        VoronoiCells { n: pts.len(), tri, inedge, centers, bounds }
    }

    /// Point `i`'s cell within the bounds, counter-clockwise and not closed (last != first); `None`
    /// for a duplicate point or a cell outside the bounds.
    pub fn cell(&self, i: usize) -> Option<Vec<[f64; 2]>> {
        let mut poly = Vec::with_capacity(8);
        let mut scratch = Vec::with_capacity(8);
        self.cell_into(i, &mut poly, &mut scratch).then_some(poly)
    }

    /// Writes point `i`'s clipped cell into `poly`, reusing `poly` and `scratch` to avoid per-cell
    /// heap allocations. Returns `false` for a duplicate point or a cell outside the bounds.
    pub fn cell_into(&self, i: usize, poly: &mut Vec<[f64; 2]>, scratch: &mut Vec<[f64; 2]>) -> bool {
        poly.clear();
        let e0 = self.inedge[i];
        if e0 == NONE {
            return false;
        }
        let mut e = e0;
        loop {
            poly.push(self.centers[e as usize / 3]);
            e = self.tri.halfedges[next(e as usize)];
            if e == e0 || e == NONE {
                break;
            }
        }
        // The walk turns clockwise.
        poly.reverse();
        clip_to_rect_into(poly, scratch, self.bounds);
        poly.len() >= 3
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

/// Clips a convex polygon in place to `[x_min, y_min, x_max, y_max]` (Sutherland-Hodgman), reusing `scratch`.
fn clip_to_rect_into(poly: &mut Vec<[f64; 2]>, scratch: &mut Vec<[f64; 2]>, [x0, y0, x1, y1]: [f64; 4]) {
    if poly.iter().all(|p| p[0] >= x0 && p[0] <= x1 && p[1] >= y0 && p[1] <= y1) {
        poly.dedup();
        if poly.len() > 1 && poly.first() == poly.last() {
            poly.pop();
        }
        return;
    }
    // Each side as (axis, limit, keep the side above the limit).
    for (axis, limit, above) in [(0, x0, true), (0, x1, false), (1, y0, true), (1, y1, false)] {
        let inside = |p: &[f64; 2]| if above { p[axis] >= limit } else { p[axis] <= limit };
        scratch.clear();
        for k in 0..poly.len() {
            let (a, b) = (poly[k], poly[(k + 1) % poly.len()]);
            if inside(&a) {
                scratch.push(a);
            }
            if inside(&a) != inside(&b) {
                let t = (limit - a[axis]) / (b[axis] - a[axis]);
                let mut p = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
                p[axis] = limit;
                scratch.push(p);
            }
        }
        scratch.dedup();
        if scratch.len() > 1 && scratch.first() == scratch.last() {
            scratch.pop();
        }
        std::mem::swap(poly, scratch);
    }
}
