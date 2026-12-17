//! The vertices of one sweep region that still wait for triangles, and the triangles each new
//! vertex closes.

/// Which boundary of its region a vertex lies on. `Apex` is the region's first vertex, where both
/// boundaries begin.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum Side {
    Left,
    Right,
    Apex,
}

/// `(b - a) × (c - a)`: positive when `c` lies left of the line from `a` to `b` (smaller x when the
/// line runs towards larger y), negative when right, zero when on it.
#[inline]
pub(super) fn cross(a: [f64; 2], b: [f64; 2], c: [f64; 2]) -> f64 {
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

/// The triangles found so far, each counter-clockwise (positive `cross`), and the buffers of
/// finished chains, for new chains to reuse. Triangles of zero area cover nothing and are left out.
pub(super) struct Triangles<'a> {
    pub pts: &'a [[f64; 2]],
    pub out: Vec<[u32; 3]>,
    pub spare: Vec<Vec<(u32, Side)>>,
}

impl Triangles<'_> {
    #[inline]
    fn emit(&mut self, a: u32, b: u32, c: u32) {
        let area = cross(self.pts[a as usize], self.pts[b as usize], self.pts[c as usize]);
        if area > 0.0 {
            self.out.push([a, b, c]);
        } else if area < 0.0 {
            self.out.push([a, c, b]);
        }
    }
}

/// A region's untriangulated vertices, top to bottom: at most one vertex on one boundary, then a
/// run of vertices on the other boundary whose interior angles all exceed 180° (each would make a
/// triangle reaching outside the region). The last vertex is the region's lowest so far.
#[derive(Debug)]
pub(super) struct Chain {
    stack: Vec<(u32, Side)>,
}

impl Chain {
    /// A chain of `vertices`, in a spare buffer when there is one.
    fn of(vertices: &[(u32, Side)], tris: &mut Triangles) -> Self {
        let mut stack = tris.spare.pop().unwrap_or_default();
        stack.clear();
        stack.extend_from_slice(vertices);
        Chain { stack }
    }

    /// A region that starts at vertex `v`.
    pub fn apex(v: u32, tris: &mut Triangles) -> Self {
        Self::of(&[(v, Side::Apex)], tris)
    }

    /// A region whose untriangulated vertices are `top` and, below it, `v` on boundary `side`.
    pub fn pair(top: (u32, Side), v: u32, side: Side, tris: &mut Triangles) -> Self {
        Self::of(&[top, (v, side)], tris)
    }

    /// Gives the chain's buffer back for new chains.
    pub fn recycle(self, tris: &mut Triangles) {
        tris.spare.push(self.stack);
    }

    /// Ends the chain at `v`, which sees all of it (see [`Chain::fan_to`]).
    pub fn close(self, v: u32, tris: &mut Triangles) {
        self.fan_to(v, tris);
        self.recycle(tris);
    }

    /// The lowest vertex so far and its boundary.
    pub fn bottom(&self) -> (u32, Side) {
        *self.stack.last().expect("a chain is never empty")
    }

    /// Adds `v`, the next vertex down on boundary `side`, with every triangle it closes.
    pub fn push(&mut self, v: u32, side: Side, tris: &mut Triangles) {
        let last = self.bottom();
        if last.1 != side {
            self.fan_to(v, tris);
            self.stack.clear();
            self.stack.push(last);
        } else {
            self.cut_ears(v, side, tris);
        }
        self.stack.push((v, side));
    }

    /// `v` sees every vertex of the chain: the triangles between `v` and each pair of neighbours.
    fn fan_to(&self, v: u32, tris: &mut Triangles) {
        for w in self.stack.windows(2) {
            tris.emit(w[0].0, w[1].0, v);
        }
    }

    /// `v` continues the run's boundary: cuts off the triangles `v` makes with the run's lowest
    /// vertices while each lies inside the region.
    fn cut_ears(&mut self, v: u32, side: Side, tris: &mut Triangles) {
        let pv = tris.pts[v as usize];
        let mut last = self.stack.pop().expect("a chain is never empty");
        while let Some(&up) = self.stack.last() {
            let turn = cross(tris.pts[up.0 as usize], pv, tris.pts[last.0 as usize]);
            let inside = if side == Side::Left { turn > 0.0 } else { turn < 0.0 };
            if !inside {
                break;
            }
            tris.emit(up.0, last.0, v);
            last = self.stack.pop().expect("checked above");
        }
        self.stack.push(last);
    }
}
