//! Delaunay triangulation of a point set, used for the world cell mesh, the settlement proximity
//! graph, city field splitting and the terrain render mesh.
//!
//! Sweep-hull construction: points are added in order of distance from a seed triangle's
//! circumcentre, each one joined to the hull edges it can see, then edges are flipped until every
//! triangle's circumcircle is empty. Side-of-line tests are exact; circumcircle tests are plain `f64`.
//!
//! Layout: triangle `t` is `triangles[3t..3t + 3]`, counter-clockwise (y up). Half-edge `e` runs from
//! `triangles[e]` to `triangles[next(e)]`; `halfedges[e]` is its twin in the neighbouring triangle, or
//! [`NONE`] on the hull. `hull` lists the hull points counter-clockwise.

/// No half-edge / no point.
pub const NONE: u32 = u32::MAX;

/// The next half-edge within the same triangle.
#[inline]
pub fn next(e: usize) -> usize {
    if e % 3 == 2 { e - 2 } else { e + 1 }
}

#[derive(Clone, Debug, Default)]
pub struct Triangulation {
    pub triangles: Vec<u32>,
    pub halfedges: Vec<u32>,
    pub hull: Vec<u32>,
}

/// Each point's neighbours in the triangulation, counter-clockwise around it (compressed rows).
#[derive(Clone, Debug, Default)]
pub struct Neighbors {
    pub offsets: Vec<u32>,
    pub list: Vec<u32>,
}

impl Neighbors {
    pub fn of(&self, i: usize) -> &[u32] {
        &self.list[self.offsets[i] as usize..self.offsets[i + 1] as usize]
    }

    /// The point nearest `q`, by walking from `start` to ever-closer neighbours (on a Delaunay graph
    /// a point with no closer neighbour is the nearest point overall).
    pub fn nearest(&self, pts: &[[f64; 2]], q: [f64; 2], start: usize) -> usize {
        let n = pts.len();
        let mut i = (start..n).chain(0..start).find(|&i| !self.of(i).is_empty()).unwrap_or(start);
        let dist = |j: usize| (pts[j][0] - q[0]).powi(2) + (pts[j][1] - q[1]).powi(2);
        let mut d = dist(i);
        loop {
            let best = self.of(i).iter().map(|&j| (dist(j as usize), j as usize)).min_by(|a, b| a.0.total_cmp(&b.0));
            match best {
                Some((dj, j)) if dj < d => (i, d) = (j, dj),
                _ => return i,
            }
        }
    }
}

/// Twice the signed area of `abc`: positive when counter-clockwise. Exact in sign.
pub fn orient(a: [f64; 2], b: [f64; 2], c: [f64; 2]) -> f64 {
    let l = (a[0] - c[0]) * (b[1] - c[1]);
    let r = (a[1] - c[1]) * (b[0] - c[0]);
    let det = l - r;
    // Shewchuk's bound on the rounding error of `det`.
    if det.abs() >= 3.330669073875472e-16 * (l.abs() + r.abs()) {
        return det;
    }
    // det = ax(by - cy) + bx(cy - ay) + cx(ay - by), as six products of the inputs.
    exact_sum_sign([(a[0], b[1]), (-a[0], c[1]), (b[0], c[1]), (-b[0], a[1]), (c[0], a[1]), (-c[0], b[1])])
}

/// The sign (as -1, 0 or 1) of `sum(x * y)` over `products`, computed exactly.
fn exact_sum_sign(products: [(f64, f64); 6]) -> f64 {
    // Each product is exactly `hi + lo`; adding the 12 terms into a non-overlapping expansion keeps
    // the sum exact, and its largest component carries the sign.
    let mut e = [0.0f64; 12];
    let mut len = 0;
    for (x, y) in products {
        let hi = x * y;
        let lo = x.mul_add(y, -hi);
        for t in [lo, hi] {
            let mut q = t;
            let mut out = 0;
            for k in 0..len {
                let s = q + e[k];
                let bv = s - q;
                let err = (q - (s - bv)) + (e[k] - bv);
                if err != 0.0 {
                    e[out] = err;
                    out += 1;
                }
                q = s;
            }
            if q != 0.0 {
                e[out] = q;
                out += 1;
            }
            len = out;
        }
    }
    if len == 0 { 0.0 } else { e[len - 1].signum() }
}

