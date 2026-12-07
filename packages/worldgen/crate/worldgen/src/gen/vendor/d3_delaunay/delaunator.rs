//! Port of Delaunator 5 as bundled in d3-delaunay 6.0.6
//! (node_modules/d3-delaunay/dist/d3-delaunay.mjs, `class Delaunator` and its helpers).

use super::orient2d::orient2d;

const EPSILON: f64 = 2.220446049250313e-16; // Math.pow(2, -52)
const EDGE_STACK_LEN: usize = 512;

pub struct Delaunator {
    pub coords: Vec<f64>,
    pub triangles: Vec<u32>,
    pub halfedges: Vec<i32>,
    pub hull: Vec<u32>,
    triangles_len: usize,
    hash_size: usize,
    hull_prev: Vec<u32>,
    hull_next: Vec<u32>,
    hull_tri: Vec<u32>,
    hull_hash: Vec<i32>,
    ids: Vec<u32>,
    dists: Vec<f64>,
    cx: f64,
    cy: f64,
    hull_start: u32,
    edge_stack: [u32; EDGE_STACK_LEN],
}

impl Delaunator {
    pub fn new(coords: Vec<f64>) -> Self {
        let n = coords.len() >> 1;
        let max_triangles = (2 * n as i64 - 5).max(0) as usize;
        let hash_size = (n as f64).sqrt().ceil() as usize;
        let mut d = Delaunator {
            coords,
            triangles: vec![0; max_triangles * 3],
            halfedges: vec![0; max_triangles * 3],
            hull: Vec::new(),
            triangles_len: 0,
            hash_size,
            hull_prev: vec![0; n],
            hull_next: vec![0; n],
            hull_tri: vec![0; n],
            hull_hash: vec![0; hash_size],
            ids: vec![0; n],
            dists: vec![0.0; n],
            cx: 0.0,
            cy: 0.0,
            hull_start: 0,
            edge_stack: [0; EDGE_STACK_LEN],
        };
        d.update();
        d
    }

    fn update(&mut self) {
        let n = self.coords.len() >> 1;
        let mut min_x = f64::INFINITY;
        let mut min_y = f64::INFINITY;
        let mut max_x = f64::NEG_INFINITY;
        let mut max_y = f64::NEG_INFINITY;
        for i in 0..n {
            let x = self.coords[2 * i];
            let y = self.coords[2 * i + 1];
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
            self.ids[i] = i as u32;
        }
        let cx = (min_x + max_x) / 2.0;
        let cy = (min_y + max_y) / 2.0;

        let (mut i0, mut i1, mut i2) = (0usize, 0usize, 0usize);
        let coords = &self.coords;
        {
            let mut min_dist = f64::INFINITY;
            for i in 0..n {
                let d = dist(cx, cy, coords[2 * i], coords[2 * i + 1]);
                if d < min_dist {
                    i0 = i;
                    min_dist = d;
                }
            }
        }
        let i0x = coords[2 * i0];
        let i0y = coords[2 * i0 + 1];
        {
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
        }
        let mut i1x = coords[2 * i1];
        let mut i1y = coords[2 * i1 + 1];
        let mut min_radius = f64::INFINITY;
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
        let mut i2x = coords[2 * i2];
        let mut i2y = coords[2 * i2 + 1];

        if min_radius == f64::INFINITY {
            for i in 0..n {
                let a = coords[2 * i] - coords[0];
                self.dists[i] = if fmg_js::truthy(a) { a } else { coords[2 * i + 1] - coords[1] };
            }
            if n > 0 {
                quicksort(&mut self.ids, &self.dists, 0, n as i64 - 1);
            }
            let mut hull = Vec::with_capacity(n);
            let mut d0 = f64::NEG_INFINITY;
            for i in 0..n {
                let id = self.ids[i];
                let d = self.dists[id as usize];
                if d > d0 {
                    hull.push(id);
                    d0 = d;
                }
            }
            self.hull = hull;
            self.triangles = Vec::new();
            self.halfedges = Vec::new();
            return;
        }

        if orient2d(i0x, i0y, i1x, i1y, i2x, i2y) < 0.0 {
            std::mem::swap(&mut i1, &mut i2);
            std::mem::swap(&mut i1x, &mut i2x);
            std::mem::swap(&mut i1y, &mut i2y);
        }

        let (ccx, ccy) = circumcenter(i0x, i0y, i1x, i1y, i2x, i2y);
        self.cx = ccx;
        self.cy = ccy;
        for i in 0..n {
            self.dists[i] = dist(self.coords[2 * i], self.coords[2 * i + 1], ccx, ccy);
        }
        quicksort(&mut self.ids, &self.dists, 0, n as i64 - 1);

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
        let k = self.hash_key(i0x, i0y);
        self.hull_hash[k] = i0 as i32;
        let k = self.hash_key(i1x, i1y);
        self.hull_hash[k] = i1 as i32;
        let k = self.hash_key(i2x, i2y);
        self.hull_hash[k] = i2 as i32;

        self.triangles_len = 0;
        self.add_triangle(i0 as u32, i1 as u32, i2 as u32, -1, -1, -1);

        let (mut xp, mut yp) = (0.0f64, 0.0f64);
        for k in 0..self.ids.len() {
            let i = self.ids[k] as usize;
            let x = self.coords[2 * i];
            let y = self.coords[2 * i + 1];

            if k > 0 && (x - xp).abs() <= EPSILON && (y - yp).abs() <= EPSILON {
                continue;
            }
            xp = x;
            yp = y;

            if i == i0 || i == i1 || i == i2 {
                continue;
            }

            let mut start: i64 = 0;
            let key = self.hash_key(x, y);
            for j in 0..self.hash_size {
                start = self.hull_hash[(key + j) % self.hash_size] as i64;
                if start != -1 && start != self.hull_next[start as usize] as i64 {
                    break;
                }
            }

            let start = self.hull_prev[start as usize] as i64;
            let mut e = start;
            loop {
                let q = self.hull_next[e as usize] as usize;
                let eu = e as usize;
                if orient2d(x, y, self.coords[2 * eu], self.coords[2 * eu + 1], self.coords[2 * q], self.coords[2 * q + 1]) >= 0.0 {
                    e = q as i64;
                    if e == start {
                        e = -1;
                        break;
                    }
                } else {
                    break;
                }
            }
            if e == -1 {
                continue;
            }
            let eu = e as usize;

            let mut t = self.add_triangle(eu as u32, i as u32, self.hull_next[eu], -1, -1, self.hull_tri[eu] as i32);
            self.hull_tri[i] = self.legalize(t + 2) as u32;
            self.hull_tri[eu] = t as u32;
            hull_size += 1;

            let mut nn = self.hull_next[eu] as usize;
            loop {
                let q = self.hull_next[nn] as usize;
                if orient2d(x, y, self.coords[2 * nn], self.coords[2 * nn + 1], self.coords[2 * q], self.coords[2 * q + 1]) < 0.0 {
                    t = self.add_triangle(nn as u32, i as u32, q as u32, self.hull_tri[i] as i32, -1, self.hull_tri[nn] as i32);
                    self.hull_tri[i] = self.legalize(t + 2) as u32;
                    self.hull_next[nn] = nn as u32;
                    hull_size -= 1;
                    nn = q;
                } else {
                    break;
                }
            }

            let mut e = eu;
            if e as i64 == start {
                loop {
                    let q = self.hull_prev[e] as usize;
                    if orient2d(x, y, self.coords[2 * q], self.coords[2 * q + 1], self.coords[2 * e], self.coords[2 * e + 1]) < 0.0 {
                        t = self.add_triangle(q as u32, i as u32, e as u32, -1, self.hull_tri[e] as i32, self.hull_tri[q] as i32);
                        self.legalize(t + 2);
                        self.hull_tri[q] = t as u32;
                        self.hull_next[e] = e as u32;
                        hull_size -= 1;
                        e = q;
                    } else {
                        break;
                    }
                }
            }

            self.hull_prev[i] = e as u32;
            self.hull_start = e as u32;
            self.hull_prev[nn] = i as u32;
            self.hull_next[e] = i as u32;
            self.hull_next[i] = nn as u32;

            let k1 = self.hash_key(x, y);
            self.hull_hash[k1] = i as i32;
            let k2 = self.hash_key(self.coords[2 * e], self.coords[2 * e + 1]);
            self.hull_hash[k2] = e as i32;
        }

        let mut hull = Vec::with_capacity(hull_size);
        let mut e = self.hull_start;
        for _ in 0..hull_size {
            hull.push(e);
            e = self.hull_next[e as usize];
        }
        self.hull = hull;
        self.triangles.truncate(self.triangles_len);
        self.halfedges.truncate(self.triangles_len);
    }

