//! The storage behind the river grid: every registered segment chained per bucket, the frame
//! that places the buckets on the map, and the record a reading view keeps of the buckets it read.

use super::river_grid::RiverSegmentRef;
use crate::gen::spline::Point2D;
use std::sync::atomic::{AtomicU64, Ordering};

/// Every registered segment, chained per grid bucket.
pub(super) struct SegmentStore {
    pub(super) has_any: bool,
    /// Each bucket's segments, oldest first, as a chain through `segs`: one growing arena for the
    /// whole map, so inserting a river allocates nothing per bucket it touches.
    pub(super) heads: Vec<u32>,
    pub(super) tails: Vec<u32>,
    pub(super) segs: Vec<RiverSegmentRef>,
    pub(super) next: Vec<u32>,
    /// The current write window, and for each bucket the window it was last written in.
    pub(super) window: u32,
    pub(super) written_in: Vec<u32>,
}

impl SegmentStore {
    /// An empty store over `buckets` buckets.
    pub(super) fn new(buckets: usize) -> Self {
        SegmentStore {
            has_any: false,
            heads: vec![NONE; buckets],
            tails: vec![NONE; buckets],
            segs: Vec::new(),
            next: Vec::new(),
            window: 0,
            written_in: vec![0; buckets],
        }
    }

    /// Forgets every segment and write window, keeping the storage.
    pub(super) fn clear(&mut self) {
        self.has_any = false;
        self.heads.fill(NONE);
        self.tails.fill(NONE);
        self.segs.clear();
        self.next.clear();
        self.window = 0;
        self.written_in.fill(0);
    }

    /// Appends `sref` to bucket `b`'s chain.
    #[inline]
    pub(super) fn push(&mut self, b: usize, sref: RiverSegmentRef) {
        let i = self.segs.len() as u32;
        self.segs.push(sref);
        self.next.push(NONE);
        match self.tails[b] {
            NONE => self.heads[b] = i,
            t => self.next[t as usize] = i,
        }
        self.tails[b] = i;
        self.written_in[b] = self.window;
    }
}

/// The buckets one view of the grid has read: every query marks each bucket it looks into.
pub(super) struct BucketReads {
    words: Vec<AtomicU64>,
}

impl BucketReads {
    /// No bucket read yet, of `buckets`.
    pub(super) fn new(buckets: usize) -> Self {
        BucketReads { words: (0..buckets.div_ceil(64)).map(|_| AtomicU64::new(0)).collect() }
    }

    /// The buckets read, a bit each.
    pub(super) fn into_words(self) -> Vec<u64> {
        self.words.into_iter().map(AtomicU64::into_inner).collect()
    }

    /// Records that bucket `b` was read.
    #[inline]
    pub(super) fn mark(&self, b: usize) {
        let (word, bit) = (&self.words[b >> 6], 1u64 << (b & 63));
        if word.load(Ordering::Relaxed) & bit == 0 {
            word.fetch_or(bit, Ordering::Relaxed);
        }
    }
}

/// Where the grid's buckets lie on the map.
#[derive(Clone, Copy)]
pub(super) struct GridFrame {
    pub(super) min_lon: f64,
    pub(super) min_lat: f64,
    pub(super) inv_dx: f64,
    pub(super) inv_dy: f64,
    pub(super) cols: usize,
    pub(super) rows: usize,
}

impl GridFrame {
    /// The bucket columns and rows `(x0, x1, y0, y1)` spanned by the box around `a` and `b`.
    #[inline]
    pub(super) fn cell_range(&self, a: Point2D, b: Point2D) -> (usize, usize, usize, usize) {
        let x0 = ((a[0].min(b[0]) - self.min_lon) * self.inv_dx).floor().clamp(0.0, (self.cols - 1) as f64) as usize;
        let x1 = ((a[0].max(b[0]) - self.min_lon) * self.inv_dx).floor().clamp(0.0, (self.cols - 1) as f64) as usize;
        let y0 = ((a[1].min(b[1]) - self.min_lat) * self.inv_dy).floor().clamp(0.0, (self.rows - 1) as f64) as usize;
        let y1 = ((a[1].max(b[1]) - self.min_lat) * self.inv_dy).floor().clamp(0.0, (self.rows - 1) as f64) as usize;
        (x0, x1, y0, y1)
    }
}

/// The end of a bucket's chain.
pub(super) const NONE: u32 = u32::MAX;

/// The segments registered in one bucket, oldest first.
pub(super) struct Bucket<'g> {
    pub(super) store: &'g SegmentStore,
    pub(super) at: u32,
}

impl Iterator for Bucket<'_> {
    type Item = RiverSegmentRef;

    #[inline]
    fn next(&mut self) -> Option<RiverSegmentRef> {
        if self.at == NONE {
            return None;
        }
        let i = self.at as usize;
        self.at = self.store.next[i];
        Some(self.store.segs[i])
    }
}
