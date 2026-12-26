//! Exact earliest neck pinch on a meandering centerline: the first pair of vertices far apart
//! along the channel but closer across the neck than the cutoff distance, found on a grid of
//! the vertices.

use super::terrain_surface::HydroSurface;
use crate::gen::spline::Point2D;

thread_local! {
    /// Per-thread arc-length, cut-distance and vertex-grid buffers of `find_first_neck_pinch`.
    static NECK: std::cell::RefCell<NeckBuffers> = std::cell::RefCell::default();
}

#[derive(Default)]
struct NeckBuffers {
    cum_s: Vec<f64>,
    cut_by_i: Vec<f64>,
    cells: VertexCells,
}

/// The widest neck that pinches off (m).
const MAX_CUT_M: f64 = 1450.0;

/// The shortest arc of channel a pinched-off loop can have (m).
const MIN_LOOP_ARC_M: f64 = 1450.0;

/// Exact lexicographically earliest `(i, j)` (`1 <= i`, `j >= i + min_sep`, `j < n - 1`) with
/// `surf.dist_m(pts[i], pts[j]) < cut_m(i)` around a loop at least 2.55 necks long, whose ends
/// lie within the reach of the widest neck in both longitude and latitude.
pub fn find_first_neck_pinch(
    surf: &HydroSurface<'_>,
    pts: &[Point2D],
    widths: &[f64],
    cutoff_scale: f64,
    min_sep: usize,
    tail_excl_m: f64,
) -> Option<(usize, usize)> {
    let n = pts.len();
    if n < min_sep + 3 {
        return None;
    }
    let mut max_abs_lat = 0.0_f64;
    for p in &pts[1..(n - 1)] {
        max_abs_lat = max_abs_lat.max(p[1].abs());
    }
    let reach_deg = [MAX_CUT_M / surf.m_per_deg_lon(max_abs_lat) + 1e-6, MAX_CUT_M / surf.m_per_deg_lat + 1e-6];

    NECK.with(|cell| {
        let mut buf = cell.take();
        buf.cum_s.clear();
        buf.cum_s.resize(n, 0.0);
        for i in 1..n {
            buf.cum_s[i] = buf.cum_s[i - 1] + surf.dist_m(pts[i - 1], pts[i]);
        }
        buf.cut_by_i.clear();
        buf.cut_by_i.resize(n, 0.0);
        for i in 1..(n - 1) {
            let ds_loc = surf.dist_m(pts[i - 1], pts[i + 1]) * 0.5;
            let base_cut = (widths[i] * cutoff_scale).max(ds_loc * 2.1);
            buf.cut_by_i[i] = base_cut.clamp(460.0, MAX_CUT_M);
        }
        buf.cells.fill(pts, reach_deg);
        let necks = Necks { surf, pts, cum_s: &buf.cum_s, cut_by_i: &buf.cut_by_i, reach_deg, min_sep, tail_excl_m };
        let found = necks.first(&buf.cells);
        cell.replace(buf);
        found
    })
}

/// A centerline with what decides whether two of its vertices are the ends of a neck.
struct Necks<'a> {
    surf: &'a HydroSurface<'a>,
    pts: &'a [Point2D],
    /// Channel length from the first vertex to each vertex (m).
    cum_s: &'a [f64],
    /// The neck width below which the channel cuts through at each vertex (m).
    cut_by_i: &'a [f64],
    reach_deg: [f64; 2],
    min_sep: usize,
    tail_excl_m: f64,
}

