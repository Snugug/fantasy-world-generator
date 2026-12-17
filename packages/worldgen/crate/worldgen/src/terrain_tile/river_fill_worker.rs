//! One worker of the parallel river fill: projects a river water polygon and its islands to
//! normalized Mercator, blends the islands' mouth values from the outer ring, and fills the water
//! and gravel bars, in buffers it reserves once and keeps between polygons.

use super::river_blend::{bucket_entries, project_blend_linear, MercPt, OuterEdgeBuckets};
use super::river_triangulate::{append_station_strip, PreTriPoly};
use crate::core::geo::lon_lat_to_mercator_normalized;
use crate::core::{RiverIslandKind, RiverWaterPolygon};
use crate::polygon_fill::{fill_triangles, FillScratch};
use std::mem::size_of;

/// Outer rings longer than this blend their islands through [`OuterEdgeBuckets`].
const BUCKETED_OUTER: usize = 48;

/// How many points of the ring `flat` (lon/lat pairs) are kept: all but a closing copy of the
/// first point, or none for a ring of fewer than three points.
fn kept_len(flat: &[f32]) -> usize {
    let n = flat.len() >> 1;
    if n < 3 {
        return 0;
    }
    let closed = n > 3
        && (flat[0] as f64 - flat[(n - 1) * 2] as f64).abs() < 1e-12
        && (flat[1] as f64 - flat[(n - 1) * 2 + 1] as f64).abs() < 1e-12;
    if closed { n - 1 } else { n }
}

/// Point `i` of the ring `flat` in normalized Mercator.
fn mercator_at(flat: &[f32], i: usize) -> [f64; 2] {
    lon_lat_to_mercator_normalized(flat[i * 2] as f64, flat[i * 2 + 1] as f64)
}

/// Appends the kept points of ring `flat` to `out` in normalized Mercator, with `blends` (clamped
/// to 0..=1) or 0 as each point's blend; returns how many.
fn append_mercator(flat: &[f32], blends: Option<&[f32]>, out: &mut Vec<MercPt>) -> usize {
    let n = kept_len(flat);
    for i in 0..n {
        let [x, y] = mercator_at(flat, i);
        let b = blends.and_then(|bl| bl.get(i).copied()).map_or(0.0, |v| {
            let vf = v as f64;
            if vf.is_finite() { vf.clamp(0.0, 1.0) } else { 0.0 }
        });
        out.push(MercPt { x, y, b });
    }
    n
}

/// The buffer sizes a river water polygon needs: points of its outer ring, of its islands and of
/// both, rings, and the outer edges' bucket entries when its islands blend through buckets.
#[derive(Clone, Copy, Default)]
pub(super) struct PolygonSizes {
    outer: usize,
    islands: usize,
    rings: usize,
    bucket_entries: usize,
}

impl PolygonSizes {
    /// The sizes of `poly`, without projecting it anywhere.
    pub(super) fn of(poly: &RiverWaterPolygon) -> Self {
        let outer = kept_len(&poly.outer_ring);
        if outer < 3 {
            return Self::default();
        }
        let islands = poly.islands.iter().map(|isl| kept_len(isl)).filter(|&n| n > 0);
        let (rings, island_points) = islands.fold((1, 0), |(r, p), n| (r + 1, p + n));
        let mut bucket_count = 0;
        if !poly.islands.is_empty() && outer > BUCKETED_OUTER {
            let y = |i: usize| mercator_at(&poly.outer_ring, i)[1];
            let (min_ny, max_ny) = (0..outer).map(y).fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), v| (lo.min(v), hi.max(v)));
            bucket_count = bucket_entries(outer, y, min_ny, max_ny);
        }
        Self { outer, islands: island_points, rings, bucket_entries: bucket_count }
    }

    /// Each size the larger of `self`'s and `other`'s.
    pub(super) fn max(self, other: Self) -> Self {
        Self {
            outer: self.outer.max(other.outer),
            islands: self.islands.max(other.islands),
            rings: self.rings.max(other.rings),
            bucket_entries: self.bucket_entries.max(other.bucket_entries),
        }
    }

    /// Points of the largest polygon, outer ring and islands together (at most the sum of the
    /// largest of each).
    fn points(&self) -> usize {
        self.outer + self.islands
    }

    /// The bytes [`RiverFillWorker::reserve_once`] asks for.
    pub(super) fn reserved_bytes(&self) -> usize {
        let pt = size_of::<MercPt>();
        let own = self.outer * pt
            + self.islands * pt
            + 2 * self.rings * size_of::<usize>()
            + self.points() * (size_of::<[f64; 2]>() + pt)
            + OuterEdgeBuckets::reserved_bytes(self.bucket_entries);
        own + FillScratch::reserved_bytes(self.points(), self.rings)
    }
}

/// The working buffers of one worker of the river fill, kept between polygons.
#[derive(Default)]
pub struct RiverFillWorker {
    reserved: bool,
    fill: FillScratch,
    outer: Vec<MercPt>,
    /// The kept islands of the polygon being filled, one after another, each ending (exclusive)
    /// at its entry in `island_ends`.
    islands: Vec<MercPt>,
    island_ends: Vec<usize>,
    xy: Vec<[f64; 2]>,
    ring_starts: Vec<usize>,
    blend_pts: Vec<MercPt>,
    buckets: OuterEdgeBuckets,
}