    fn hash_key(&self, x: f64, y: f64) -> usize {
        let v = (pseudo_angle(x - self.cx, y - self.cy) * self.hash_size as f64).floor() % self.hash_size as f64;
        v as usize
    }

    fn legalize(&mut self, mut a: usize) -> usize {
        let mut i = 0usize;
        let mut ar;
        loop {
            let b = self.halfedges[a];
            let a0 = a - a % 3;
            ar = a0 + (a + 2) % 3;

            if b == -1 {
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
            let c = &self.coords;
            let illegal = in_circle(c[2 * p0], c[2 * p0 + 1], c[2 * pr], c[2 * pr + 1], c[2 * pl], c[2 * pl + 1], c[2 * p1], c[2 * p1 + 1]);

            if illegal {
                self.triangles[a] = p1 as u32;
                self.triangles[b] = p0 as u32;
                let hbl = self.halfedges[bl];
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
                self.link(a, hbl);
                let har = self.halfedges[ar];
                self.link(b, har);
                self.link(ar, bl as i32);
                let br = b0 + (b + 1) % 3;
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

    fn link(&mut self, a: usize, b: i32) {
        self.halfedges[a] = b;
        if b != -1 {
            self.halfedges[b as usize] = a as i32;
        }
    }

    fn add_triangle(&mut self, i0: u32, i1: u32, i2: u32, a: i32, b: i32, c: i32) -> usize {
        let t = self.triangles_len;
        self.triangles[t] = i0;
        self.triangles[t + 1] = i1;
        self.triangles[t + 2] = i2;
        self.link(t, a);
        self.link(t + 1, b);
        self.link(t + 2, c);
        self.triangles_len += 3;
        t
    }
}

fn pseudo_angle(dx: f64, dy: f64) -> f64 {
    let p = dx / (dx.abs() + dy.abs());
    (if dy > 0.0 { 3.0 - p } else { 1.0 + p }) / 4.0
}

fn dist(ax: f64, ay: f64, bx: f64, by: f64) -> f64 {
    let dx = ax - bx;
    let dy = ay - by;
    dx * dx + dy * dy
}

#[allow(clippy::too_many_arguments)]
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

fn quicksort(ids: &mut [u32], dists: &[f64], left: i64, right: i64) {
    let d = |ids: &[u32], k: i64| dists[ids[k as usize] as usize];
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
