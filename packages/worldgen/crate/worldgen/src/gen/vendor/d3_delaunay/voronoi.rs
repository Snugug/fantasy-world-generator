//! Port of d3-delaunay@6.0.6 `Voronoi` (src/voronoi.js), as bundled in
//! node_modules/d3-delaunay@6.0.6/dist/d3-delaunay.mjs (lines 979-1363). The SVG `render*`
//! methods are not ported; `cellPolygon` (the generator's use) renders into a `Polygon`.

use super::delaunay::Delaunay;

/// `delaunay.voronoi(bounds)`.
#[derive(Clone, Debug)]
pub struct Voronoi<'a> {
    pub delaunay: &'a Delaunay,
    pub circumcenters: Vec<f64>,
    pub vectors: Vec<f64>,
    pub xmin: f64,
    pub ymin: f64,
    pub xmax: f64,
    pub ymax: f64,
}

/// `undefined` where the JS reads past the end of an array (it compares unequal to anything).
#[inline]
fn at(p: &[f64], i: isize) -> Option<f64> {
    if i < 0 {
        None
    } else {
        p.get(i as usize).copied()
    }
}

impl<'a> Voronoi<'a> {
    pub fn new(delaunay: &'a Delaunay, [xmin, ymin, xmax, ymax]: [f64; 4]) -> Voronoi<'a> {
        if !(xmax >= xmin) || !(ymax >= ymin) {
            panic!("invalid bounds");
        }
        let mut v = Voronoi {
            delaunay,
            circumcenters: Vec::new(),
            vectors: vec![0.0; delaunay.points.len() * 2],
            xmin,
            ymin,
            xmax,
            ymax,
        };
        v.init();
        v
    }

    fn init(&mut self) {
        let Delaunay { points, hull, triangles, .. } = self.delaunay;
        let mut bxy: Option<(f64, f64)> = None; // lazily computed barycenter of the hull

        // Compute circumcenters.
        let n = triangles.len();
        let mut circumcenters = vec![0.0f64; n / 3 * 2];
        let mut i = 0;
        let mut j = 0;
        while i < n {
            // A `-1` vertex (the degenerate one/two-point case) reads `undefined`: NaN.
            let pt = |t: i32, k: usize| if t < 0 { f64::NAN } else { points[t as usize * 2 + k] };
            let x1 = pt(triangles[i], 0);
            let y1 = pt(triangles[i], 1);
            let x2 = pt(triangles[i + 1], 0);
            let y2 = pt(triangles[i + 1], 1);
            let x3 = pt(triangles[i + 2], 0);
            let y3 = pt(triangles[i + 2], 1);

            let dx = x2 - x1;
            let dy = y2 - y1;
            let ex = x3 - x1;
            let ey = y3 - y1;
            let ab = (dx * ey - dy * ex) * 2.0;

            let (x, y);
            if ab.abs() < 1e-9 {
                // For a degenerate triangle, the circumcenter is at the infinity, in a direction
                // orthogonal to the halfedge and away from the “center” of the diagram <bx, by>,
                // defined as the hull’s barycenter.
                let (bx, by) = *bxy.get_or_insert_with(|| {
                    let mut bx = 0.0;
                    let mut by = 0.0;
                    for &h in hull.iter() {
                        bx += points[h as usize * 2];
                        by += points[h as usize * 2 + 1];
                    }
                    (bx / hull.len() as f64, by / hull.len() as f64)
                });
                let a = 1e9 * fmg_js::sign((bx - x1) * ey - (by - y1) * ex);
                x = (x1 + x3) / 2.0 - a * ey;
                y = (y1 + y3) / 2.0 + a * ex;
            } else {
                let d = 1.0 / ab;
                let bl = dx * dx + dy * dy;
                let cl = ex * ex + ey * ey;
                x = x1 + (ey * bl - dy * cl) * d;
                y = y1 + (dx * cl - ex * bl) * d;
            }
            circumcenters[j] = x;
            circumcenters[j + 1] = y;
            i += 3;
            j += 2;
        }
        self.circumcenters = circumcenters;

        // Compute exterior cell rays.
        let vectors = &mut self.vectors;
        vectors.fill(0.0);
        if hull.is_empty() {
            return;
        }
        let mut h = hull[hull.len() - 1] as usize;
        let mut p0;
        let mut p1 = h * 4;
        let mut x0;
        let mut x1 = points[2 * h];
        let mut y0;
        let mut y1 = points[2 * h + 1];
        for &hh in hull.iter() {
            h = hh as usize;
            p0 = p1;
            x0 = x1;
            y0 = y1;
            p1 = h * 4;
            x1 = points[2 * h];
            y1 = points[2 * h + 1];
            vectors[p0 + 2] = y0 - y1;
            vectors[p1] = y0 - y1;
            vectors[p0 + 3] = x1 - x0;
            vectors[p1 + 1] = x1 - x0;
        }
    }

    /// `voronoi.cellPolygon(i)`: the clipped cell as a closed ring (last point = first), or `None`.
    pub fn cell_polygon(&self, i: usize) -> Option<Vec<[f64; 2]>> {
        let mut out: Vec<[f64; 2]> = Vec::new();
        self.render_cell(i, &mut out);
        if out.is_empty() {
            None
        } else {
            Some(out)
        }
    }

    /// `renderCell(i, polygon)`.
    fn render_cell(&self, i: usize, out: &mut Vec<[f64; 2]>) {
        let points = match self.clip(i) {
            Some(p) if !p.is_empty() => p,
            _ => return,
        };
        out.push([points[0], points[1]]);
        let mut n = points.len();
        while n > 1 && points[0] == points[n - 2] && points[1] == points[n - 1] {
            n -= 2;
        }
        let mut k = 2;
        while k < n {
            if points[k] != points[k - 2] || points[k + 1] != points[k - 1] {
                out.push([points[k], points[k + 1]]);
            }
            k += 2;
        }
        // closePath
        let first = out[0];
        out.push(first);
    }

    /// `voronoi.contains(i, x, y)`.
    pub fn contains(&self, i: usize, x: f64, y: f64) -> bool {
        if x.is_nan() || y.is_nan() {
            return false;
        }
        self.delaunay.step(i as i32, x, y) == i as i32
    }

    /// `voronoi.neighbors(i)`: the Delaunay neighbors whose clipped cells share an edge with `i`.
    pub fn neighbors(&self, i: usize) -> Vec<i32> {
        let mut out = Vec::new();
        let Some(ci) = self.clip(i) else { return out };
        for j in self.delaunay.neighbors(i) {
            let Some(cj) = self.clip(j as usize) else { continue };
            // find the common edge
            let li = ci.len();
            let lj = cj.len();
            'outer: for ai in (0..li).step_by(2) {
                for aj in (0..lj).step_by(2) {
                    if ci[ai] == cj[aj]
                        && ci[ai + 1] == cj[aj + 1]
                        && ci[(ai + 2) % li] == cj[(aj + lj - 2) % lj]
                        && ci[(ai + 3) % li] == cj[(aj + lj - 1) % lj]
                    {
                        out.push(j);
                        break 'outer;
                    }
                }
            }
        }
        out
    }

