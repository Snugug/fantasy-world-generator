//! Reshapes the sweep's triangles without moving any edge of the polygon: each inner diagonal is
//! flipped while the far corner of the triangle across it lies inside its triangle's circumcircle,
//! which leaves the constrained Delaunay triangulation, the one whose triangles are as close to
//! equilateral as the rings allow. The sweep's fans make long slivers; these would cross many tiles
//! and each crossing is clipped into more triangles.

use crate::gen::triangulation::{flip, in_circle, next, orient, quad, NONE};

/// The working buffers of [`make_delaunay`], kept between fills.
#[derive(Default)]
pub(super) struct Buffers {
    bucket_end: Vec<u32>,
    leaving: Vec<u32>,
    halfedges: Vec<u32>,
    stack: Vec<u32>,
}

impl Buffers {
    /// Reserves room for `[bucket ends, leaving, halfedges, stack]` entries.
    pub(super) fn reserve(&mut self, [ends, leaving, halfedges, stack]: [usize; 4]) {
        self.bucket_end.reserve_exact(ends);
        self.leaving.reserve_exact(leaving);
        self.halfedges.reserve_exact(halfedges);
        self.stack.reserve_exact(stack);
    }

    /// Sets `halfedges` to the twin of each half-edge of `triangles` (corners among `n` points):
    /// the half-edge running the other way between the same two corners, or [`NONE`] on the
    /// polygon's boundary. Half-edges are bucketed by the corner they leave, so each one finds its
    /// twin among the few leaving its far corner.
    fn twins(&mut self, triangles: &[u32], n: usize) {
        let Buffers { bucket_end, leaving, halfedges, .. } = self;
        bucket_end.clear();
        bucket_end.resize(n + 1, 0);
        for &v in triangles {
            bucket_end[v as usize + 1] += 1;
        }
        for v in 0..n {
            bucket_end[v + 1] += bucket_end[v];
        }
        // Filling bucket `v` advances `bucket_end[v]` from its start to its end.
        leaving.clear();
        leaving.resize(triangles.len(), 0);
        for (e, &v) in triangles.iter().enumerate() {
            leaving[bucket_end[v as usize] as usize] = e as u32;
            bucket_end[v as usize] += 1;
        }
        halfedges.clear();
        halfedges.resize(triangles.len(), NONE);
        for (e, &from) in triangles.iter().enumerate() {
            let to = triangles[next(e)] as usize;
            let bucket = &leaving[if to == 0 { 0 } else { bucket_end[to - 1] as usize }..bucket_end[to] as usize];
            if let Some(&f) = bucket.iter().find(|&&f| triangles[next(f as usize)] == from) {
                if halfedges[e] == NONE && halfedges[f as usize] == NONE {
                    halfedges[e] = f;
                    halfedges[f as usize] = e as u32;
                }
            }
        }
    }
}

/// Flips the inner diagonals of `tris` (counter-clockwise triangles of points `pts`) until the
/// triangulation is Delaunay apart from the edges `is_ring_edge` keeps.
pub(super) fn make_delaunay(pts: &[[f64; 2]], tris: &mut [[u32; 3]], is_ring_edge: impl Fn(u32, u32) -> bool, buf: &mut Buffers) {
    let triangles = tris.as_flattened_mut();
    buf.twins(triangles, pts.len());
    let Buffers { halfedges, stack, .. } = buf;
    stack.clear();
    stack.extend((0..triangles.len() as u32).filter(|&e| halfedges[e as usize] < e));
    // A safety stop for nearly cocircular corners, where rounding in the circumcircle test could
    // otherwise flip an edge back and forth.
    let budget = 16 * triangles.len() + 64;
    let mut flips = 0;
    let pt = |i: u32| pts[i as usize];
    while let Some(a) = stack.pop().map(|a| a as usize) {
        if halfedges[a] == NONE || flips >= budget {
            continue;
        }
        let [p0, pr, pl, p1] = quad(triangles, halfedges, a);
        // The circumcircle test turns most edges away, so it goes first; all four tests are pure.
        if !in_circle(pt(p0), pt(pr), pt(pl), pt(p1))
            || is_ring_edge(pr, pl)
            || orient(pt(p1), pt(pl), pt(p0)) <= 0.0
            || orient(pt(p0), pt(pr), pt(p1)) <= 0.0
        {
            continue;
        }
        let b = halfedges[a] as usize;
        flip(triangles, halfedges, a);
        flips += 1;
        stack.extend([a, next(a), b, next(b)].map(|e| e as u32));
    }
}
