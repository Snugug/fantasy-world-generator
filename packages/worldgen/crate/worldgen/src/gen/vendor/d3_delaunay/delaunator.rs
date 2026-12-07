//! Port of delaunator@5.1.0 (index.js), as bundled in
//! node_modules/d3-delaunay@6.0.6/dist/d3-delaunay.mjs (lines 374-977).
//!
//! The triangulation does not keep its coordinates (`Delaunay` owns them); `EDGE_STACK` is a
//! per-call array (the JS only reads entries it wrote in the same `_legalize` call).

use super::robust_predicates::orient2d;

const EPSILON: f64 = 2.220446049250313e-16; // Math.pow(2, -52)
const EDGE_STACK_LEN: usize = 512;

/// A Delaunay triangulation: `triangles` / `halfedges` (`trianglesLen` long) and `hull`.
#[derive(Clone, Debug, Default)]
pub struct Delaunator {
    /// Triangle vertex indices (each three form a counter-clockwise triangle).
    pub triangles: Vec<u32>,
    /// Twin half-edge of each half-edge, `-1` on the hull.
    pub halfedges: Vec<i32>,
    /// Convex hull point indices, counter-clockwise.
    pub hull: Vec<u32>,
}

struct Work<'a> {
    coords: &'a [f64],
    triangles: Vec<u32>,
    halfedges: Vec<i32>,
    hull_prev: Vec<u32>,
    hull_next: Vec<u32>,
    hull_tri: Vec<u32>,
    hull_hash: Vec<i32>,
    hash_size: usize,
    triangles_len: usize,
    cx: f64,
    cy: f64,
    hull_start: u32,
    edge_stack: [u32; EDGE_STACK_LEN],
}

impl Delaunator {
    /// `new Delaunator(coords)`: `coords` is `[x0, y0, x1, y1, ...]`.
    pub fn new(coords: &[f64]) -> Delaunator {
        let n = coords.len() >> 1;
        let max_triangles = if 2 * n >= 5 { 2 * n - 5 } else { 0 };
        let hash_size = (n as f64).sqrt().ceil() as usize;
        let w = Work {
            coords,
            triangles: vec![0; max_triangles * 3],
            halfedges: vec![0; max_triangles * 3],
            hull_prev: vec![0; n],
            hull_next: vec![0; n],
            hull_tri: vec![0; n],
            hull_hash: vec![0; hash_size],
            hash_size,
            triangles_len: 0,
            cx: 0.0,
            cy: 0.0,
            hull_start: 0,
            edge_stack: [0; EDGE_STACK_LEN],
        };
        w.update()
    }
}

