//! Every cell's ground candidates kept as cell ids by ascending slack (4 bytes a candidate instead
//! of a 32-byte `GroundCand`), built a block of `BLOCK` consecutive cells at a time on first use, so
//! sampling the whole map costs one allocation per block rather than one per cell.

use super::ground_candidate_build::{append_ground_candidate_ids, GroundInputs};
use rayon::prelude::*;
use std::sync::OnceLock;

/// Cells per block.
const BLOCK: usize = 16;

/// Blocks one parallel task of `build_wanted` builds in a row.
const BLOCKS_PER_RUN: usize = 64;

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
    keys: Vec<u64>,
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

    /// Builds, in one parallel pass, every block not built yet that holds a cell `wanted` picks.
    pub fn build_wanted(&self, inputs: GroundInputs<'_>, wanted: impl Fn(usize) -> bool + Sync) {
        let missing: Vec<usize> = (0..self.blocks.len())
            .filter(|&b| self.blocks[b].get().is_none() && (b * BLOCK..((b + 1) * BLOCK).min(self.cell_count)).any(&wanted))
            .collect();
        // One scratch per run of blocks, not per Rayon task: building allocates per run only.
        missing.par_chunks(BLOCKS_PER_RUN).for_each(|run| {
            let mut scratch = IdBuildScratch::default();
            for &b in run {
                self.blocks[b].get_or_init(|| self.build_block(inputs, b, &mut scratch));
            }
        });
    }

    fn build_block(&self, inputs: GroundInputs<'_>, b: usize, scratch: &mut IdBuildScratch) -> IdBlock {
        let IdBuildScratch { ring_cells, keys, ids } = scratch;
        let mut ends = [0u32; BLOCK];
        let mut land_modes = [0u8; BLOCK];
        ids.clear();
        let first = b * BLOCK;
        for (i, cell) in (first..(first + BLOCK).min(self.cell_count)).enumerate() {
            land_modes[i] = append_ground_candidate_ids(inputs, cell as u32, ring_cells, keys, ids);
            ends[i] = ids.len() as u32;
        }
        IdBlock { ends, land_modes, ids: ids.as_slice().into() }
    }
}
