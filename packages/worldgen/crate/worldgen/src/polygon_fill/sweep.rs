//! The sweep's state: the regions of the polygon's interior that the sweep line crosses, left to
//! right, and what each vertex the sweep reaches does to them.

use super::chain::{cross, Chain, Side, Triangles};

/// A boundary edge that crosses the sweep line, from its upper (earlier) vertex to its lower one.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) struct Edge {
    pub top: u32,
    pub bottom: u32,
}

/// The interior between two boundary edges. Below a vertex where two regions met, `waiting`
/// holds the left one's chain until the next vertex of the region joins the two.
#[derive(Debug)]
pub(super) struct Region {
    pub left: Edge,
    pub right: Edge,
    pub chain: Chain,
    pub waiting: Option<Chain>,
}

impl Region {
    /// Adds `v`, the next vertex down on boundary `side`.
    fn add(&mut self, v: u32, side: Side, tris: &mut Triangles) {
        match (self.waiting.take(), side) {
            (Some(left), Side::Left) => {
                left.close(v, tris);
                self.chain.push(v, Side::Left, tris);
            }
            (Some(mut left), _) => {
                left.push(v, Side::Right, tris);
                std::mem::replace(&mut self.chain, left).close(v, tris);
            }
            (None, _) => self.chain.push(v, side, tris),
        }
    }

    /// Ends the region at `v`.
    fn finish(self, v: u32, tris: &mut Triangles) {
        if let Some(left) = self.waiting {
            left.close(v, tris);
        }
        self.chain.close(v, tris);
    }

    /// Gives the region's chain buffers back (a region left open by inconsistent rings).
    pub fn recycle(self, tris: &mut Triangles) {
        if let Some(left) = self.waiting {
            left.recycle(tris);
        }
        self.chain.recycle(tris);
    }

    /// Splits the region at `v`, which starts a notch or hole inside it: the chains of the part
    /// left of `v` and of the part right of it.
    fn split(self, v: u32, tris: &mut Triangles) -> (Chain, Chain) {
        let Region { mut chain, waiting, .. } = self;
        if let Some(mut left) = waiting {
            left.push(v, Side::Right, tris);
            chain.push(v, Side::Left, tris);
            return (left, chain);
        }
        let bottom = chain.bottom();
        if bottom.1 == Side::Right {
            chain.push(v, Side::Right, tris);
            (chain, Chain::pair(bottom, v, Side::Left, tris))
        } else {
            chain.push(v, Side::Left, tris);
            (Chain::pair(bottom, v, Side::Right, tris), chain)
        }
    }
}

/// The sweep line's regions, left to right, and the triangles made so far.
pub(super) struct Sweep<'a> {
    pub regions: Vec<Region>,
    pub tris: Triangles<'a>,
}

