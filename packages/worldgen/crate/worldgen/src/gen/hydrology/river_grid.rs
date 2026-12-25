//! Fast uniform spatial grid for river polylines: neck-cutoff detection, confluence vertex lookup,
//! and cross-river intersection checks.

pub use super::oxbows_and_pruning::{
    excise_neck_cutoffs, prune_local_self_crossings, relax_sharp_bends, ExcisedOxbow,
};
use super::terrain_surface::{closest_point_on_segment, segments_cross, HydroSurface};
use crate::core::GeoBounds;
use crate::gen::spline::Point2D;
use super::river_segment_store::{Bucket, BucketReads, GridFrame, SegmentStore};
use std::sync::Arc;

#[derive(Clone, Copy, Debug)]
pub struct RiverSegmentRef {
    pub river_idx: usize,
    pub seg_idx: usize,
    pub is_main_stem: bool,
    pub p0: Point2D,
    pub p1: Point2D,
}


/// The registered river segments of a map. Views made by `reading_view` share the segments and
/// record the buckets their queries read, so the owner can tell whether what a view saw has
/// changed since (`none_written_since`).
pub struct RiverSpatialGrid {
    frame: GridFrame,
    store: Arc<SegmentStore>,
    reads: Option<BucketReads>,
}


impl RiverSpatialGrid {
    pub fn new(bounds: &GeoBounds, cols: usize, rows: usize) -> Self {
        let cols = cols.max(8);
        let rows = rows.max(8);
        let span_lon = (bounds.max_lon - bounds.min_lon).max(1e-4);
        let span_lat = (bounds.max_lat - bounds.min_lat).max(1e-4);
        let store = SegmentStore::new(cols * rows);
        let frame = GridFrame {
            min_lon: bounds.min_lon,
            min_lat: bounds.min_lat,
            inv_dx: cols as f64 / span_lon,
            inv_dy: rows as f64 / span_lat,
            cols,
            rows,
        };
        Self { frame, store: Arc::new(store), reads: None }
    }

    /// The segments, for writing. Views are short-lived readers: none may be alive.
    fn store_mut(&mut self) -> &mut SegmentStore {
        Arc::get_mut(&mut self.store).expect("no view of the river grid outlives the queries it was made for")
    }

    /// Empties the grid, keeping its storage for the rivers inserted next.
    pub fn clear(&mut self) {
        self.store_mut().clear();
    }

    /// A view of the same segments that records every bucket its queries read.
    pub fn reading_view(&self) -> RiverSpatialGrid {
        let reads = Some(BucketReads::new(self.store.heads.len()));
        RiverSpatialGrid { frame: self.frame, store: Arc::clone(&self.store), reads }
    }

    /// Ends a reading view, giving the buckets it read (empty for the grid itself).
    pub fn into_read_buckets(self) -> Vec<u64> {
        self.reads.map(BucketReads::into_words).unwrap_or_default()
    }

    /// Opens a new write window and returns it: segments inserted from now on are written in
    /// this window or a later one.
    pub fn begin_write_window(&mut self) -> u32 {
        let store = self.store_mut();
        store.window += 1;
        store.window
    }

    /// True if no bucket of `read_buckets` (from `into_read_buckets`) has had a segment inserted
    /// in `window` or later: every query that view made before `window` opened, or while nothing
    /// had yet been inserted in it, would give the same answer now.
    pub fn none_written_since(&self, read_buckets: &[u64], window: u32) -> bool {
        read_buckets.iter().enumerate().all(|(w, &word)| {
            let mut bits = word;
            while bits != 0 {
                if self.store.written_in[w * 64 + bits.trailing_zeros() as usize] >= window {
                    return false;
                }
                bits &= bits - 1;
            }
            true
        })
    }