    fn cell(&self, i: usize) -> Option<Vec<f64>> {
        let Delaunay { inedges, halfedges, triangles, .. } = self.delaunay;
        let circumcenters = &self.circumcenters;
        let e0 = inedges[i];
        if e0 == -1 {
            return None; // coincident point
        }
        let mut points = Vec::new();
        let mut e = e0;
        loop {
            let t = (e / 3) as usize;
            points.push(circumcenters[t * 2]);
            points.push(circumcenters[t * 2 + 1]);
            e = if e % 3 == 2 { e - 2 } else { e + 1 };
            if triangles[e as usize] != i as i32 {
                break; // bad triangulation
            }
            e = halfedges[e as usize];
            if e == e0 || e == -1 {
                break;
            }
        }
        Some(points)
    }

    fn clip(&self, i: usize) -> Option<Vec<f64>> {
        // degenerate case (1 valid point: return the box)
        if i == 0 && self.delaunay.hull.len() == 1 {
            return Some(vec![self.xmax, self.ymin, self.xmax, self.ymax, self.xmin, self.ymax, self.xmin, self.ymin]);
        }
        let points = self.cell(i)?;
        let v = &self.vectors;
        let k = i * 4;
        let clipped = if fmg_js::truthy(v[k]) || fmg_js::truthy(v[k + 1]) {
            self.clip_infinite(i, points, v[k], v[k + 1], v[k + 2], v[k + 3])
        } else {
            self.clip_finite(i, &points)
        };
        self.simplify(clipped)
    }