impl Work<'_> {
    fn update(mut self) -> Delaunator {
        let coords = self.coords;
        let n = coords.len() >> 1;
        let mut ids: Vec<u32> = vec![0; n];
        let mut dists: Vec<f64> = vec![0.0; n];

        let mut min_x = f64::INFINITY;
        let mut min_y = f64::INFINITY;
        let mut max_x = f64::NEG_INFINITY;
        let mut max_y = f64::NEG_INFINITY;

        for i in 0..n {
            let x = coords[2 * i];
            let y = coords[2 * i + 1];
            if x < min_x {
                min_x = x;
            }
            if y < min_y {
                min_y = y;
            }
            if x > max_x {
                max_x = x;
            }
            if y > max_y {
                max_y = y;
            }
            ids[i] = i as u32;
        }
        let cx = (min_x + max_x) / 2.0;
        let cy = (min_y + max_y) / 2.0;

        let mut i0 = 0usize;
        let mut i1 = 0usize;
        let mut i2 = 0usize;

        // pick a seed point close to the center
        let mut min_dist = f64::INFINITY;
        for i in 0..n {
            let d = dist(cx, cy, coords[2 * i], coords[2 * i + 1]);
            if d < min_dist {
                i0 = i;
                min_dist = d;
            }
        }
        let i0x = at(coords, 2 * i0);
        let i0y = at(coords, 2 * i0 + 1);

        // find the point closest to the seed
        let mut min_dist = f64::INFINITY;
        for i in 0..n {
            if i == i0 {
                continue;
            }
            let d = dist(i0x, i0y, coords[2 * i], coords[2 * i + 1]);
            if d < min_dist && d > 0.0 {
                i1 = i;
                min_dist = d;
            }
        }
        let mut i1x = at(coords, 2 * i1);
        let mut i1y = at(coords, 2 * i1 + 1);

        let mut min_radius = f64::INFINITY;

        // find the third point which forms the smallest circumcircle with the first two
        for i in 0..n {
            if i == i0 || i == i1 {
                continue;
            }
            let r = circumradius(i0x, i0y, i1x, i1y, coords[2 * i], coords[2 * i + 1]);
            if r < min_radius {
                i2 = i;
                min_radius = r;
            }
        }
        let mut i2x = at(coords, 2 * i2);
        let mut i2y = at(coords, 2 * i2 + 1);

        if min_radius == f64::INFINITY {
            // order collinear points by dx (or dy if all x are identical) and return the list as a hull
            for i in 0..n {
                let dx = coords[2 * i] - coords[0];
                dists[i] = if fmg_js::truthy(dx) { dx } else { coords[2 * i + 1] - coords[1] };
            }
            if n > 0 {
                quicksort(&mut ids, &dists, 0, n as isize - 1);
            }
            let mut hull: Vec<u32> = Vec::with_capacity(n);
            let mut d0 = f64::NEG_INFINITY;
            for i in 0..n {
                let id = ids[i];
                let d = dists[id as usize];
                if d > d0 {
                    hull.push(id);
                    d0 = d;
                }
            }
            return Delaunator { triangles: Vec::new(), halfedges: Vec::new(), hull };
        }

        // swap the order of the seed points for counter-clockwise orientation
        if orient2d(i0x, i0y, i1x, i1y, i2x, i2y) < 0.0 {
            let i = i1;
            let x = i1x;
            let y = i1y;
            i1 = i2;
            i1x = i2x;
            i1y = i2y;
            i2 = i;
            i2x = x;
            i2y = y;
        }

        let (ccx, ccy) = circumcenter(i0x, i0y, i1x, i1y, i2x, i2y);
        self.cx = ccx;
        self.cy = ccy;

        for i in 0..n {
            dists[i] = dist(coords[2 * i], coords[2 * i + 1], ccx, ccy);
        }

        // sort the points by distance from the seed triangle circumcenter
        quicksort(&mut ids, &dists, 0, n as isize - 1);

        // set up the seed triangle as the starting hull
        self.hull_start = i0 as u32;
        let mut hull_size = 3usize;

        self.hull_next[i0] = i1 as u32;
        self.hull_prev[i2] = i1 as u32;
        self.hull_next[i1] = i2 as u32;
        self.hull_prev[i0] = i2 as u32;
        self.hull_next[i2] = i0 as u32;
        self.hull_prev[i1] = i0 as u32;

        self.hull_tri[i0] = 0;
        self.hull_tri[i1] = 1;
        self.hull_tri[i2] = 2;

        self.hull_hash.fill(-1);
        let k0 = self.hash_key(i0x, i0y);
        self.set_hash(k0, i0 as i32);
        let k1 = self.hash_key(i1x, i1y);
        self.set_hash(k1, i1 as i32);
        let k2 = self.hash_key(i2x, i2y);
        self.set_hash(k2, i2 as i32);

        self.triangles_len = 0;
        self.add_triangle(i0 as u32, i1 as u32, i2 as u32, -1, -1, -1);

        let mut xp = 0.0f64;
        let mut yp = 0.0f64;
        for k in 0..ids.len() {
            let i = ids[k] as usize;
            let x = coords[2 * i];
            let y = coords[2 * i + 1];

            // skip near-duplicate points
            if k > 0 && (x - xp).abs() <= EPSILON && (y - yp).abs() <= EPSILON {
                continue;
            }
            xp = x;
            yp = y;

            // skip seed triangle points
            if i == i0 || i == i1 || i == i2 {
                continue;
            }

            // find a visible edge on the convex hull using edge hash
            let mut start: u32 = 0;
            let key = self.hash_key(x, y);
            for j in 0..self.hash_size {
                let s = self.get_hash_mod(key, j);
                start = s as u32;
                if s != -1 && start != self.hull_next[start as usize] {
                    break;
                }
            }

            start = self.hull_prev[start as usize];
            let mut e: i64 = start as i64;
            loop {
                let q = self.hull_next[e as usize] as usize;
                let eu = e as usize;
                if !(orient2d(x, y, coords[2 * eu], coords[2 * eu + 1], coords[2 * q], coords[2 * q + 1]) >= 0.0) {
                    break;
                }
                e = q as i64;
                if e == start as i64 {
                    e = -1;
                    break;
                }
            }
            if e == -1 {
                continue; // likely a near-duplicate point; skip it
            }
            let mut e = e as u32;

            // add the first triangle from the point
            let mut t = self.add_triangle(e, i as u32, self.hull_next[e as usize], -1, -1, self.hull_tri[e as usize] as i32);

            // recursively flip triangles from the point until they satisfy the Delaunay condition
            self.hull_tri[i] = self.legalize(t + 2) as u32;
            self.hull_tri[e as usize] = t as u32; // keep track of boundary triangles on the hull
            hull_size += 1;

            // walk forward through the hull, adding more triangles and flipping recursively
            let mut nn = self.hull_next[e as usize];
            loop {
                let q = self.hull_next[nn as usize];
                let (nu, qu) = (nn as usize, q as usize);
                if !(orient2d(x, y, coords[2 * nu], coords[2 * nu + 1], coords[2 * qu], coords[2 * qu + 1]) < 0.0) {
                    break;
                }
                t = self.add_triangle(nn, i as u32, q, self.hull_tri[i] as i32, -1, self.hull_tri[nu] as i32);
                self.hull_tri[i] = self.legalize(t + 2) as u32;
                self.hull_next[nu] = nn; // mark as removed
                hull_size -= 1;
                nn = q;
            }

            // walk backward from the other side, adding more triangles and flipping
            if e == start {
                loop {
                    let q = self.hull_prev[e as usize];
                    let (qu, eu) = (q as usize, e as usize);
                    if !(orient2d(x, y, coords[2 * qu], coords[2 * qu + 1], coords[2 * eu], coords[2 * eu + 1]) < 0.0) {
                        break;
                    }
                    t = self.add_triangle(q, i as u32, e, -1, self.hull_tri[eu] as i32, self.hull_tri[qu] as i32);
                    self.legalize(t + 2);
                    self.hull_tri[qu] = t as u32;
                    self.hull_next[eu] = e; // mark as removed
                    hull_size -= 1;
                    e = q;
                }
            }

            // update the hull indices
            self.hull_start = e;
            self.hull_prev[i] = e;
            self.hull_next[e as usize] = i as u32;
            self.hull_prev[nn as usize] = i as u32;
            self.hull_next[i] = nn;

            // save the two new edges in the hash table
            let kx = self.hash_key(x, y);
            self.set_hash(kx, i as i32);
            let ke = self.hash_key(coords[2 * e as usize], coords[2 * e as usize + 1]);
            self.set_hash(ke, e as i32);
        }

        let mut hull = vec![0u32; hull_size];
        let mut e = self.hull_start;
        for h in hull.iter_mut() {
            *h = e;
            e = self.hull_next[e as usize];
        }

        // trim typed triangle mesh arrays
        self.triangles.truncate(self.triangles_len);
        self.halfedges.truncate(self.triangles_len);
        Delaunator { triangles: self.triangles, halfedges: self.halfedges, hull }
    }

    /// `_hashKey(x, y)`: `Math.floor(pseudoAngle(...) * hashSize) % hashSize`, as an f64 (it is NaN
    /// when the point is the circumcenter itself).
    #[inline]
    fn hash_key(&self, x: f64, y: f64) -> f64 {
        (pseudo_angle(x - self.cx, y - self.cy) * self.hash_size as f64).floor() % self.hash_size as f64
    }

    /// `hullHash[key] = v` (a NaN key sets nothing, as on a typed array).
    #[inline]
    fn set_hash(&mut self, key: f64, v: i32) {
        if key.is_finite() && key >= 0.0 {
            self.hull_hash[key as usize] = v;
        }
    }

    /// `hullHash[(key + j) % hashSize]`.
    #[inline]
    fn get_hash_mod(&self, key: f64, j: usize) -> i32 {
        let idx = (key + j as f64) % self.hash_size as f64;
        // A NaN key reads `undefined`; the TS then walks garbage. Never happens on real meshes.
        self.hull_hash[idx as usize]
    }

    fn legalize(&mut self, mut a: usize) -> usize {
        let mut i = 0usize;
        let mut ar;

        // recursion eliminated with a fixed-size stack
        loop {
            let b = self.halfedges[a];
            let a0 = a - a % 3;
            ar = a0 + (a + 2) % 3;

            if b == -1 {
                // convex hull edge
                if i == 0 {
                    break;
                }
                i -= 1;
                a = self.edge_stack[i] as usize;
                continue;
            }
            let b = b as usize;

            let b0 = b - b % 3;
            let al = a0 + (a + 1) % 3;
            let bl = b0 + (b + 2) % 3;

            let p0 = self.triangles[ar] as usize;
            let pr = self.triangles[a] as usize;
            let pl = self.triangles[al] as usize;
            let p1 = self.triangles[bl] as usize;

            let c = self.coords;
            let illegal = in_circle(
                c[2 * p0],
                c[2 * p0 + 1],
                c[2 * pr],
                c[2 * pr + 1],
                c[2 * pl],
                c[2 * pl + 1],
                c[2 * p1],
                c[2 * p1 + 1],
            );

            if illegal {
                self.triangles[a] = p1 as u32;
                self.triangles[b] = p0 as u32;

                let hbl = self.halfedges[bl];

                // edge swapped on the other side of the hull (rare); fix the half-edge reference
                if hbl == -1 {
                    let mut e = self.hull_start;
                    loop {
                        if self.hull_tri[e as usize] == bl as u32 {
                            self.hull_tri[e as usize] = a as u32;
                            break;
                        }
                        e = self.hull_prev[e as usize];
                        if e == self.hull_start {
                            break;
                        }
                    }
                }
                self.link(a as i32, hbl);
                let har = self.halfedges[ar];
                self.link(b as i32, har);
                self.link(ar as i32, bl as i32);

                let br = b0 + (b + 1) % 3;

                // don't worry about hitting the cap: it can only happen on extremely degenerate input
                if i < EDGE_STACK_LEN {
                    self.edge_stack[i] = br as u32;
                    i += 1;
                }
            } else {
                if i == 0 {
                    break;
                }
                i -= 1;
                a = self.edge_stack[i] as usize;
            }
        }

        ar
    }

    #[inline]
    fn link(&mut self, a: i32, b: i32) {
        self.halfedges[a as usize] = b;
        if b != -1 {
            self.halfedges[b as usize] = a;
        }
    }

    fn add_triangle(&mut self, i0: u32, i1: u32, i2: u32, a: i32, b: i32, c: i32) -> usize {
        let t = self.triangles_len;

        self.triangles[t] = i0;
        self.triangles[t + 1] = i1;
        self.triangles[t + 2] = i2;

        self.link(t as i32, a);
        self.link(t as i32 + 1, b);
        self.link(t as i32 + 2, c);

        self.triangles_len += 3;

        t
    }
}

