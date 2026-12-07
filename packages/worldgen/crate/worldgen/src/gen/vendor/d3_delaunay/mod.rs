//! Port of d3-delaunay 6.0.6 (node_modules/d3-delaunay/dist/d3-delaunay.mjs): the `Delaunay`
//! constructor (`Delaunay.from`, `_init`: collinear jitter, `triangles`, `halfedges`, `hull`,
//! `inedges`) over the bundled Delaunator and robust-predicates `orient2d`. Only what the
//! generator's routes stage reads; `Voronoi` is not ported here.

pub mod delaunator;
pub mod orient2d;

use delaunator::Delaunator;

pub struct Delaunay {
    pub points: Vec<f64>,
    /// `Int32Array` in the degenerate 1-2 point case, otherwise Delaunator's `Uint32Array`.
    pub triangles: Vec<i64>,
    pub halfedges: Vec<i32>,
    pub hull: Vec<u32>,
    pub inedges: Vec<i32>,
    pub hull_index: Vec<i32>,
    /// Point indices sorted by x then y, when the input is collinear.
    pub collinear: Option<Vec<i32>>,
}

impl Delaunay {
    /// `Delaunay.from(points, fx, fy)`.
    pub fn from<T>(points: &[T], fx: impl Fn(&T) -> f64, fy: impl Fn(&T) -> f64) -> Self {
        let mut array = Vec::with_capacity(points.len() * 2);
        for p in points {
            array.push(fx(p));
            array.push(fy(p));
        }
        Self::new(array)
    }

    pub fn new(points: Vec<f64>) -> Self {
        let n = points.len() / 2;
        let d = Delaunator::new(points);
        let mut s = Delaunay {
            points: Vec::new(),
            triangles: Vec::new(),
            halfedges: Vec::new(),
            hull: Vec::new(),
            inedges: vec![0; n],
            hull_index: vec![0; n],
            collinear: None,
        };
        s.init(d);
        s
    }

    fn init(&mut self, mut d: Delaunator) {
        if d.hull.len() > 2 && collinear(&d) {
            let mut points = std::mem::take(&mut d.coords);
            let mut order: Vec<i32> = (0..(points.len() / 2) as i32).collect();
            fmg_js::sort::v8_sort_copy(&mut order, |i, j| {
                let (i, j) = (i as usize, j as usize);
                let a = points[2 * i] - points[2 * j];
                if fmg_js::truthy(a) {
                    a
                } else {
                    points[2 * i + 1] - points[2 * j + 1]
                }
            });
            let e = order[0] as usize;
            let f = order[order.len() - 1] as usize;
            let bounds = [points[2 * e], points[2 * e + 1], points[2 * f], points[2 * f + 1]];
            let r = 1e-8 * fmg_js::math::hypot2(bounds[3] - bounds[1], bounds[2] - bounds[0]);
            for i in 0..points.len() / 2 {
                let p = jitter(points[2 * i], points[2 * i + 1], r);
                points[2 * i] = p[0];
                points[2 * i + 1] = p[1];
            }
            self.collinear = Some(order);
            d = Delaunator::new(points);
        } else {
            self.collinear = None;
        }

        let Delaunator { coords, triangles, halfedges, hull, .. } = d;
        self.points = coords;
        self.halfedges = halfedges;
        self.triangles = triangles.iter().map(|&t| t as i64).collect();
        self.hull = hull;
        self.inedges.fill(-1);
        self.hull_index.fill(-1);
        for e in 0..self.halfedges.len() {
            let p = self.triangles[if e % 3 == 2 { e - 2 } else { e + 1 }] as usize;
            if self.halfedges[e] == -1 || self.inedges[p] == -1 {
                self.inedges[p] = e as i32;
            }
        }
        for (i, &h) in self.hull.iter().enumerate() {
            self.hull_index[h as usize] = i as i32;
        }
        if self.hull.len() <= 2 && !self.hull.is_empty() {
            self.triangles = vec![-1; 3];
            self.halfedges = vec![-1; 3];
            self.triangles[0] = self.hull[0] as i64;
            self.inedges[self.hull[0] as usize] = 1;
            if self.hull.len() == 2 {
                self.inedges[self.hull[1] as usize] = 0;
                self.triangles[1] = self.hull[1] as i64;
                self.triangles[2] = self.hull[1] as i64;
            }
        }
    }
}

fn collinear(d: &Delaunator) -> bool {
    let (triangles, coords) = (&d.triangles, &d.coords);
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
