//! Fill triangles for polygons with holes: the map's land, lakes, biome and polity regions, river
//! water and gravel bars, and (through the `fill_polygons` WASM export) the tile worker's overlay
//! and city polygons.
//!
//! One sweep down every ring's vertices at once, in (y, x) order. The boundary edges that cross
//! the sweep line cut it into regions of the interior. Each region keeps its untriangulated
//! vertices as a chain, and each vertex the sweep reaches adds the triangles it closes, starts a
//! region (or splits one, at the top of a hole or notch), ends one, or joins two. A point is inside
//! when a ray from it crosses the rings an odd number of times, so holes need no special handling
//! and rings may run either way round. The sweep's triangles are then flipped into the
//! constrained Delaunay triangulation (`delaunay.rs`). The work is O(n log n) for n vertices; the
//! output is about n triangles, each counter-clockwise.

mod chain;
mod delaunay;
mod sweep;
#[cfg(test)]
mod tests;

use chain::{Side, Triangles};
use sweep::{Region, Sweep};

/// The buffers a fill works in. The caller keeps one and passes it to every fill, so filling many
/// polygons allocates only while they keep getting larger.
#[derive(Default)]
pub struct FillScratch {
    /// For every kept point, `[previous, next]` kept point of its ring (see [`link_rings`]).
    links: Vec<[u32; 2]>,
    kept: Vec<u32>,
    /// The kept points in sweep order, and each point's place in it.
    order: Vec<u32>,
    /// Each kept point's sweep-order key, sorted to make `order`.
    order_keys: Vec<SweepKey>,
    rank: Vec<u32>,
    regions: Vec<Region>,
    chains: Vec<Vec<(u32, Side)>>,
    tris: Vec<[u32; 3]>,
    delaunay: delaunay::Buffers,
}

/// Links each ring's vertices into a closed loop: `links[i]` is `[previous, next]` kept point of
/// point `i`'s ring. A point equal to the one before it, and a ring's closing copy of its first
/// point, are left out (`u32::MAX`), as are rings of fewer than three distinct points.
fn link_rings(pts: &[[f64; 2]], ring_starts: &[usize], links: &mut Vec<[u32; 2]>, kept: &mut Vec<u32>) {
    let n = pts.len();
    links.clear();
    links.resize(n, [u32::MAX; 2]);
    let mut start = 0;
    for end in ring_starts.iter().copied().chain([n]) {
        let end = end.clamp(start, n);
        kept.clear();
        for i in start..end {
            if kept.last().is_none_or(|&k| pts[k as usize] != pts[i]) {
                kept.push(i as u32);
            }
        }
        while kept.len() > 1 && pts[kept[0] as usize] == pts[kept[kept.len() - 1] as usize] {
            kept.pop();
        }
        if kept.len() >= 3 {
            for (k, &v) in kept.iter().enumerate() {
                links[v as usize] = [kept[(k + kept.len() - 1) % kept.len()], kept[(k + 1) % kept.len()]];
            }
        }
        start = end;
    }
}

/// A point's place in sweep order, compared field by field (`y`, then `x`, then `i`).
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct SweepKey {
    y: u64,
    x: u64,
    i: u32,
}

/// `v`'s bits, mapped so that unsigned order is `f64::total_cmp` order.
#[inline]
fn total_order_bits(v: f64) -> u64 {
    let bits = v.to_bits();
    if bits >> 63 == 1 { !bits } else { bits | (1 << 63) }
}

impl FillScratch {
    /// Puts the kept points in sweep order: by y, then x (both in `f64::total_cmp` order), then
    /// index. The keys carry their own coordinates, so sorting reads no points.
    fn order_points(&mut self, pts: &[[f64; 2]]) {
        let links = &self.links;
        self.order_keys.clear();
        self.order_keys.extend(
            (0..pts.len() as u32)
                .filter(|&i| links[i as usize][1] != u32::MAX)
                .map(|i| SweepKey { y: total_order_bits(pts[i as usize][1]), x: total_order_bits(pts[i as usize][0]), i }),
        );
        self.order_keys.sort_unstable();
        self.order.clear();
        self.order.extend(self.order_keys.iter().map(|k| k.i));
        self.rank.clear();
        self.rank.resize(pts.len(), 0);
        for (r, &v) in self.order.iter().enumerate() {
            self.rank[v as usize] = r as u32;
        }
    }

    /// Runs the sweep over the ordered points, leaving its triangles in `self.tris`.
    fn sweep(&mut self, pts: &[[f64; 2]]) {
        self.tris.clear();
        let tris = Triangles { pts, out: std::mem::take(&mut self.tris), spare: std::mem::take(&mut self.chains) };
        let mut sweep = Sweep { regions: std::mem::take(&mut self.regions), tris };
        for &v in &self.order {
            let [p, n] = self.links[v as usize];
            let below = |w: u32| self.rank[w as usize] > self.rank[v as usize];
            match (below(p), below(n)) {
                (true, true) => sweep.open(v, p, n),
                (false, false) => sweep.close(v, p, n),
                (false, true) => sweep.pass(v, p, n),
                (true, false) => sweep.pass(v, n, p),
            }
        }
        let Sweep { mut regions, mut tris } = sweep;
        for region in regions.drain(..) {
            region.recycle(&mut tris);
        }
        (self.regions, self.chains, self.tris) = (regions, tris.spare, tris.out);
    }
}

/// Triangulates the polygon whose rings are `pts`, the first ring starting at index 0 and each
/// further ring at the next index in `ring_starts`. Returns triangles as indices into `pts`.
pub fn fill_triangles<'s>(pts: &[[f64; 2]], ring_starts: &[usize], scratch: &'s mut FillScratch) -> &'s [[u32; 3]] {
    link_rings(pts, ring_starts, &mut scratch.links, &mut scratch.kept);
    scratch.order_points(pts);
    scratch.sweep(pts);
    let links = &scratch.links;
    let ring_edge = |a: u32, b: u32| links[a as usize][1] == b || links[b as usize][1] == a;
    delaunay::make_delaunay(pts, &mut scratch.tris, ring_edge, &mut scratch.delaunay);
    &scratch.tris
}

/// Triangulates many polygons at once: the shape of the WASM export the tile worker fills its
/// overlay and city polygons with. `coords` is every point as `[x0, y0, x1, y1, ...]`; ring `r`
/// ends (exclusive) at point `ring_ends[r]`, and polygon `k` ends (exclusive) at ring
/// `polygon_ends[k]`. Returns triangles as flat indices into the points.
pub fn fill_polygons(coords: &[f64], ring_ends: &[u32], polygon_ends: &[u32]) -> Vec<u32> {
    let pts = coords.as_chunks::<2>().0;
    let ring_end = |r: usize| (ring_ends[r] as usize).min(pts.len());
    let clamp_ring = |r: u32| (r as usize).min(ring_ends.len());
    let (mut scratch, mut starts, mut out) = (FillScratch::default(), Vec::new(), Vec::new());
    for k in 0..polygon_ends.len() {
        let first = if k == 0 { 0 } else { clamp_ring(polygon_ends[k - 1]) };
        let rings = first..clamp_ring(polygon_ends[k]).max(first);
        let start = if rings.start == 0 { 0 } else { ring_end(rings.start - 1) };
        let end = if rings.is_empty() { start } else { ring_end(rings.end - 1).max(start) };
        starts.clear();
        starts.extend(rings.skip(1).map(|r| ring_end(r - 1).clamp(start, end) - start));
        let tris = fill_triangles(&pts[start..end], &starts, &mut scratch);
        out.extend(tris.iter().flatten().map(|&i| i + start as u32));
    }
    out
}