#[inline]
fn at(coords: &[f64], i: usize) -> f64 {
    match coords.get(i) {
        Some(&v) => v,
        None => f64::NAN,
    }
}

/// Monotonically increases with real angle, but doesn't need expensive trigonometry.
#[inline]
fn pseudo_angle(dx: f64, dy: f64) -> f64 {
    let p = dx / (dx.abs() + dy.abs());
    (if dy > 0.0 { 3.0 - p } else { 1.0 + p }) / 4.0 // [0..1]
}

/// Squared distance between two points.
#[inline]
fn dist(ax: f64, ay: f64, bx: f64, by: f64) -> f64 {
    let dx = ax - bx;
    let dy = ay - by;
    dx * dx + dy * dy
}

/// Whether point P is inside the circle formed by points A, B, C.
#[allow(clippy::too_many_arguments)]
#[inline]
fn in_circle(ax: f64, ay: f64, bx: f64, by: f64, cx: f64, cy: f64, px: f64, py: f64) -> bool {
    let dx = ax - px;
    let dy = ay - py;
    let ex = bx - px;
    let ey = by - py;
    let fx = cx - px;
    let fy = cy - py;

    let ap = dx * dx + dy * dy;
    let bp = ex * ex + ey * ey;
    let cp = fx * fx + fy * fy;

    dx * (ey * cp - bp * fy) - dy * (ex * cp - bp * fx) + ap * (ex * fy - ey * fx) < 0.0
}

