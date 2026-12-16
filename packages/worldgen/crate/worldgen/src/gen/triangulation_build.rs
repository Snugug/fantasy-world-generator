//! Sweep-hull construction of a [`Triangulation`].

use super::triangulation::{in_circle, orient, seed_triangle, Triangulation, NONE};

/// Flips allowed per legalisation; a safety stop for cocircular input, where rounding in the
/// circumcircle test could otherwise flip an edge back and forth.
const FLIP_BUDGET: usize = 100_000;

struct Builder<'a> {
    pts: &'a [[f64; 2]],
    triangles: Vec<u32>,
    halfedges: Vec<u32>,
    hull_next: Vec<u32>,
    hull_prev: Vec<u32>,
    /// For each hull point, the half-edge of the hull edge leaving it.
    hull_tri: Vec<u32>,
    stack: Vec<usize>,
}

pub(super) fn build(pts: &[[f64; 2]]) -> Triangulation {
    let n = pts.len();
    let Some(([i0, i1, i2], center)) = seed_triangle(pts) else {
        return collinear(pts);
    };
    let d2 = |i: u32| (pts[i as usize][0] - center[0]).powi(2) + (pts[i as usize][1] - center[1]).powi(2);
    let mut order: Vec<u32> = (0..n as u32).filter(|&i| i != i0 as u32 && i != i1 as u32 && i != i2 as u32).collect();
    order.sort_by(|&a, &b| d2(a).total_cmp(&d2(b)));

    let max_tris = 2 * n.max(3) - 5;
    let mut b = Builder {
        pts,
        triangles: Vec::with_capacity(max_tris * 3),
        halfedges: Vec::with_capacity(max_tris * 3),
        hull_next: vec![NONE; n],
        hull_prev: vec![NONE; n],
        hull_tri: vec![NONE; n],
        stack: Vec::new(),
    };
    let hash_size = ((n as f64).sqrt().ceil() as usize).max(1);
    let mut hash = vec![NONE; hash_size];
    let key = |p: [f64; 2]| Triangulation::hash_key(center, p, hash_size);

    // The seed triangle is the first hull, counter-clockwise i0 -> i1 -> i2.
    for (a, c) in [(i0, i1), (i1, i2), (i2, i0)] {
        b.hull_next[a] = c as u32;
        b.hull_prev[c] = a as u32;
    }
    b.add_triangle(i0, i1, i2, NONE, NONE, NONE);
    for (k, &i) in [i0, i1, i2].iter().enumerate() {
        b.hull_tri[i] = k as u32;
        hash[key(pts[i])] = i as u32;
    }
    let mut hull_start = i0;

    for &i in &order {
        let i = i as usize;
        let p = pts[i];
        let k = key(p);
        let mut start = NONE;
        for j in 0..hash_size {
            start = hash[(k + j) % hash_size];
            if start != NONE && b.hull_next[start as usize] != NONE {
                break;
            }
        }
        // The first hull edge `e -> next` that `p` sees (lies to the right of).
        let start = b.hull_prev[start as usize] as usize;
        let mut e = start;
        loop {
            let q = b.hull_next[e] as usize;
            if orient(pts[e], pts[q], p) < 0.0 {
                break;
            }
            e = q;
            if e == start {
                e = usize::MAX;
                break;
            }
        }
        if e == usize::MAX {
            continue; // on the hull or inside it: a duplicate point
        }

        let q = b.hull_next[e] as usize;
        let t = b.add_triangle(e, i, q, NONE, NONE, b.hull_tri[e]);
        b.hull_tri[e] = t as u32;
        b.hull_tri[i] = t as u32 + 1;
        b.legalize(t + 2);

        // Fan forward over the other visible edges.
        let mut fwd = q;
        loop {
            let q = b.hull_next[fwd] as usize;
            if orient(pts[fwd], pts[q], p) >= 0.0 {
                break;
            }
            let t = b.add_triangle(i, q, fwd, NONE, b.hull_tri[fwd], b.hull_tri[i]);
            b.hull_tri[i] = t as u32;
            b.legalize(t + 1);
            b.hull_next[fwd] = NONE;
            fwd = q;
        }
        // And backward, when the first visible edge was where the search started.
        if e == start {
            loop {
                let q = b.hull_prev[e] as usize;
                if orient(pts[q], pts[e], p) >= 0.0 {
                    break;
                }
                let t = b.add_triangle(q, i, e, NONE, b.hull_tri[e], b.hull_tri[q]);
                b.hull_tri[q] = t as u32;
                b.legalize(t + 2);
                b.hull_next[e] = NONE;
                e = q;
            }
        }

        b.hull_prev[i] = e as u32;
        b.hull_next[e] = i as u32;
        b.hull_next[i] = fwd as u32;
        b.hull_prev[fwd] = i as u32;
        hull_start = e;
        hash[k] = i as u32;
        hash[key(pts[e])] = e as u32;
    }

    let mut hull = Vec::new();
    let mut h = hull_start;
    loop {
        hull.push(h as u32);
        h = b.hull_next[h] as usize;
        if h == hull_start {
            break;
        }
    }
    Triangulation { triangles: b.triangles, halfedges: b.halfedges, hull }
}

