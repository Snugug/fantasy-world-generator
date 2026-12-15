//! Port of d3-delaunay@6.0.6 `Delaunay` (src/delaunay.js), as bundled in
//! node_modules/d3-delaunay@6.0.6/dist/d3-delaunay.mjs (lines 1365-1608). The SVG `render*`
//! methods are not ported (nothing in the generator draws paths).

use super::delaunator::Delaunator;
use super::voronoi::Voronoi;

/// `new Delaunay(points)`.
///
/// `triangles` and `halfedges` are `i32` because the degenerate one/two-point case fills them with
/// `-1` (an `Int32Array` in the JS); otherwise they hold the `Uint32Array` values unchanged.
#[derive(Clone, Debug)]
pub struct Delaunay {
    /// `[x0, y0, x1, y1, ...]` (jittered in place when the input is collinear, as in the JS).
    pub points: Vec<f64>,
    pub halfedges: Vec<i32>,
    pub hull: Vec<u32>,
    pub triangles: Vec<i32>,
    pub inedges: Vec<i32>,
    hull_index: Vec<i32>,
    /// Point indices sorted by x then y, when every point is collinear.
    pub collinear: Option<Vec<i32>>,
}

/// A triangulation is collinear if all its triangles have a null area.
fn collinear(d: &Delaunator, coords: &[f64]) -> bool {
    let triangles = &d.triangles;
    let mut i = 0;
    while i < triangles.len() {
        let a = 2 * triangles[i] as usize;
        let b = 2 * triangles[i + 1] as usize;
        let c = 2 * triangles[i + 2] as usize;
        let cross = (coords[c] - coords[a]) * (coords[b + 1] - coords[a + 1]) - (coords[b] - coords[a]) * (coords[c + 1] - coords[a + 1]);
        if cross > 1e-10 {
            return false;
        }
        i += 3;
    }
    true
}

fn jitter(x: f64, y: f64, r: f64) -> [f64; 2] {
    [x + fmg_js::math::sin(x + y) * r, y + fmg_js::math::cos(x - y) * r]
}

impl Delaunay {
    /// `Delaunay.from(points, fx, fy)`.
    pub fn from<T>(points: &[T], fx: impl Fn(&T) -> f64, fy: impl Fn(&T) -> f64) -> Delaunay {
        let mut array = Vec::with_capacity(points.len() * 2);
        for p in points {
            array.push(fx(p));
            array.push(fy(p));
        }
        Delaunay::new(array)
    }

    /// `new Delaunay(points)` with `points` = `[x0, y0, x1, y1, ...]`.
    pub fn new(mut points: Vec<f64>) -> Delaunay {
        let n = points.len() / 2;
        let mut d = Delaunator::new(&points);
        let mut out = Delaunay {
            points: Vec::new(),
            halfedges: Vec::new(),
            hull: Vec::new(),
            triangles: Vec::new(),
            inedges: vec![0; n],
            hull_index: vec![0; n],
            collinear: None,
        };

        // check for collinear
        if d.hull.len() > 2 && collinear(&d, &points) {
            let mut order: Vec<i32> = (0..n as i32).collect();
            {
                let p = &points;
                fmg_js::sort::v8_sort_copy(&mut order, |i, j| {
                    let (i, j) = (i as usize, j as usize);
                    let dx = p[2 * i] - p[2 * j];
                    if fmg_js::truthy(dx) {
                        dx
                    } else {
                        p[2 * i + 1] - p[2 * j + 1]
                    }
                });
            }
            let e = order[0] as usize;
            let f = order[order.len() - 1] as usize;
            let bounds = [points[2 * e], points[2 * e + 1], points[2 * f], points[2 * f + 1]];
            let r = 1e-8 * fmg_js::math::hypot2(bounds[3] - bounds[1], bounds[2] - bounds[0]);
            for i in 0..n {
                let p = jitter(points[2 * i], points[2 * i + 1], r);
                points[2 * i] = p[0];
                points[2 * i + 1] = p[1];
            }
            d = Delaunator::new(&points);
            out.collinear = Some(order);
        }

        let halfedges = d.halfedges;
        let hull = d.hull;
        let mut triangles: Vec<i32> = d.triangles.iter().map(|&t| t as i32).collect();
        let inedges = &mut out.inedges;
        inedges.fill(-1);
        out.hull_index.fill(-1);

        // Compute an index from each point to an (arbitrary) incoming halfedge. Used to give the
        // first neighbor of each point; for this reason, on the hull we give priority to exterior
        // halfedges.
        for e in 0..halfedges.len() {
            let p = triangles[if e % 3 == 2 { e - 2 } else { e + 1 }] as usize;
            if halfedges[e] == -1 || inedges[p] == -1 {
                inedges[p] = e as i32;
            }
        }
        for (i, &h) in hull.iter().enumerate() {
            out.hull_index[h as usize] = i as i32;
        }

        let mut halfedges = halfedges;
        // degenerate case: 1 or 2 (distinct) points
        if hull.len() <= 2 && !hull.is_empty() {
            triangles = vec![-1; 3];
            halfedges = vec![-1; 3];
            triangles[0] = hull[0] as i32;
            inedges[hull[0] as usize] = 1;
            if hull.len() == 2 {
                inedges[hull[1] as usize] = 0;
                triangles[1] = hull[1] as i32;
                triangles[2] = hull[1] as i32;
            }
        }

        out.points = points;
        out.halfedges = halfedges;
        out.hull = hull;
        out.triangles = triangles;
        out
    }