/// Squared radius of the circle formed by points A, B, C.
#[inline]
fn circumradius(ax: f64, ay: f64, bx: f64, by: f64, cx: f64, cy: f64) -> f64 {
    let dx = bx - ax;
    let dy = by - ay;
    let ex = cx - ax;
    let ey = cy - ay;

    let bl = dx * dx + dy * dy;
    let cl = ex * ex + ey * ey;
    let d = 0.5 / (dx * ey - dy * ex);

    let x = (ey * bl - dy * cl) * d;
    let y = (dx * cl - ex * bl) * d;

    x * x + y * y
}

/// Circumcenter of points A, B, C.
#[inline]
fn circumcenter(ax: f64, ay: f64, bx: f64, by: f64, cx: f64, cy: f64) -> (f64, f64) {
    let dx = bx - ax;
    let dy = by - ay;
    let ex = cx - ax;
    let ey = cy - ay;

    let bl = dx * dx + dy * dy;
    let cl = ex * ex + ey * ey;
    let d = 0.5 / (dx * ey - dy * ex);

    let x = ax + (ey * bl - dy * cl) * d;
    let y = ay + (dx * cl - ex * bl) * d;

    (x, y)
}

/// Sort point ids by distance (`dists[id]`), exactly as delaunator's quicksort.
fn quicksort(ids: &mut [u32], dists: &[f64], left: isize, right: isize) {
    let d = |ids: &[u32], k: isize| dists[ids[k as usize] as usize];
    if right - left <= 20 {
        let mut i = left + 1;
        while i <= right {
            let temp = ids[i as usize];
            let temp_dist = dists[temp as usize];
            let mut j = i - 1;
            while j >= left && d(ids, j) > temp_dist {
                ids[(j + 1) as usize] = ids[j as usize];
                j -= 1;
            }
            ids[(j + 1) as usize] = temp;
            i += 1;
        }
    } else {
        let median = (left + right) >> 1;
        let mut i = left + 1;
        let mut j = right;
        ids.swap(median as usize, i as usize);
        if d(ids, left) > d(ids, right) {
            ids.swap(left as usize, right as usize);
        }
        if d(ids, i) > d(ids, right) {
            ids.swap(i as usize, right as usize);
        }
        if d(ids, left) > d(ids, i) {
            ids.swap(left as usize, i as usize);
        }

        let temp = ids[i as usize];
        let temp_dist = dists[temp as usize];
        loop {
            loop {
                i += 1;
                if !(d(ids, i) < temp_dist) {
                    break;
                }
            }
            loop {
                j -= 1;
                if !(d(ids, j) > temp_dist) {
                    break;
                }
            }
            if j < i {
                break;
            }
            ids.swap(i as usize, j as usize);
        }
        ids[(left + 1) as usize] = ids[j as usize];
        ids[j as usize] = temp;

        if right - i + 1 >= j - left {
            quicksort(ids, dists, i, right);
            quicksort(ids, dists, left, j - 1);
        } else {
            quicksort(ids, dists, left, j - 1);
            quicksort(ids, dists, i, right);
        }
    }
}
