//! Fill triangles for polygons with holes: the map's land, lakes, biome and polity regions, river
//! water and gravel bars, and (through the `fill_triangles` WASM export) the tile worker's overlay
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

use chain::Triangles;
use sweep::Sweep;

/// Each ring's vertices as a closed loop: for every kept point, `[previous, next]` kept point of its
/// ring. A point equal to the one before it, and a ring's closing copy of its first point, are left
/// out (`u32::MAX`), as are rings of fewer than three distinct points.
struct Rings {
    links: Vec<[u32; 2]>,
}

impl Rings {
    fn link(pts: &[[f64; 2]], ring_starts: &[usize]) -> Self {
        let n = pts.len();
        let mut rings = Rings { links: vec![[u32::MAX; 2]; n] };
        let mut kept: Vec<u32> = Vec::with_capacity(n);
        let ends = ring_starts.iter().copied().chain([n]);
        let mut start = 0;
        for end in ends {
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
                    rings.links[v as usize] = [kept[(k + kept.len() - 1) % kept.len()], kept[(k + 1) % kept.len()]];
                }
            }
            start = end;
        }
        rings
    }
}

/// Triangulates the polygon whose rings are `pts`, the first ring starting at index 0 and each
/// further ring at the next index in `ring_starts`. Returns triangles as indices into `pts`.
pub fn fill_triangles(pts: &[[f64; 2]], ring_starts: &[usize]) -> Vec<[u32; 3]> {
    let rings = Rings::link(pts, ring_starts);
    let mut order: Vec<u32> = (0..pts.len() as u32).filter(|&i| rings.links[i as usize][1] != u32::MAX).collect();
    let key = |i: u32| (pts[i as usize][1], pts[i as usize][0], i);
    order.sort_unstable_by(|&a, &b| {
        let (ka, kb) = (key(a), key(b));
        ka.0.total_cmp(&kb.0).then(ka.1.total_cmp(&kb.1)).then(ka.2.cmp(&kb.2))
    });
    let mut rank = vec![0u32; pts.len()];
    for (r, &v) in order.iter().enumerate() {
        rank[v as usize] = r as u32;
    }
    let tris = Triangles { pts, out: Vec::with_capacity(order.len() + 2 * ring_starts.len()) };
    let mut sweep = Sweep { regions: Vec::with_capacity(16), tris };
    for &v in &order {
        let [p, n] = rings.links[v as usize];
        let below = |w: u32| rank[w as usize] > rank[v as usize];
        match (below(p), below(n)) {
            (true, true) => sweep.open(v, p, n),
            (false, false) => sweep.close(v, p, n),
            (false, true) => sweep.pass(v, p, n),
            (true, false) => sweep.pass(v, n, p),
        }
    }
    let mut tris = sweep.tris.out;
    let ring_edge = |a: u32, b: u32| rings.links[a as usize][1] == b || rings.links[b as usize][1] == a;
    delaunay::make_delaunay(pts, &mut tris, ring_edge);
    tris
}

/// Triangulates many polygons at once: the shape of the WASM export the tile worker fills its
/// overlay and city polygons with. `coords` is every point as `[x0, y0, x1, y1, ...]`; ring `r`
/// ends (exclusive) at point `ring_ends[r]`, and polygon `k` ends (exclusive) at ring
/// `polygon_ends[k]`. Returns triangles as flat indices into the points.
pub fn fill_polygons(coords: &[f64], ring_ends: &[u32], polygon_ends: &[u32]) -> Vec<u32> {
    let pts = coords.as_chunks::<2>().0;
    let ring_end = |r: usize| (ring_ends[r] as usize).min(pts.len());
    let clamp_ring = |r: u32| (r as usize).min(ring_ends.len());
    let polygon = |k: usize| {
        let first = if k == 0 { 0 } else { clamp_ring(polygon_ends[k - 1]) };
        let rings = first..clamp_ring(polygon_ends[k]).max(first);
        let start = if rings.start == 0 { 0 } else { ring_end(rings.start - 1) };
        let end = if rings.is_empty() { start } else { ring_end(rings.end - 1).max(start) };
        let starts: Vec<usize> = rings.skip(1).map(|r| ring_end(r - 1).clamp(start, end) - start).collect();
        let tris = fill_triangles(&pts[start..end], &starts);
        tris.into_iter().flatten().map(move |i| i + start as u32)
    };
    (0..polygon_ends.len()).flat_map(polygon).collect()
}