impl RiverFillWorker {
    /// Reserves every buffer for polygons of `sizes`, the first time it is called.
    pub(super) fn reserve_once(&mut self, sizes: &PolygonSizes) {
        if std::mem::replace(&mut self.reserved, true) {
            return;
        }
        self.outer.reserve_exact(sizes.outer);
        self.islands.reserve_exact(sizes.islands);
        self.island_ends.reserve_exact(sizes.rings);
        self.ring_starts.reserve_exact(sizes.rings);
        self.xy.reserve_exact(sizes.points());
        self.blend_pts.reserve_exact(sizes.points());
        self.buckets.reserve(sizes.bucket_entries);
        self.fill.reserve(sizes.points(), sizes.rings);
    }

    /// Kept island `h`.
    fn island(&self, h: usize) -> &[MercPt] {
        let start = if h == 0 { 0 } else { self.island_ends[h - 1] };
        &self.islands[start..self.island_ends[h]]
    }

    /// Appends the fill triangles of the water between the outer ring and the kept islands to
    /// `out`, as `[x, y, blend]` per corner.
    fn append_water(&mut self, out: &mut Vec<f64>) {
        let (xy, pts, starts) = (&mut self.xy, &mut self.blend_pts, &mut self.ring_starts);
        xy.clear();
        pts.clear();
        starts.clear();
        pts.extend_from_slice(&self.outer);
        let mut start = 0;
        for &end in &self.island_ends {
            starts.push(pts.len());
            pts.extend_from_slice(&self.islands[start..end]);
            start = end;
        }
        xy.extend(pts.iter().map(|p| [p.x, p.y]));
        let tris = fill_triangles(xy, starts, &mut self.fill);
        out.extend(tris.iter().flat_map(|t| t.map(|i| pts[i as usize])).flat_map(|p| [p.x, p.y, p.b]));
    }

    /// Appends the fill triangles of kept island `h` (a gravel bar) to `out`, as `[x, y]` per corner.
    fn append_bar(&mut self, h: usize, out: &mut Vec<f64>) {
        let mut xy = std::mem::take(&mut self.xy);
        xy.clear();
        xy.extend(self.island(h).iter().map(|p| [p.x, p.y]));
        out.extend(fill_triangles(&xy, &[], &mut self.fill).iter().flat_map(|t| t.map(|i| xy[i as usize])).flatten());
        self.xy = xy;
    }

    /// Projects the islands of `poly` into the kept islands, each point blended from the outer
    /// ring, and appends the gravel bars' triangles to `bar_tris`.
    fn take_islands(&mut self, poly: &RiverWaterPolygon, min_ny: f64, max_ny: f64, bar_tris: &mut Vec<f64>) {
        self.islands.clear();
        self.island_ends.clear();
        let bucketed = !poly.islands.is_empty() && self.outer.len() > BUCKETED_OUTER;
        if bucketed {
            self.buckets.rebuild(&self.outer, min_ny, max_ny);
        }
        for (ii, isl) in poly.islands.iter().enumerate() {
            let start = self.islands.len();
            if append_mercator(isl, None, &mut self.islands) == 0 {
                continue;
            }
            let (outer, buckets) = (&self.outer, &self.buckets);
            for pt in &mut self.islands[start..] {
                pt.b = bucketed
                    .then(|| buckets.project_blend(outer, pt.x, pt.y))
                    .flatten()
                    .unwrap_or_else(|| project_blend_linear(outer, pt.x, pt.y));
            }
            self.island_ends.push(self.islands.len());
            if poly.island_kinds.get(ii).copied().unwrap_or(RiverIslandKind::Alluvial) == RiverIslandKind::GravelBar {
                self.append_bar(self.island_ends.len() - 1, bar_tris);
            }
        }
    }

    /// Fills water polygon `poly` of river `river_id` into `out` (its buffers reused), leaving
    /// `out.water_tris` empty when it has no water to draw.
    pub(super) fn fill(&mut self, river_id: u32, poly: &RiverWaterPolygon, out: &mut PreTriPoly) {
        out.water_tris.clear();
        out.bar_tris.clear();
        self.outer.clear();
        if append_mercator(&poly.outer_ring, Some(&poly.outer_mouth_blend), &mut self.outer) == 0 {
            return;
        }
        let (mut min_nx, mut min_ny, mut max_nx, mut max_ny) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
        for p in &self.outer {
            (min_nx, min_ny, max_nx, max_ny) = (min_nx.min(p.x), min_ny.min(p.y), max_nx.max(p.x), max_ny.max(p.y));
        }
        self.take_islands(poly, min_ny, max_ny, &mut out.bar_tris);
        if !self.island_ends.is_empty() || !append_station_strip(&self.outer, &mut out.water_tris) {
            self.append_water(&mut out.water_tris);
        }
        (out.river_id, out.mouth_target) = (river_id, poly.mouth_target);
        (out.min_nx, out.min_ny, out.max_nx, out.max_ny) = (min_nx, min_ny, max_nx, max_ny);
    }
}