impl Sweep<'_> {
    fn pt(&self, i: u32) -> [f64; 2] {
        self.tris.pts[i as usize]
    }

    /// Whether the point `v` (or, when it lies on the edge's line, the direction `dir` from it)
    /// is right of `e`.
    fn right_of(&self, e: Edge, v: u32, dir: [f64; 2]) -> bool {
        let (a, b, p) = (self.pt(e.top), self.pt(e.bottom), self.pt(v));
        let s = cross(a, b, p);
        if s != 0.0 {
            return s < 0.0;
        }
        (b[0] - a[0]) * dir[1] - (b[1] - a[1]) * dir[0] < 0.0
    }

    /// `v` starts two edges, to `a` and `b`, that both run down from it.
    pub fn open(&mut self, v: u32, a: u32, b: u32) {
        let (pv, pa, pb) = (self.pt(v), self.pt(a), self.pt(b));
        let (l, r) = if cross(pv, pa, pb) < 0.0 { (a, b) } else { (b, a) };
        let dir = [pa[0] + pb[0] - 2.0 * pv[0], pa[1] + pb[1] - 2.0 * pv[1]];
        let i = self.regions.partition_point(|reg| self.right_of(reg.right, v, dir));
        let (left, right) = (Edge { top: v, bottom: l }, Edge { top: v, bottom: r });
        let inside = i < self.regions.len() && self.right_of(self.regions[i].left, v, dir);
        if !inside {
            let region = Region { left, right, chain: Chain::apex(v, &mut self.tris), waiting: None };
            self.regions.insert(i, region);
            return;
        }
        let outer = self.regions.remove(i);
        let (outer_left, outer_right) = (outer.left, outer.right);
        let (lc, rc) = outer.split(v, &mut self.tris);
        self.regions.insert(i, Region { left: right, right: outer_right, chain: rc, waiting: None });
        self.regions.insert(i, Region { left: outer_left, right: left, chain: lc, waiting: None });
    }

    /// `v` ends the edge from `from` and starts the edge to `to`.
    pub fn pass(&mut self, v: u32, from: u32, to: u32) {
        let Some((i, side)) = self.find(Edge { top: from, bottom: v }) else { return };
        let next = Edge { top: v, bottom: to };
        let reg = &mut self.regions[i];
        if side == Side::Left {
            reg.left = next;
        } else {
            reg.right = next;
        }
        reg.add(v, side, &mut self.tris);
    }

    /// `v` ends both its edges, from `a` and from `b`.
    pub fn close(&mut self, v: u32, a: u32, b: u32) {
        let found = (self.find(Edge { top: a, bottom: v }), self.find(Edge { top: b, bottom: v }));
        let (Some(ea), Some(eb)) = found else { return };
        let ((i, si), (j, sj)) = if ea.0 <= eb.0 { (ea, eb) } else { (eb, ea) };
        if i == j {
            self.regions.remove(i).finish(v, &mut self.tris);
        } else if j == i + 1 && si == Side::Right && sj == Side::Left {
            self.merge(i, v);
        } else {
            self.untangle(i, j, v);
        }
    }

    /// Regions `i` and `i + 1` meet at `v` and go on as one.
    fn merge(&mut self, i: usize, v: u32) {
        let mut right = self.regions.remove(i + 1);
        right.add(v, Side::Left, &mut self.tris);
        let left = &mut self.regions[i];
        left.add(v, Side::Right, &mut self.tris);
        left.right = right.right;
        left.waiting = Some(std::mem::replace(&mut left.chain, right.chain));
    }

    /// Edges that crossed between vertices (a ring crossing itself or another) left the regions out
    /// of order: ends regions `i..=j` at `v`, drops `v`'s edges and pairs the rest left to right.
    fn untangle(&mut self, i: usize, j: usize, v: u32) {
        let mut edges = Vec::with_capacity((j - i + 1) * 2);
        for reg in self.regions.drain(i..=j).collect::<Vec<_>>() {
            edges.extend([reg.left, reg.right].into_iter().filter(|e| e.bottom != v));
            reg.finish(v, &mut self.tris);
        }
        let pairs = edges.as_chunks::<2>().0.iter();
        let rebuilt: Vec<Region> =
            pairs.map(|&[left, right]| Region { left, right, chain: Chain::apex(v, &mut self.tris), waiting: None }).collect();
        self.regions.splice(i..i, rebuilt);
    }

    /// The region and side of active edge `e`: near where `e`'s lower end falls on the sweep line,
    /// else anywhere.
    fn find(&self, e: Edge) -> Option<(usize, Side)> {
        let at = |k: usize| {
            let reg = &self.regions[k];
            if reg.left == e {
                Some((k, Side::Left))
            } else if reg.right == e {
                Some((k, Side::Right))
            } else {
                None
            }
        };
        let v = e.bottom;
        let i = self.regions.partition_point(|reg| self.right_of(reg.right, v, [0.0, 0.0]));
        (i.saturating_sub(1)..(i + 2).min(self.regions.len())).find_map(at).or_else(|| (0..self.regions.len()).find_map(at))
    }
}
