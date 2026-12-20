//! Lightweight 32×32 uniform CSR spatial grid over normalized Mercator `[0, 1]²`.
//!
//! Each item with a normalized Mercator AABB `[min_nx, min_ny, max_nx, max_ny]` is stored in every
//! cell its box touches. Queries visit every intersecting item at most once with zero heap
//! allocations via the `first_cell` deduplication invariant.

pub const MERC_GRID_DIM: usize = 32;
const MERC_GRID_CELLS: usize = MERC_GRID_DIM * MERC_GRID_DIM;

/// Immutable 32×32 CSR spatial index over `[0, 1]²` normalized Mercator coordinates.
#[derive(Clone, Debug)]
pub struct MercatorCsrGrid {
    offsets: Vec<u32>,
    items: Vec<u32>,
    first_cell: Vec<[u8; 2]>,
}

impl Default for MercatorCsrGrid {
    fn default() -> Self {
        Self { offsets: vec![0; MERC_GRID_CELLS + 1], items: Vec::new(), first_cell: Vec::new() }
    }
}

#[inline]
fn clamp_cell(v: f64) -> usize {
    ((v * MERC_GRID_DIM as f64).floor() as isize).clamp(0, (MERC_GRID_DIM - 1) as isize) as usize
}

#[inline]
fn box_cells(b: [f64; 4]) -> ([usize; 2], [usize; 2]) {
    ([clamp_cell(b[0]), clamp_cell(b[1])], [clamp_cell(b[2]), clamp_cell(b[3])])
}

impl MercatorCsrGrid {
    /// Builds a 32×32 CSR grid from `len` items whose normalized Mercator AABBs `[min_nx, min_ny,
    /// max_nx, max_ny]` are supplied by `bbox_of(idx)`.
    pub fn build(len: usize, mut bbox_of: impl FnMut(usize) -> [f64; 4]) -> Self {
        let mut ranges: Vec<([usize; 2], [usize; 2])> = Vec::with_capacity(len);
        let mut first_cell = Vec::with_capacity(len);
        let mut offsets = vec![0u32; MERC_GRID_CELLS + 1];
        for i in 0..len {
            let (lo, hi) = box_cells(bbox_of(i));
            first_cell.push([lo[0] as u8, lo[1] as u8]);
            for gy in lo[1]..=hi[1] {
                let row = gy * MERC_GRID_DIM;
                for gx in lo[0]..=hi[0] {
                    offsets[row + gx + 1] += 1;
                }
            }
            ranges.push((lo, hi));
        }
        for c in 0..MERC_GRID_CELLS {
            offsets[c + 1] += offsets[c];
        }
        let mut cursor = offsets[..MERC_GRID_CELLS].to_vec();
        let mut items = vec![0u32; offsets[MERC_GRID_CELLS] as usize];
        for (i, &(lo, hi)) in ranges.iter().enumerate() {
            for gy in lo[1]..=hi[1] {
                let row = gy * MERC_GRID_DIM;
                for gx in lo[0]..=hi[0] {
                    let slot = row + gx;
                    items[cursor[slot] as usize] = i as u32;
                    cursor[slot] += 1;
                }
            }
        }
        Self { offsets, items, first_cell }
    }

    /// Visits every item whose cell range intersects `[lo, hi]` (`[min_nx, min_ny]..[max_nx, max_ny]`)
    /// exactly once, with zero allocations.
    #[inline]
    pub fn for_each_in_box(&self, lo: [f64; 2], hi: [f64; 2], mut f: impl FnMut(u32)) {
        if self.items.is_empty() || hi[0] < 0.0 || hi[1] < 0.0 || lo[0] > 1.0 || lo[1] > 1.0 {
            return;
        }
        let (q_lo, q_hi) = box_cells([lo[0], lo[1], hi[0], hi[1]]);
        for gy in q_lo[1]..=q_hi[1] {
            let row = gy * MERC_GRID_DIM;
            for gx in q_lo[0]..=q_hi[0] {
                let c = row + gx;
                let s = self.offsets[c] as usize;
                let e = self.offsets[c + 1] as usize;
                for &idx in &self.items[s..e] {
                    let [fx, fy] = self.first_cell[idx as usize];
                    if gx == (fx as usize).max(q_lo[0]) && gy == (fy as usize).max(q_lo[1]) {
                        f(idx);
                    }
                }
            }
        }
    }

    /// Collects all unique item indices overlapping `[lo, hi]` into `out` in ascending index order
    /// (preserving original draw order deterministically).
    pub fn collect_sorted(&self, lo: [f64; 2], hi: [f64; 2], out: &mut Vec<u32>) {
        out.clear();
        self.for_each_in_box(lo, hi, |idx| out.push(idx));
        if out.len() > 1 {
            out.sort_unstable();
        }
    }
}