/// Whether `d` lies strictly inside the circumcircle of the counter-clockwise triangle `abc`.
pub(crate) fn in_circle(a: [f64; 2], b: [f64; 2], c: [f64; 2], d: [f64; 2]) -> bool {
    let (ax, ay) = (a[0] - d[0], a[1] - d[1]);
    let (bx, by) = (b[0] - d[0], b[1] - d[1]);
    let (cx, cy) = (c[0] - d[0], c[1] - d[1]);
    let (ad, bd, cd) = (ax * ax + ay * ay, bx * bx + by * by, cx * cx + cy * cy);
    ax * (by * cd - bd * cy) - ay * (bx * cd - bd * cx) + ad * (bx * cy - by * cx) > 0.0
}

/// Sets half-edges `a` and `b` (unless [`NONE`]) as each other's twins.
pub(crate) fn link(halfedges: &mut [u32], a: usize, b: u32) {
    halfedges[a] = b;
    if b != NONE {
        halfedges[b as usize] = a as u32;
    }
}

/// The corners of the two triangles across half-edge `a` (which has a twin): `[p0, pr, pl, p1]`,
/// where `a` runs `pr → pl`, `p0` is the corner of `a`'s triangle opposite it and `p1` the corner of
/// the twin's triangle.
pub(crate) fn quad(triangles: &[u32], halfedges: &[u32], a: usize) -> [u32; 4] {
    let b = halfedges[a] as usize;
    [triangles[next(next(a))], triangles[a], triangles[next(a)], triangles[next(next(b))]]
}

/// Replaces the edge between half-edge `a` and its twin `b` with the other diagonal `p0`–`p1` (see
/// [`quad`]): `a`'s triangle becomes `p1 pl p0` and `b`'s becomes `p0 pr p1`, with half-edge
/// `next(next(a))` and `next(next(b))` the new diagonal's two sides.
pub(crate) fn flip(triangles: &mut [u32], halfedges: &mut [u32], a: usize) {
    let b = halfedges[a] as usize;
    let (ar, bl) = (next(next(a)), next(next(b)));
    let (p0, p1) = (triangles[ar], triangles[bl]);
    triangles[a] = p1;
    triangles[b] = p0;
    let (hbl, har) = (halfedges[bl], halfedges[ar]);
    link(halfedges, a, hbl);
    link(halfedges, b, har);
    link(halfedges, ar, bl as u32);
}

/// Squared circumradius of `abc` (infinite when collinear).
fn circumradius2(a: [f64; 2], b: [f64; 2], c: [f64; 2]) -> f64 {
    let [dx, dy] = circumcenter_offset(a, b, c);
    let r2 = dx * dx + dy * dy;
    if r2.is_finite() { r2 } else { f64::INFINITY }
}

fn circumcenter_offset(a: [f64; 2], b: [f64; 2], c: [f64; 2]) -> [f64; 2] {
    let (bx, by) = (b[0] - a[0], b[1] - a[1]);
    let (cx, cy) = (c[0] - a[0], c[1] - a[1]);
    let (bl, cl) = (bx * bx + by * by, cx * cx + cy * cy);
    let d = 0.5 / (bx * cy - by * cx);
    [(cy * bl - by * cl) * d, (bx * cl - cx * bl) * d]
}

/// Centre of the circle through `a`, `b` and `c`.
pub fn circumcenter(a: [f64; 2], b: [f64; 2], c: [f64; 2]) -> [f64; 2] {
    let [dx, dy] = circumcenter_offset(a, b, c);
    [a[0] + dx, a[1] + dy]
}