/// No triangles: the hull is the distinct points in order along their line.
fn collinear(pts: &[[f64; 2]]) -> Triangulation {
    let mut hull: Vec<u32> = (0..pts.len() as u32).collect();
    let at = |i: &u32| pts[*i as usize];
    hull.sort_by(|a, b| at(a)[0].total_cmp(&at(b)[0]).then(at(a)[1].total_cmp(&at(b)[1])));
    hull.dedup_by(|a, b| at(a) == at(b));
    Triangulation { triangles: Vec::new(), halfedges: Vec::new(), hull }
}

impl Builder<'_> {
    fn link(&mut self, a: usize, b: u32) {
        self.halfedges[a] = b;
        if b != NONE {
            self.halfedges[b as usize] = a as u32;
        }
    }

    /// Adds triangle `i0 i1 i2` whose half-edges' twins are `a`, `b`, `c`; returns its first half-edge.
    fn add_triangle(&mut self, i0: usize, i1: usize, i2: usize, a: u32, b: u32, c: u32) -> usize {
        let t = self.triangles.len();
        self.triangles.extend([i0 as u32, i1 as u32, i2 as u32]);
        self.halfedges.extend([NONE; 3]);
        self.link(t, a);
        self.link(t + 1, b);
        self.link(t + 2, c);
        t
    }

    /// Flips edges, starting from `a`, until the triangles around them are Delaunay.
    fn legalize(&mut self, a: usize) {
        self.stack.push(a);
        let mut flips = 0;
        while let Some(a) = self.stack.pop() {
            let b = self.halfedges[a];
            if b == NONE {
                continue;
            }
            let b = b as usize;
            let (a0, b0) = (a - a % 3, b - b % 3);
            let (al, ar) = (a0 + (a + 1) % 3, a0 + (a + 2) % 3);
            let (br, bl) = (b0 + (b + 1) % 3, b0 + (b + 2) % 3);
            let t = &self.triangles;
            let (p0, pr, pl, p1) = (t[ar], t[a], t[al], t[bl]);
            let pt = |i: u32| self.pts[i as usize];
            if flips >= FLIP_BUDGET || !in_circle(pt(p0), pt(pr), pt(pl), pt(p1)) {
                continue;
            }
            flips += 1;
            // Replace edge pr-pl with p0-p1: triangle a becomes p1 pl p0, triangle b becomes p0 pr p1.
            self.triangles[a] = p1;
            self.triangles[b] = p0;
            let (hbl, har) = (self.halfedges[bl], self.halfedges[ar]);
            if hbl == NONE && self.hull_tri[p1 as usize] == bl as u32 {
                self.hull_tri[p1 as usize] = a as u32;
            }
            if har == NONE && self.hull_tri[p0 as usize] == ar as u32 {
                self.hull_tri[p0 as usize] = b as u32;
            }
            self.link(a, hbl);
            self.link(b, har);
            self.link(ar, bl as u32);
            self.stack.push(br);
            self.stack.push(a);
        }
    }
}