impl Necks<'_> {
    /// The earliest neck `(i, j)`.
    fn first(&self, cells: &VertexCells) -> Option<(usize, usize)> {
        let last = self.pts.len() - 1;
        // The first vertex a full least loop below `i`: it only moves downstream as `i` does.
        let mut loop_end = 1;
        (1..last).find_map(|i| {
            while loop_end < last && self.cum_s[loop_end] - self.cum_s[i] < MIN_LOOP_ARC_M {
                loop_end += 1;
            }
            self.first_partner(cells, i, loop_end.max(i + self.min_sep)).map(|j| (i, j))
        })
    }

    /// The lowest `j >= from` that closes a neck with vertex `i`.
    fn first_partner(&self, cells: &VertexCells, i: usize, from: usize) -> Option<usize> {
        let mut first = usize::MAX;
        cells.for_each_row_around(i, |members| {
            for &j in members {
                let j = j as usize;
                if j >= from && j < first && self.is_neck(i, j) {
                    first = j;
                }
            }
        });
        (first != usize::MAX).then_some(first)
    }

    /// Whether the channel cuts through from vertex `i` to the later vertex `j`.
    fn is_neck(&self, i: usize, j: usize) -> bool {
        let (a, b) = (self.pts[i], self.pts[j]);
        if (b[0] - a[0]).abs() > self.reach_deg[0] || (b[1] - a[1]).abs() > self.reach_deg[1] {
            return false;
        }
        let total_s = self.cum_s[self.cum_s.len() - 1];
        if self.tail_excl_m > 0.0 && total_s - self.cum_s[j] < self.tail_excl_m {
            return false;
        }
        // Only pinch off genuine mature horseshoe loops (`arc / neck >= 2.55`), never shallow bends!
        // A loop shorter than the least such arc, or a neck wider in latitude alone than the
        // cut (by a margin far above rounding error), is settled without the neck's length.
        let loop_arc = self.cum_s[j] - self.cum_s[i];
        let cut = self.cut_by_i[i];
        if loop_arc < MIN_LOOP_ARC_M || ((b[1] - a[1]) * self.surf.m_per_deg_lat).abs() > cut * (1.0 + 1e-9) {
            return false;
        }
        let neck_d = self.surf.dist_m(a, b);
        neck_d < cut && loop_arc >= (neck_d * 2.55).max(MIN_LOOP_ARC_M)
    }
}

/// The most cells the vertex grid has along one axis.
const MAX_CELLS_PER_AXIS: usize = 256;

/// The interior vertices of a centerline on a grid whose cells are wider and taller than the
/// reach of a neck (by a margin far above rounding error), so two vertices within that reach of
/// each other in longitude and latitude always lie in the same or in adjacent cells.
#[derive(Default)]
struct VertexCells {
    cols: usize,
    rows: usize,
    /// Each vertex's cell.
    cell_of: Vec<u32>,
    /// `starts[c]..starts[c + 1]` is cell `c`'s part of `members`.
    starts: Vec<u32>,
    /// The vertices cell by cell (row by row), ascending within each cell.
    members: Vec<u32>,
}

impl VertexCells {
    /// Lays the interior vertices of `pts` out on the grid.
    fn fill(&mut self, pts: &[Point2D], reach_deg: [f64; 2]) {
        let interior = 1..(pts.len() - 1);
        let (mut lo, mut hi) = ([f64::INFINITY; 2], [f64::NEG_INFINITY; 2]);
        for p in &pts[interior.clone()] {
            for a in 0..2 {
                lo[a] = lo[a].min(p[a]);
                hi[a] = hi[a].max(p[a]);
            }
        }
        let size = [0, 1].map(|a| (reach_deg[a] * (1.0 + 1e-6)).max((hi[a] - lo[a]) / MAX_CELLS_PER_AXIS as f64));
        let along = |a: usize, v: f64| (((v - lo[a]) / size[a]) as usize).min(MAX_CELLS_PER_AXIS - 1);
        self.cols = along(0, hi[0]) + 1;
        self.rows = along(1, hi[1]) + 1;
        let cols = self.cols;
        self.cell_of.clear();
        self.cell_of.resize(pts.len(), 0);
        // Counted two places on, so that placing the vertices leaves each cell's start in place.
        self.starts.clear();
        self.starts.resize(self.cols * self.rows + 2, 0);
        for i in interior.clone() {
            let c = along(1, pts[i][1]).min(self.rows - 1) * cols + along(0, pts[i][0]).min(cols - 1);
            self.cell_of[i] = c as u32;
            self.starts[c + 2] += 1;
        }
        for c in 2..self.starts.len() {
            self.starts[c] += self.starts[c - 1];
        }
        self.members.clear();
        self.members.resize(interior.len(), 0);
        for i in interior {
            let slot = &mut self.starts[self.cell_of[i] as usize + 1];
            self.members[*slot as usize] = i as u32;
            *slot += 1;
        }
    }

    /// Calls `visit` with the vertices of vertex `i`'s cell and of the cells next to it, one
    /// row of up to three cells at a time.
    fn for_each_row_around(&self, i: usize, mut visit: impl FnMut(&[u32])) {
        let c = self.cell_of[i] as usize;
        let (col, row) = (c % self.cols, c / self.cols);
        let (west, east) = (col.saturating_sub(1), (col + 1).min(self.cols - 1));
        for r in row.saturating_sub(1)..=(row + 1).min(self.rows - 1) {
            let (from, to) = (self.starts[r * self.cols + west], self.starts[r * self.cols + east + 1]);
            visit(&self.members[from as usize..to as usize]);
        }
    }
}