    #[inline]
    fn bucket(&self, b: usize) -> Bucket<'_> {
        if let Some(reads) = &self.reads {
            reads.mark(b);
        }
        Bucket { store: &self.store, at: self.store.heads[b] }
    }

    #[inline]
    fn cell_range(&self, a: Point2D, b: Point2D) -> (usize, usize, usize, usize) {
        self.frame.cell_range(a, b)
    }

    pub fn insert_polyline(&mut self, river_idx: usize, pts: &[Point2D]) {
        self.insert_polyline_tagged(river_idx, pts, true);
    }

    pub fn insert_channel_polyline(&mut self, river_idx: usize, pts: &[Point2D]) {
        self.insert_polyline_tagged(river_idx, pts, false);
    }

    fn insert_polyline_tagged(&mut self, river_idx: usize, pts: &[Point2D], is_main_stem: bool) {
        let frame = self.frame;
        let store = self.store_mut();
        if pts.len() >= 2 {
            store.has_any = true;
        }
        for i in 0..pts.len().saturating_sub(1) {
            let p0 = pts[i];
            let p1 = pts[i + 1];
            let sref = RiverSegmentRef { river_idx, seg_idx: i, is_main_stem, p0, p1 };
            let (x0, x1, y0, y1) = frame.cell_range(p0, p1);
            for gy in y0..=y1 {
                for gx in x0..=x1 {
                    store.push(gy * frame.cols + gx, sref);
                }
            }
        }
    }

    /// Finds the nearest already-registered parent main-stem segment/vertex to `target` within `max_dist_m`.
    pub fn find_nearest_parent(
        &self,
        surf: &HydroSurface<'_>,
        target: Point2D,
        max_dist_m: f64,
    ) -> Option<(usize, usize, Point2D, f64)> {
        let d_lon = max_dist_m / surf.m_per_deg_lon(target[1]);
        let d_lat = max_dist_m / surf.m_per_deg_lat;
        let (x0, x1, y0, y1) = self.cell_range([target[0] - d_lon, target[1] - d_lat], [target[0] + d_lon, target[1] + d_lat]);
        let mut best: Option<(usize, usize, Point2D, f64)> = None;
        for gy in y0..=y1 {
            for gx in x0..=x1 {
                for seg in self.bucket(gy * self.frame.cols + gx) {
                    if !seg.is_main_stem {
                        continue;
                    }
                    let pt = closest_point_on_segment(target, seg.p0, seg.p1);
                    let d = surf.dist_m(target, pt);
                    if d <= max_dist_m && best.is_none_or(|(_, _, _, bd)| d < bd) {
                        let d0 = surf.dist_m(target, seg.p0);
                        let d1 = surf.dist_m(target, seg.p1);
                        let v_idx = if d0 <= d1 { seg.seg_idx } else { seg.seg_idx + 1 };
                        let snap = if d0 <= d1 { seg.p0 } else { seg.p1 };
                        best = Some((seg.river_idx, v_idx, snap, d));
                    }
                }
            }
        }
        best
    }

    /// True if segment `a -> b` crosses any registered river (ignoring ONLY the exact 2 main-stem
    /// segments incident to `(ignore_river, ignore_v)` so a tributary terminates cleanly on its
    /// confluence vertex without crossing nearby parent segments; `ignore_v == usize::MAX` ignores
    /// all segments of `ignore_river`).
    pub fn crosses_any_river(&self, a: Point2D, b: Point2D, ignore_river: Option<usize>, ignore_v: usize) -> bool {
        let (x0, x1, y0, y1) = self.cell_range(a, b);
        for gy in y0..=y1 {
            for gx in x0..=x1 {
                for seg in self.bucket(gy * self.frame.cols + gx) {
                    if ignore_river == Some(seg.river_idx) {
                        if ignore_v == usize::MAX
                            || (seg.is_main_stem && (seg.seg_idx == ignore_v || seg.seg_idx + 1 == ignore_v))
                        {
                            continue;
                        }
                    }
                    if segments_cross(a, b, seg.p0, seg.p1) {
                        return true;
                    }
                }
            }
        }
        false
    }

    /// Scans polyline `pts` from upstream to downstream for the earliest segment crossing ANY
    /// already-registered river. Returns `(seg_idx, hit_river_idx, hit_vertex_idx, is_main_stem)`.
    pub fn find_first_crossing(&self, pts: &[Point2D]) -> Option<(usize, usize, usize, bool)> {
        self.find_first_crossing_except(pts, None, 0)
    }

    /// Scans polyline `pts` from upstream to downstream for the earliest crossing with any segment
    /// (excluding ONLY the 2 main-stem segments incident to `(ignore_river, ignore_v)` on the
    /// terminal segment of `pts`, or all of `ignore_river` when `ignore_v == usize::MAX`).
    pub fn find_first_crossing_except(
        &self,
        pts: &[Point2D],
        ignore_river: Option<usize>,
        ignore_v: usize,
    ) -> Option<(usize, usize, usize, bool)> {
        let last_seg = pts.len().saturating_sub(2);
        for i in 0..pts.len().saturating_sub(1) {
            let a = pts[i];
            let b = pts[i + 1];
            let (x0, x1, y0, y1) = self.cell_range(a, b);
            for gy in y0..=y1 {
                for gx in x0..=x1 {
                    for seg in self.bucket(gy * self.frame.cols + gx) {
                        if ignore_river == Some(seg.river_idx) {
                            if ignore_v == usize::MAX
                                || (i == last_seg
                                    && seg.is_main_stem
                                    && (seg.seg_idx == ignore_v || seg.seg_idx + 1 == ignore_v))
                            {
                                continue;
                            }
                        }
                        if segments_cross(a, b, seg.p0, seg.p1) {
                            return Some((i, seg.river_idx, seg.seg_idx + 1, seg.is_main_stem));
                        }
                    }
                }
            }
        }
        None
    }

    /// Exact minimum point-to-segment distance from `p` to ANY registered river/channel segment
    /// within `max_dist_m` (returns `f64::INFINITY` if none within `max_dist_m`).
    pub fn min_dist_to_any_segment(&self, surf: &HydroSurface<'_>, p: Point2D, max_dist_m: f64) -> f64 {
        let m_lon = surf.m_per_deg_lon(p[1]);
        let m_lat = surf.m_per_deg_lat;
        let d_lon = (max_dist_m / m_lon) * 1.05;
        let d_lat = (max_dist_m / m_lat) * 1.05;
        let (x0, x1, y0, y1) = self.cell_range([p[0] - d_lon, p[1] - d_lat], [p[0] + d_lon, p[1] + d_lat]);
        let mut best = f64::INFINITY;
        let mut bound_sq = (max_dist_m * 1.05) * (max_dist_m * 1.05);
        for gy in y0..=y1 {
            for gx in x0..=x1 {
                for seg in self.bucket(gy * self.frame.cols + gx) {
                    // Cheap bbox reject in degrees before closest-point math.
                    let smin_x = seg.p0[0].min(seg.p1[0]);
                    let smax_x = seg.p0[0].max(seg.p1[0]);
                    if p[0] + d_lon < smin_x || p[0] - d_lon > smax_x {
                        continue;
                    }
                    let smin_y = seg.p0[1].min(seg.p1[1]);
                    let smax_y = seg.p0[1].max(seg.p1[1]);
                    if p[1] + d_lat < smin_y || p[1] - d_lat > smax_y {
                        continue;
                    }
                    let q = closest_point_on_segment(p, seg.p0, seg.p1);
                    let dx = (q[0] - p[0]) * m_lon;
                    let dy = (q[1] - p[1]) * m_lat;
                    if dx * dx + dy * dy > bound_sq {
                        continue;
                    }
                    let d = surf.dist_m(p, q);
                    if d < best {
                        best = d;
                        let b = d * 1.05;
                        bound_sq = b * b;
                    }
                }
            }
        }
        if best <= max_dist_m { best } else { f64::INFINITY }
    }

    /// True if point `p` comes within `min_dist_m` of any OTHER registered river.
    pub fn too_close_to_other_river(&self, surf: &HydroSurface<'_>, p: Point2D, min_dist_m: f64) -> bool {
        self.too_close_to_other_river_except(surf, p, min_dist_m, None)
    }

    /// True if point `p` comes within `min_dist_m` of any registered river other than `ignore_river`.
    pub fn too_close_to_other_river_except(
        &self,
        surf: &HydroSurface<'_>,
        p: Point2D,
        min_dist_m: f64,
        ignore_river: Option<usize>,
    ) -> bool {
        // A reading view goes on to read the (empty) buckets, so that what it read is on record.
        if !self.store.has_any && self.reads.is_none() {
            return false;
        }
        let m_lon = surf.m_per_deg_lon(p[1]);
        let m_lat = surf.m_per_deg_lat;
        let d_lon = (min_dist_m / m_lon) * 1.05;
        let d_lat = (min_dist_m / m_lat) * 1.05;
        let upper_sq = (min_dist_m * 1.05) * (min_dist_m * 1.05);
        let lower_sq = (min_dist_m * 0.95) * (min_dist_m * 0.95);
        let (x0, x1, y0, y1) = self.cell_range([p[0] - d_lon, p[1] - d_lat], [p[0] + d_lon, p[1] + d_lat]);
        for gy in y0..=y1 {
            for gx in x0..=x1 {
                for seg in self.bucket(gy * self.frame.cols + gx) {
                    if ignore_river == Some(seg.river_idx) {
                        continue;
                    }
                    let smin_x = seg.p0[0].min(seg.p1[0]);
                    let smax_x = seg.p0[0].max(seg.p1[0]);
                    if p[0] + d_lon < smin_x || p[0] - d_lon > smax_x {
                        continue;
                    }
                    let smin_y = seg.p0[1].min(seg.p1[1]);
                    let smax_y = seg.p0[1].max(seg.p1[1]);
                    if p[1] + d_lat < smin_y || p[1] - d_lat > smax_y {
                        continue;
                    }
                    let pt = closest_point_on_segment(p, seg.p0, seg.p1);
                    let dx = (pt[0] - p[0]) * m_lon;
                    let dy = (pt[1] - p[1]) * m_lat;
                    let d2 = dx * dx + dy * dy;
                    if d2 < lower_sq {
                        return true;
                    }
                    if d2 <= upper_sq && surf.dist_m(p, pt) < min_dist_m {
                        return true;
                    }
                }
            }
        }
        false
    }
}