/// Monotonic stand-in for the angle of `(dx, dy)`, in `[0, 1)`.
fn pseudo_angle(dx: f64, dy: f64) -> f64 {
    let p = dx / (dx.abs() + dy.abs());
    (if dy > 0.0 { 3.0 - p } else { 1.0 + p }) / 4.0
}

impl Triangulation {
    pub fn new(pts: &[[f64; 2]]) -> Triangulation {
        super::triangulation_build::build(pts)
    }

    /// For each point, a half-edge ending at it; on the hull, the hull edge arriving at it.
    pub fn inedges(&self, n: usize) -> Vec<u32> {
        let mut inedge = vec![NONE; n];
        for e in 0..self.triangles.len() {
            let end = self.triangles[next(e)] as usize;
            if inedge[end] == NONE || self.halfedges[e] == NONE {
                inedge[end] = e as u32;
            }
        }
        inedge
    }

    /// Each of the `n` points' neighbours, counter-clockwise around it. Points left out of the
    /// triangulation (duplicates) have none.
    pub fn neighbors(&self, n: usize) -> Neighbors {
        let inedge = self.inedges(n);
        let mut offsets = Vec::with_capacity(n + 1);
        let mut list = Vec::with_capacity(self.triangles.len());
        for i in 0..n {
            offsets.push(list.len() as u32);
            let start = list.len();
            let e0 = inedge[i];
            let mut e = e0;
            while e != NONE {
                list.push(self.triangles[e as usize]);
                let out = next(e as usize);
                e = self.halfedges[out];
                if e == NONE {
                    list.push(self.triangles[next(out)]);
                } else if e == e0 {
                    break;
                }
            }
            // The walk turns clockwise; report counter-clockwise.
            list[start..].reverse();
        }
        offsets.push(list.len() as u32);
        Neighbors { offsets, list }
    }

    pub(super) fn hash_key(center: [f64; 2], p: [f64; 2], size: usize) -> usize {
        ((pseudo_angle(p[0] - center[0], p[1] - center[1]) * size as f64).floor() as usize) % size
    }
}

/// The seed triangle (counter-clockwise; nearest the middle, its nearest neighbour, and the point
/// making the smallest circumcircle with them) and its circumcentre; `None` when all points are
/// collinear or coincident.
pub(super) fn seed_triangle(pts: &[[f64; 2]]) -> Option<([usize; 3], [f64; 2])> {
    let n = pts.len();
    let (mut min, mut max) = ([f64::INFINITY; 2], [f64::NEG_INFINITY; 2]);
    for p in pts {
        for k in 0..2 {
            min[k] = min[k].min(p[k]);
            max[k] = max[k].max(p[k]);
        }
    }
    let mid = [(min[0] + max[0]) / 2.0, (min[1] + max[1]) / 2.0];
    let d2 = |a: [f64; 2], b: [f64; 2]| (a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2);
    // The point nearest `to`, ignoring points that coincide with it.
    let closest = |to: [f64; 2], exclude_coincident: bool| {
        (0..n)
            .filter(|&i| !exclude_coincident || d2(pts[i], to) > 0.0)
            .min_by(|&a, &b| d2(pts[a], to).total_cmp(&d2(pts[b], to)))
    };
    let i0 = closest(mid, false)?;
    let i1 = closest(pts[i0], true)?;
    let (i2, r2) = (0..n)
        .filter(|&i| orient(pts[i0], pts[i1], pts[i]) != 0.0)
        .map(|i| (i, circumradius2(pts[i0], pts[i1], pts[i])))
        .min_by(|a, b| a.1.total_cmp(&b.1))?;
    if !r2.is_finite() {
        return None;
    }
    let (i1, i2) = if orient(pts[i0], pts[i1], pts[i2]) < 0.0 { (i2, i1) } else { (i1, i2) };
    Some(([i0, i1, i2], circumcenter(pts[i0], pts[i1], pts[i2])))
}
