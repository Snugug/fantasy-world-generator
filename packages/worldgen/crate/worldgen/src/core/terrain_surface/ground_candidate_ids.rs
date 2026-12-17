//! Every cell's ground candidates kept as cell ids by ascending slack (4 bytes a candidate instead
//! of a 32-byte `GroundCand`), built a block of `BLOCK` consecutive cells at a time on first use, so
//! sampling the whole map costs one allocation per block rather than one per cell.

use super::ground_candidate_build::{build_ground_candidates_into, GroundInputs};
use super::ground_candidates_of::GroundCandidates;
use std::sync::OnceLock;

/// Cells per block.
const BLOCK: usize = 16;

/// The candidate ids of the cells of one block, cell after cell.
struct IdBlock {
    /// Where the ids of each cell of the block end in `ids`.
    ends: [u32; BLOCK],
    land_modes: [u8; BLOCK],
    ids: Box<[u32]>,
}

/// Buffers a caller lends to block building.
#[derive(Default)]
pub struct IdBuildScratch {
    ring_cells: Vec<u32>,
    cands: Option<GroundCandidates>,
    ids: Vec<u32>,
}

/// One lazily built `IdBlock` slot per `BLOCK` cells (thread-safe via `OnceLock`).
pub struct GroundCandidateIds {
    cell_count: usize,
    blocks: Vec<OnceLock<IdBlock>>,
}

impl GroundCandidateIds {
    pub fn new(cell_count: usize) -> Self {
        Self { cell_count, blocks: (0..cell_count.div_ceil(BLOCK)).map(|_| OnceLock::new()).collect() }
    }

    /// The candidate ids of `cell` by ascending slack, and its land mode; builds its block on first
    /// use with `scratch`.
    #[inline]
    pub fn of(&self, inputs: GroundInputs<'_>, cell: usize, scratch: &mut IdBuildScratch) -> (&[u32], u8) {
        let block = self.blocks[cell / BLOCK].get_or_init(|| self.build_block(inputs, cell / BLOCK, scratch));
        let i = cell % BLOCK;
        let start = if i == 0 { 0 } else { block.ends[i - 1] as usize };
        (&block.ids[start..block.ends[i] as usize], block.land_modes[i])
    }

    fn build_block(&self, inputs: GroundInputs<'_>, b: usize, scratch: &mut IdBuildScratch) -> IdBlock {
        let IdBuildScratch { ring_cells, cands, ids } = scratch;
        let cands = cands.get_or_insert_with(|| GroundCandidates { entries: Vec::new(), land_mode: 0 });
        let mut ends = [0u32; BLOCK];
        let mut land_modes = [0u8; BLOCK];
        ids.clear();
        let first = b * BLOCK;
        for (i, cell) in (first..(first + BLOCK).min(self.cell_count)).enumerate() {
            build_ground_candidates_into(inputs, cell as u32, ring_cells, cands);
            ids.extend(cands.entries.iter().map(|c| c.id));
            ends[i] = ids.len() as u32;
            land_modes[i] = cands.land_mode;
        }
        IdBlock { ends, land_modes, ids: ids.as_slice().into() }
    }
}
