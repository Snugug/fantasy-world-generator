//! The final living, subsumed and extinct cultures, and the nearest-living-culture fallback that
//! leaves every unpinned dry cell with a living culture.
//! (Port of the last part of packages/generator/src/cultures/final-subsumed.ts.)

use super::culture_stage_setup::CultureStage;
use super::plan_peoples::PeoplesPlan;
use crate::core::{is_living_culture, CultureStatus, WorldState, PIN_CULTURE};
use crate::gen::min_heap::MinHeap;
use rustc_hash::{FxHashMap, FxHashSet};

/// The cultures in their final order (arena indices), and the living ones' ids and adjacency.
pub struct FinalCultures {
    pub all_cultures: Vec<usize>,
    pub final_extinct: Vec<usize>,
    pub final_living: Vec<usize>,
    pub final_subsumed: Vec<usize>,
    pub living_adj: FxHashMap<u32, FxHashSet<u32>>,
    pub living_id_set: FxHashSet<u32>,
}

/// Separate final living, subsumed, and extinct cultures (living-first ordering!)
pub fn sort_final_cultures(state: &mut WorldState, pc: &CultureStage, ac: &PeoplesPlan) -> FinalCultures {
    let arena = &ac.arena;
    let final_living: Vec<usize> = ac.living_cultures.iter().copied().filter(|&i| is_living_culture(&arena[i])).collect();
    let mut final_subsumed: Vec<usize> =
        ac.living_cultures.iter().copied().filter(|&i| arena[i].status == Some(CultureStatus::Subsumed)).collect();
    final_subsumed.extend(ac.pinned_non_living.iter().copied().filter(|&i| arena[i].status == Some(CultureStatus::Subsumed)));
    let mut final_extinct: Vec<usize> =
        ac.pinned_non_living.iter().copied().filter(|&i| arena[i].status == Some(CultureStatus::Extinct)).collect();
    final_extinct.extend(ac.extinct_cultures.iter().copied());
    let living_id_set: FxHashSet<u32> = final_living.iter().map(|&i| arena[i].id).collect();
    // 4. Nearest-living-culture fallback so 100% of unpinned dry-land cells carry a living culture
    let has_unclaimed_dry_land = clear_non_living_claims(state, pc, &living_id_set);
    if has_unclaimed_dry_land && !final_living.is_empty() {
        let fallback_id = arena[final_living[0]].id as u16;
        let mut fill = FallbackFill::from_living_land(state, pc, ac, &living_id_set, fallback_id);
        fill.run(state, pc, ac);
    }
    let mut all_cultures: Vec<usize> = final_living.clone();
    all_cultures.extend(final_subsumed.iter().copied());
    all_cultures.extend(final_extinct.iter().copied());
    // 5. Assign 16-slot CULTURE_PALETTE living-first (minimizing adjacent living collisions)
    let living_adj: FxHashMap<u32, FxHashSet<u32>> = FxHashMap::default();
    FinalCultures { all_cultures, final_extinct, final_living, final_subsumed, living_adj, living_id_set }
}

/// Clears every unpinned dry cell held by a culture that is not living. Returns whether any was.
fn clear_non_living_claims(state: &mut WorldState, pc: &CultureStage, living_id_set: &FxHashSet<u32>) -> bool {
    let n = pc.n;
    let mut has_unclaimed_dry_land = false;
    {
        let cells = &mut state.cells;
        for c in 0..n {
            if pc.dry_land_mask[c] == 1
                && (cells.pinned_mask[c] & PIN_CULTURE) == 0
                && !living_id_set.contains(&(cells.culture_id[c] as u32))
            {
                cells.culture_id[c] = 0;
                has_unclaimed_dry_land = true;
            }
        }
    }
    has_unclaimed_dry_land
}

/// The search handing each unclaimed dry cell to the nearest living culture.
struct FallbackFill {
    fallback_dist: Vec<f64>,
    fallback_owner: Vec<u16>,
    fallback_heap: MinHeap,
}

impl FallbackFill {
    /// Starts from every dry cell a living culture holds (or, with none, gives the most
    /// habitable unpinned dry cell to the culture `fallback_id` and starts there).
    fn from_living_land(
        state: &mut WorldState,
        pc: &CultureStage,
        ac: &PeoplesPlan,
        living_id_set: &FxHashSet<u32>,
        fallback_id: u16,
    ) -> Self {
        let n = pc.n;
        let mut fallback_dist = vec![1e15f64; n];
        let mut fallback_owner = vec![0u16; n];
        let mut fallback_heap = MinHeap::new();

        for c in 0..n {
            if pc.dry_land_mask[c] == 0 {
                continue;
            }
            let cid = state.cells.culture_id[c];
            if living_id_set.contains(&(cid as u32)) {
                fallback_dist[c] = 0.0;
                fallback_owner[c] = cid;
                fallback_heap.push(c as u32, 0.0);
            }
        }

        if fallback_heap.size() == 0 && !ac.unpinned_dry_cells.is_empty() {
            let seed_cell = ac.unpinned_dry_cells[0];
            fallback_dist[seed_cell] = 0.0;
            fallback_owner[seed_cell] = fallback_id;
            state.cells.culture_id[seed_cell] = fallback_id;
            fallback_heap.push(seed_cell as u32, 0.0);
        }
        FallbackFill { fallback_dist, fallback_owner, fallback_heap }
    }

    /// Spreads the living cultures over the unclaimed unpinned dry land, nearest first.
    fn run(&mut self, state: &mut WorldState, pc: &CultureStage, ac: &PeoplesPlan) {
        let (fallback_dist, fallback_owner, fallback_heap) =
            (&mut self.fallback_dist, &mut self.fallback_owner, &mut self.fallback_heap);
        let mesh = &state.mesh;
        let cells = &mut state.cells;
        while let Some((curr_cell, key)) = fallback_heap.pop() {
            let curr_cell = curr_cell as usize;
            if key > fallback_dist[curr_cell] + 1e-4 {
                continue;
            }
            let cid = fallback_owner[curr_cell];
            let s = mesh.cell_neighbor_offsets[curr_cell] as usize;
            let e = mesh.cell_neighbor_offsets[curr_cell + 1] as usize;
            for i in s..e {
                let nb = mesh.cell_neighbor_ids[i] as usize;
                let step_dist = ac.half_edge_meters[i];
                let next_dist = key + step_dist;
                if next_dist < fallback_dist[nb] {
                    fallback_dist[nb] = next_dist;
                    fallback_owner[nb] = cid;
                    if pc.dry_land_mask[nb] == 1 && (cells.pinned_mask[nb] & PIN_CULTURE) == 0 && cells.culture_id[nb] == 0 {
                        cells.culture_id[nb] = cid;
                    }
                    fallback_heap.push(nb as u32, next_dist);
                }
            }
        }
    }
}
