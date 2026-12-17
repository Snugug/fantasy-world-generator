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

/// "No node": the chain node below a chain's top vertex.
const NO_NODE: u32 = u32::MAX;

/// One vertex of a chain and the node of the vertex above it in the same chain.
#[derive(Clone, Copy, Debug)]
pub(super) struct Node {
    v: u32,
    side: Side,
    below: u32,
}

/// The triangles found so far, each counter-clockwise (positive `cross`), and the nodes every
/// chain of the fill keeps its vertices in. Triangles of zero area cover nothing and are left out.
pub(super) struct Triangles<'a> {
    pub pts: &'a [[f64; 2]],
    pub out: Vec<[u32; 3]>,
    /// Chain nodes. A node left behind by its chain is never reused: each sweep event adds at
    /// most three, so a fill of `n` points in rings that never cross adds at most `3n`.
    pub nodes: Vec<Node>,
    /// A chain's vertices, bottom to top, while [`Chain::fan_to`] walks them.
    pub walk: Vec<u32>,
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

    /// Adds the node of vertex `v` on boundary `side`, below node `below`; returns its index.
    fn node(&mut self, v: u32, side: Side, below: u32) -> u32 {
        self.nodes.push(Node { v, side, below });
        (self.nodes.len() - 1) as u32
    }
}

/// A region's untriangulated vertices, top to bottom: at most one vertex on one boundary, then a
/// run of vertices on the other boundary whose interior angles all exceed 180° (each would make a
/// triangle reaching outside the region). The last vertex is the region's lowest so far. The
/// chain is its lowest vertex's node; each node names the one above it.
#[derive(Debug)]
pub(super) struct Chain {
    bottom: u32,
}

impl Chain {
    /// A region that starts at vertex `v`.
    pub fn apex(v: u32, tris: &mut Triangles) -> Self {
        Chain { bottom: tris.node(v, Side::Apex, NO_NODE) }
    }

    /// A region whose untriangulated vertices are `top` and, below it, `v` on boundary `side`.
    pub fn pair(top: (u32, Side), v: u32, side: Side, tris: &mut Triangles) -> Self {
        let above = tris.node(top.0, top.1, NO_NODE);
        Chain { bottom: tris.node(v, side, above) }
    }

    /// Ends the chain at `v`, which sees all of it (see [`Chain::fan_to`]).
    pub fn close(self, v: u32, tris: &mut Triangles) {
        self.fan_to(v, tris);
    }

    /// The lowest vertex so far and its boundary.
    pub fn bottom(&self, tris: &Triangles) -> (u32, Side) {
        let node = tris.nodes[self.bottom as usize];
        (node.v, node.side)
    }

    /// Adds `v`, the next vertex down on boundary `side`, with every triangle it closes.
    pub fn push(&mut self, v: u32, side: Side, tris: &mut Triangles) {
        if tris.nodes[self.bottom as usize].side != side {
            self.fan_to(v, tris);
            // The chain keeps only its lowest vertex.
            tris.nodes[self.bottom as usize].below = NO_NODE;
        } else {
            self.cut_ears(v, side, tris);
        }
        self.bottom = tris.node(v, side, self.bottom);
    }

    /// `v` sees every vertex of the chain: the triangles between `v` and each pair of neighbours,
    /// top to bottom.
    fn fan_to(&self, v: u32, tris: &mut Triangles) {
        let mut walk = std::mem::take(&mut tris.walk);
        walk.clear();
        let mut at = self.bottom;
        while at != NO_NODE {
            walk.push(tris.nodes[at as usize].v);
            at = tris.nodes[at as usize].below;
        }
        for i in (1..walk.len()).rev() {
            tris.emit(walk[i], walk[i - 1], v);
        }
        tris.walk = walk;
    }

    /// `v` continues the run's boundary: cuts off the triangles `v` makes with the run's lowest
    /// vertices while each lies inside the region.
    fn cut_ears(&mut self, v: u32, side: Side, tris: &mut Triangles) {
        let pv = tris.pts[v as usize];
        let mut last = tris.nodes[self.bottom as usize];
        while last.below != NO_NODE {
            let up = tris.nodes[last.below as usize];
            let turn = cross(tris.pts[up.v as usize], pv, tris.pts[last.v as usize]);
            let inside = if side == Side::Left { turn > 0.0 } else { turn < 0.0 };
            if !inside {
                break;
            }
            tris.emit(up.v, last.v, v);
            self.bottom = last.below;
            last = up;
        }
    }
}
