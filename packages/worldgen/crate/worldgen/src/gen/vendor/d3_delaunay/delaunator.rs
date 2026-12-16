//! Delaunay triangulation from the `delaunator` crate, in the shape d3-delaunay expects.

/// A Delaunay triangulation: `triangles` / `halfedges` and `hull`.
#[derive(Clone, Debug, Default)]
pub struct Delaunator {
    pub triangles: Vec<u32>,
    /// Twin half-edge of each half-edge, `-1` on the hull.
    pub halfedges: Vec<i32>,
    pub hull: Vec<u32>,
}

impl Delaunator {
    /// `coords` is `[x0, y0, x1, y1, ...]`.
    pub fn new(coords: &[f64]) -> Delaunator {
        let pts: Vec<delaunator::Point> = coords.chunks_exact(2).map(|c| delaunator::Point { x: c[0], y: c[1] }).collect();
        let t = delaunator::triangulate(&pts);
        Delaunator {
            triangles: t.triangles.iter().map(|&i| i as u32).collect(),
            halfedges: t.halfedges.iter().map(|&h| if h == delaunator::EMPTY { -1 } else { h as i32 }).collect(),
            hull: t.hull.iter().map(|&i| i as u32).collect(),
        }
    }
}