    /// `delaunay.voronoi([xmin, ymin, xmax, ymax])`.
    pub fn voronoi(&self, bounds: [f64; 4]) -> Voronoi<'_> {
        Voronoi::new(self, bounds)
    }

    /// `delaunay.neighbors(i)`, calling `f` for each neighbor in the generator's order.
    pub fn for_each_neighbor(&self, i: usize, mut f: impl FnMut(i32)) {
        // degenerate case with several collinear points
        if let Some(collinear) = &self.collinear {
            let l = collinear.iter().position(|&x| x == i as i32).map(|p| p as isize).unwrap_or(-1);
            if l > 0 {
                f(collinear[(l - 1) as usize]);
            }
            if l < collinear.len() as isize - 1 {
                f(collinear[(l + 1) as usize]);
            }
            return;
        }

        let e0 = self.inedges[i];
        if e0 == -1 {
            return; // coincident point
        }
        let mut e = e0;
        let mut p0;
        loop {
            p0 = self.triangles[e as usize];
            f(p0);
            e = if e % 3 == 2 { e - 2 } else { e + 1 };
            if self.triangles[e as usize] != i as i32 {
                return; // bad triangulation
            }
            e = self.halfedges[e as usize];
            if e == -1 {
                let p = self.hull[((self.hull_index[i] + 1) as usize) % self.hull.len()] as i32;
                if p != p0 {
                    f(p);
                }
                return;
            }
            if e == e0 {
                break;
            }
        }
    }

    /// `[...delaunay.neighbors(i)]`.
    pub fn neighbors(&self, i: usize) -> Vec<i32> {
        let mut out = Vec::new();
        self.for_each_neighbor(i, |p| out.push(p));
        out
    }

    /// `delaunay.find(x, y, i = 0)`.
    pub fn find(&self, x: f64, y: f64, i: i32) -> i32 {
        if x.is_nan() || y.is_nan() {
            return -1;
        }
        let i0 = i;
        let mut i = i;
        let mut c;
        loop {
            c = self.step(i, x, y);
            if c >= 0 && c != i && c != i0 {
                i = c;
            } else {
                break;
            }
        }
        c
    }

    /// `delaunay._step(i, x, y)`.
    pub(crate) fn step(&self, i: i32, x: f64, y: f64) -> i32 {
        let points = &self.points;
        if points.len() < 2 {
            return -1;
        }
        let iu = i as usize;
        if self.inedges[iu] == -1 {
            return (i + 1) % (points.len() >> 1) as i32;
        }
        let mut c = i;
        let dx0 = x - points[iu * 2];
        let dy0 = y - points[iu * 2 + 1];
        let mut dc = dx0 * dx0 + dy0 * dy0;
        let e0 = self.inedges[iu];
        let mut e = e0;
        loop {
            let t = self.triangles[e as usize];
            let tu = t as usize;
            let dxt = x - points[tu * 2];
            let dyt = y - points[tu * 2 + 1];
            let dt = dxt * dxt + dyt * dyt;
            if dt < dc {
                dc = dt;
                c = t;
            }
            e = if e % 3 == 2 { e - 2 } else { e + 1 };
            if self.triangles[e as usize] != i {
                break; // bad triangulation
            }
            e = self.halfedges[e as usize];
            if e == -1 {
                e = self.hull[((self.hull_index[iu] + 1) as usize) % self.hull.len()] as i32;
                if e != t {
                    let eu = e as usize;
                    let dxe = x - points[eu * 2];
                    let dye = y - points[eu * 2 + 1];
                    if dxe * dxe + dye * dye < dc {
                        return e;
                    }
                }
                break;
            }
            if e == e0 {
                break;
            }
        }
        c
    }

    /// `delaunay.hullPolygon()`: the hull ring, closed (null → `None` when the hull is empty).
    pub fn hull_polygon(&self) -> Option<Vec<[f64; 2]>> {
        if self.hull.is_empty() {
            // `hull[0] * 2` is NaN: moveTo(undefined, undefined), then closePath.
            return Some(vec![[f64::NAN, f64::NAN], [f64::NAN, f64::NAN]]);
        }
        let mut out = Vec::with_capacity(self.hull.len() + 1);
        for &h in &self.hull {
            let h = 2 * h as usize;
            out.push([self.points[h], self.points[h + 1]]);
        }
        out.push(out[0]);
        Some(out)
    }

    /// `delaunay.trianglePolygon(i)`: the closed triangle ring.
    pub fn triangle_polygon(&self, i: usize) -> Vec<[f64; 2]> {
        let p = |k: usize| {
            let t = self.triangles[3 * i + k] as usize * 2;
            [self.points[t], self.points[t + 1]]
        };
        vec![p(0), p(1), p(2), p(0)]
    }
}