    fn clip_finite(&self, i: usize, points: &[f64]) -> Option<Vec<f64>> {
        let n = points.len();
        let mut pp: Option<Vec<f64>> = None;
        let (mut x0, mut y0);
        let mut x1 = points[n - 2];
        let mut y1 = points[n - 1];
        let mut c0;
        let mut c1 = self.regioncode(x1, y1);
        let mut e0;
        let mut e1 = 0u32;
        let push = |pp: &mut Option<Vec<f64>>, x: f64, y: f64| match pp {
            Some(p) => {
                p.push(x);
                p.push(y);
            }
            None => *pp = Some(vec![x, y]),
        };
        let mut j = 0;
        while j < n {
            x0 = x1;
            y0 = y1;
            x1 = points[j];
            y1 = points[j + 1];
            c0 = c1;
            c1 = self.regioncode(x1, y1);
            if c0 == 0 && c1 == 0 {
                e1 = 0;
                push(&mut pp, x1, y1);
            } else {
                let (sx0, sy0, sx1, sy1);
                if c0 == 0 {
                    match self.clip_segment(x0, y0, x1, y1, c0, c1) {
                        None => {
                            j += 2;
                            continue;
                        }
                        Some(s) => {
                            sx0 = s[0];
                            sy0 = s[1];
                            sx1 = s[2];
                            sy1 = s[3];
                        }
                    }
                    let _ = (sx0, sy0);
                } else {
                    match self.clip_segment(x1, y1, x0, y0, c1, c0) {
                        None => {
                            j += 2;
                            continue;
                        }
                        Some(s) => {
                            sx1 = s[0];
                            sy1 = s[1];
                            sx0 = s[2];
                            sy0 = s[3];
                        }
                    }
                    e0 = e1;
                    e1 = self.edgecode(sx0, sy0);
                    if e0 != 0 && e1 != 0 {
                        let p = pp.as_mut().expect("P is null");
                        let len = p.len();
                        self.edge(i, e0, e1, p, len);
                    }
                    push(&mut pp, sx0, sy0);
                }
                e0 = e1;
                e1 = self.edgecode(sx1, sy1);
                if e0 != 0 && e1 != 0 {
                    let p = pp.as_mut().expect("P is null");
                    let len = p.len();
                    self.edge(i, e0, e1, p, len);
                }
                push(&mut pp, sx1, sy1);
            }
            j += 2;
        }
        if let Some(p) = pp.as_mut() {
            e0 = e1;
            e1 = self.edgecode(p[0], p[1]);
            if e0 != 0 && e1 != 0 {
                let len = p.len();
                self.edge(i, e0, e1, p, len);
            }
        } else if self.contains(i, (self.xmin + self.xmax) / 2.0, (self.ymin + self.ymax) / 2.0) {
            return Some(vec![self.xmax, self.ymin, self.xmax, self.ymax, self.xmin, self.ymax, self.xmin, self.ymin]);
        }
        pp
    }

