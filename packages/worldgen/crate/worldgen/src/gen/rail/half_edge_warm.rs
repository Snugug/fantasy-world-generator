//! The ground around a step no plan has read, read with it across Rayon threads: a search that
//! needs one unread step soon needs those around it.

use super::dry_land::is_dry_land_cell;
use super::half_edge_metrics::ICE_BIOME_IDX;
use super::half_edge_metrics_par::{eval_undirected_edge, keep_evaluated, PrewarmedEdge};
use super::step_ground::HalfEdgeMetrics;
use rayon::prelude::*;

/// How far (in cells) around a step first asked for the unread steps are read with it.
const WARM_HOPS: u32 = 4;

/// Fewest unread steps worth sharing out over the thread pool.
const WARM_SHARED_FROM: usize = 24;

/// The cells a warm-up has reached and the steps it reads, kept between warm-ups.
#[derive(Default)]
pub struct WarmScratch {
    /// The warm-up that last reached each cell.
    stamp: Vec<u32>,
    round: u32,
    reached: Vec<u32>,
    pairs: Vec<(u32, u32, u32, u32)>,
}

impl WarmScratch {
    /// Starts a warm-up over `cells` cells: nothing reached yet.
    fn start(&mut self, cells: usize) {
        if self.stamp.len() != cells || self.round == u32::MAX {
            self.stamp.clear();
            self.stamp.resize(cells, 0);
            self.round = 0;
        }
        self.round += 1;
        self.reached.clear();
        self.pairs.clear();
    }
}

impl HalfEdgeMetrics<'_> {
    /// Reads, into the kept ground, every unread step between two dry cells within [`WARM_HOPS`]
    /// cells of half-edge `h`'s origin, over the thread pool where there are enough of them. A
    /// search that needs one unread step soon needs those around it; each is read from the world
    /// alone, so reading them together changes nothing but when.
    pub(super) fn warm_around(&mut self, h: usize) {
        if !self.open_cell(self.state.mesh.cell_neighbor_ids[h]) {
            return;
        }
        let mut scratch = std::mem::take(&mut self.warm);
        self.reach_dry_cells(&mut scratch, self.origin[h]);
        self.unread_pairs(&mut scratch);
        let pairs = scratch.pairs.as_slice();
        let (state, tg, lake_idx, river_idx, river_threshold) = (self.state, self.tg, &*self.lake_idx, &*self.river_idx, self.river_threshold);
        // The ground is made ready before the threads share it.
        let _ = tg.get(state);
        let eval = |&p: &(u32, u32, u32, u32)| eval_undirected_edge(state, tg, lake_idx, river_idx, river_threshold, p);
        let evaluated: Vec<PrewarmedEdge> =
            if pairs.len() >= WARM_SHARED_FROM { pairs.par_iter().map(eval).collect() } else { pairs.iter().map(eval).collect() };
        keep_evaluated(&mut self.ground.borrow_mut(), evaluated, state.mesh.cell_count as u64);
        self.warm = scratch;
    }

    /// Whether cell `c` is dry land off the ice.
    fn open_cell(&self, c: u32) -> bool {
        is_dry_land_cell(self.state, c) && self.state.cells.biome_id[c as usize] as i32 != *ICE_BIOME_IDX
    }

    /// The dry cells off the ice within [`WARM_HOPS`] cells of `from` (by dry cells), into `scratch.reached`.
    fn reach_dry_cells(&self, scratch: &mut WarmScratch, from: u32) {
        let mesh = &self.state.mesh;
        let open = |c: u32| self.open_cell(c);
        scratch.start(mesh.cell_count as usize);
        if !open(from) {
            return;
        }
        scratch.stamp[from as usize] = scratch.round;
        scratch.reached.push(from);
        let mut ring_start = 0;
        for _hop in 0..WARM_HOPS {
            let ring_end = scratch.reached.len();
            for i in ring_start..ring_end {
                let u = scratch.reached[i] as usize;
                for he in mesh.cell_neighbor_offsets[u] as usize..mesh.cell_neighbor_offsets[u + 1] as usize {
                    let v = mesh.cell_neighbor_ids[he];
                    if scratch.stamp[v as usize] != scratch.round && open(v) {
                        scratch.stamp[v as usize] = scratch.round;
                        scratch.reached.push(v);
                    }
                }
            }
            ring_start = ring_end;
        }
    }

    /// The steps between two reached cells not read either way yet, each once (from its lower
    /// cell), into `scratch.pairs`.
    fn unread_pairs(&self, scratch: &mut WarmScratch) {
        let mesh = &self.state.mesh;
        let kept = self.ground.borrow();
        for &u in &scratch.reached {
            for he_uv in mesh.cell_neighbor_offsets[u as usize] as usize..mesh.cell_neighbor_offsets[u as usize + 1] as usize {
                let v = mesh.cell_neighbor_ids[he_uv];
                if v <= u || scratch.stamp[v as usize] != scratch.round {
                    continue;
                }
                let (v0, v1) = (mesh.cell_neighbor_offsets[v as usize] as usize, mesh.cell_neighbor_offsets[v as usize + 1] as usize);
                let Some(off) = mesh.cell_neighbor_ids[v0..v1].iter().position(|&nb| nb == u) else { continue };
                if kept.stage[he_uv] == 0 || kept.stage[v0 + off] == 0 {
                    scratch.pairs.push((he_uv as u32, (v0 + off) as u32, u, v));
                }
            }
        }
    }
}