    #[allow(clippy::too_many_arguments)]
    fn clip_segment(&self, mut x0: f64, mut y0: f64, mut x1: f64, mut y1: f64, mut c0: u32, mut c1: u32) -> Option<[f64; 4]> {
        // for more robustness, always consider the segment in the same order
        let flip = c0 < c1;
        if flip {
            std::mem::swap(&mut x0, &mut x1);
            std::mem::swap(&mut y0, &mut y1);
            std::mem::swap(&mut c0, &mut c1);
        }
        loop {
            if c0 == 0 && c1 == 0 {
                return Some(if flip { [x1, y1, x0, y0] } else { [x0, y0, x1, y1] });
            }
            if c0 & c1 != 0 {
                return None;
            }
            let (x, y);
            let c = if c0 != 0 { c0 } else { c1 };
            if c & 0b1000 != 0 {
                x = x0 + (x1 - x0) * (self.ymax - y0) / (y1 - y0);
                y = self.ymax;
            } else if c & 0b0100 != 0 {
                x = x0 + (x1 - x0) * (self.ymin - y0) / (y1 - y0);
                y = self.ymin;
            } else if c & 0b0010 != 0 {
                y = y0 + (y1 - y0) * (self.xmax - x0) / (x1 - x0);
                x = self.xmax;
            } else {
                y = y0 + (y1 - y0) * (self.xmin - x0) / (x1 - x0);
                x = self.xmin;
            }
            if c0 != 0 {
                x0 = x;
                y0 = y;
                c0 = self.regioncode(x0, y0);
            } else {
                x1 = x;
                y1 = y;
                c1 = self.regioncode(x1, y1);
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn clip_infinite(&self, i: usize, points: Vec<f64>, vx0: f64, vy0: f64, vxn: f64, vyn: f64) -> Option<Vec<f64>> {
        let mut p = points;
        if let Some(q) = self.project(p[0], p[1], vx0, vy0) {
            p.splice(0..0, [q[0], q[1]]);
        }
        let len = p.len();
        if let Some(q) = self.project(p[len - 2], p[len - 1], vxn, vyn) {
            p.push(q[0]);
            p.push(q[1]);
        }
        match self.clip_finite(i, &p) {
            Some(mut pp) => {
                let mut n = pp.len();
                let mut c0;
                let mut c1 = self.edgecode(pp[n - 2], pp[n - 1]);
                let mut j = 0;
                while j < n {
                    c0 = c1;
                    c1 = self.edgecode(pp[j], pp[j + 1]);
                    if c0 != 0 && c1 != 0 {
                        j = self.edge(i, c0, c1, &mut pp, j);
                        n = pp.len();
                    }
                    j += 2;
                }
                Some(pp)
            }
            None => {
                if self.contains(i, (self.xmin + self.xmax) / 2.0, (self.ymin + self.ymax) / 2.0) {
                    Some(vec![self.xmin, self.ymin, self.xmax, self.ymin, self.xmax, self.ymax, self.xmin, self.ymax])
                } else {
                    None
                }
            }
        }
    }

    fn edge(&self, i: usize, mut e0: u32, e1: u32, p: &mut Vec<f64>, mut j: usize) -> usize {
        while e0 != e1 {
            let (x, y);
            match e0 {
                0b0101 => {
                    e0 = 0b0100;
                    continue;
                } // top-left
                0b0100 => {
                    e0 = 0b0110;
                    x = self.xmax;
                    y = self.ymin;
                } // top
                0b0110 => {
                    e0 = 0b0010;
                    continue;
                } // top-right
                0b0010 => {
                    e0 = 0b1010;
                    x = self.xmax;
                    y = self.ymax;
                } // right
                0b1010 => {
                    e0 = 0b1000;
                    continue;
                } // bottom-right
                0b1000 => {
                    e0 = 0b1001;
                    x = self.xmin;
                    y = self.ymax;
                } // bottom
                0b1001 => {
                    e0 = 0b0001;
                    continue;
                } // bottom-left
                0b0001 => {
                    e0 = 0b0101;
                    x = self.xmin;
                    y = self.ymin;
                } // left
                _ => panic!("voronoi edge code {e0}"),
            }
            // Note: this implicitly checks for out of bounds: if P[j] or P[j+1] are undefined,
            // the conditional statement will be executed.
            if (at(p, j as isize) != Some(x) || at(p, j as isize + 1) != Some(y)) && self.contains(i, x, y) {
                p.splice(j..j, [x, y]);
                j += 2;
            }
        }
        j
    }

    fn project(&self, x0: f64, y0: f64, vx: f64, vy: f64) -> Option<[f64; 2]> {
        let mut t = f64::INFINITY;
        let mut c;
        // `undefined` when no side is hit: NaN behaves the same in every later use.
        let mut x = f64::NAN;
        let mut y = f64::NAN;
        if vy < 0.0 {
            // top
            if y0 <= self.ymin {
                return None;
            }
            c = (self.ymin - y0) / vy;
            if c < t {
                y = self.ymin;
                t = c;
                x = x0 + t * vx;
            }
        } else if vy > 0.0 {
            // bottom
            if y0 >= self.ymax {
                return None;
            }
            c = (self.ymax - y0) / vy;
            if c < t {
                y = self.ymax;
                t = c;
                x = x0 + t * vx;
            }
        }
        if vx > 0.0 {
            // right
            if x0 >= self.xmax {
                return None;
            }
            c = (self.xmax - x0) / vx;
            if c < t {
                x = self.xmax;
                t = c;
                y = y0 + t * vy;
            }
        } else if vx < 0.0 {
            // left
            if x0 <= self.xmin {
                return None;
            }
            c = (self.xmin - x0) / vx;
            if c < t {
                x = self.xmin;
                t = c;
                y = y0 + t * vy;
            }
        }
        let _ = t;
        Some([x, y])
    }

    #[inline]
    fn edgecode(&self, x: f64, y: f64) -> u32 {
        (if x == self.xmin {
            0b0001
        } else if x == self.xmax {
            0b0010
        } else {
            0b0000
        }) | (if y == self.ymin {
            0b0100
        } else if y == self.ymax {
            0b1000
        } else {
            0b0000
        })
    }

    #[inline]
    fn regioncode(&self, x: f64, y: f64) -> u32 {
        (if x < self.xmin {
            0b0001
        } else if x > self.xmax {
            0b0010
        } else {
            0b0000
        }) | (if y < self.ymin {
            0b0100
        } else if y > self.ymax {
            0b1000
        } else {
            0b0000
        })
    }

    fn simplify(&self, p: Option<Vec<f64>>) -> Option<Vec<f64>> {
        let mut p = p?;
        if p.len() > 4 {
            let mut i: isize = 0;
            while i < p.len() as isize {
                let len = p.len();
                let iu = i as usize;
                let j = (iu + 2) % len;
                let k = (iu + 4) % len;
                if (p[iu] == p[j] && p[j] == p[k]) || (p[iu + 1] == p[j + 1] && p[j + 1] == p[k + 1]) {
                    p.drain(j..j + 2);
                    i -= 2;
                }
                i += 2;
            }
            if p.is_empty() {
                return None;
            }
        }
        Some(p)
    }
}
