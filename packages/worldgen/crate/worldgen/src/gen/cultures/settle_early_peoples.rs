//! Pass 1 of Epoch 1: the Early Settlers flood fill, each living people spreading from its
//! origin over the unpinned dry land and a budget of water.
//! (Port of the second part of packages/generator/src/cultures/culture-by-id.ts.)

use super::culture_stage_setup::CultureStage;
use super::culture_step_multiplier::culture_step_multiplier;
use super::is_style_biomically_plausible::inspect_cell_neighborhood;
use super::plan_peoples::PeoplesPlan;
use crate::core::{Culture, CultureType, WorldState, PIN_CULTURE};
use crate::gen::min_heap::MinHeap;

use rustc_hash::FxHashMap;

/// What the Early Settlers' spread hands on.
pub struct EarlySettlement {
    /// `cultureById`: culture id -> arena index.
    pub culture_by_id: FxHashMap<u32, usize>,
    pub epoch1_cost: Vec<f64>,
    pub epoch1_counts: FxHashMap<u32, f64>,
    pub epoch1_max_cost: FxHashMap<u32, f64>,
    pub unpinned_living: Vec<usize>,
}

/// The Early Settlers' search: each cell's cheapest cost, the culture reaching it at that cost
/// and the water crossed to get there.
struct SettlerFlood {
    epoch1_cost: Vec<f64>,
    epoch1_owner: Vec<u16>,
    water_budget_used: Vec<f64>,
    heap: MinHeap,
    major_river_flux: f64,
}

/// Pass 1: Early Settlers flood fill
pub fn settle_early_peoples(state: &mut WorldState, pc: &CultureStage, ac: &PeoplesPlan) -> EarlySettlement {
    let n = pc.n;
    let mut culture_by_id: FxHashMap<u32, usize> = FxHashMap::default();
    for &ci in &ac.living_cultures {
        culture_by_id.insert(ac.arena[ci].id, ci);
    }
    let river_threshold = f64::min(26.0, f64::max(9.5, 13.5 * f64::powf(f64::max(1.0, n as f64) / 4000.0, -0.22)));
    let major_river_flux = river_threshold * 1.5;
    let mut flood = SettlerFlood {
        epoch1_cost: vec![1e15f64; n],
        epoch1_owner: vec![0u16; n],
        water_budget_used: vec![0f64; n],
        heap: MinHeap::new(),
        major_river_flux,
    };
    flood.seed_origins(state, pc, ac);
    flood.run(state, pc, ac, &culture_by_id);
    let epoch1_cost = flood.epoch1_cost;
    let (epoch1_counts, epoch1_max_cost) = tally_early_territory(state, pc, &epoch1_cost);
    // Pass 2: Expansion / Conquest Waves along low-friction corridors (producing refugia & subsumed cultures)
    let unpinned_living: Vec<usize> = ac.living_cultures.iter().copied().filter(|&i| !ac.arena[i].pinned).collect();
    EarlySettlement { culture_by_id, epoch1_cost, epoch1_counts, epoch1_max_cost, unpinned_living }
}

impl SettlerFlood {
    /// Starts every living culture at its origin (unless that cell is pinned to another).
    fn seed_origins(&mut self, state: &mut WorldState, pc: &CultureStage, ac: &PeoplesPlan) {
        let n = pc.n;
        let (epoch1_cost, epoch1_owner, water_budget_used, heap) =
            (&mut self.epoch1_cost, &mut self.epoch1_owner, &mut self.water_budget_used, &mut self.heap);
        let cells = &mut state.cells;
        for &ci in &ac.living_cultures {
            let culture = &ac.arena[ci];
            let oc = culture.origin_cell_id as usize;
            if oc >= n || pc.dry_land_mask[oc] == 0 {
                continue;
            }
            let is_pinned_other = (cells.pinned_mask[oc] & PIN_CULTURE) != 0
                && cells.culture_id[oc] > 0
                && cells.culture_id[oc] as u32 != culture.id;
            if is_pinned_other {
                continue;
            }

            epoch1_cost[oc] = 0.0;
            epoch1_owner[oc] = culture.id as u16;
            water_budget_used[oc] = 0.0;
            if (cells.pinned_mask[oc] & PIN_CULTURE) == 0 {
                cells.culture_id[oc] = culture.id as u16;
            }
            heap.push(oc as u32, 0.0);
        }
    }

    /// Spreads the cultures cheapest cell first until nothing cheaper is left to reach.
    fn run(&mut self, state: &mut WorldState, pc: &CultureStage, ac: &PeoplesPlan, culture_by_id: &FxHashMap<u32, usize>) {
        while let Some((curr_cell, curr_cost)) = self.heap.pop() {
            let curr_cell = curr_cell as usize;
            if curr_cost > self.epoch1_cost[curr_cell] + 1e-4 {
                continue;
            }

            let cid = self.epoch1_owner[curr_cell] as u32;
            let Some(&ci) = culture_by_id.get(&cid) else {
                continue;
            };
            self.spread_from(state, pc, ac, &ac.arena[ci], curr_cell, curr_cost);
        }
    }

    /// Offers `culture` each neighbour of `curr_cell` it may enter: unpinned dry land, and water
    /// within its water budget.
    fn spread_from(
        &mut self,
        state: &mut WorldState,
        pc: &CultureStage,
        ac: &PeoplesPlan,
        culture: &Culture,
        curr_cell: usize,
        curr_cost: f64,
    ) {
        let (epoch1_cost, epoch1_owner, water_budget_used, heap, major_river_flux) = (
            &mut self.epoch1_cost,
            &mut self.epoch1_owner,
            &mut self.water_budget_used,
            &mut self.heap,
            self.major_river_flux,
        );
        let cid = culture.id;
        let max_water_dist = if culture.culture_type == CultureType::Naval { ac.diag_meters * 0.48 } else { ac.diag_meters * 0.16 };
        let exp_factor = f64::max(0.2, culture.expansionism);

        let s = state.mesh.cell_neighbor_offsets[curr_cell] as usize;
        let e = state.mesh.cell_neighbor_offsets[curr_cell + 1] as usize;
        for i in s..e {
            let nb = state.mesh.cell_neighbor_ids[i] as usize;
            let is_dry_land = pc.dry_land_mask[nb] == 1;
            if is_dry_land && (state.cells.pinned_mask[nb] & PIN_CULTURE) != 0 {
                continue;
            }

            let step_dist = ac.half_edge_meters[i];

            let next_water_dist = if is_dry_land { 0.0 } else { water_budget_used[curr_cell] + step_dist };
            if !is_dry_land && next_water_dist > max_water_dist {
                continue;
            }

            let hood_to = ac.neighborhoods[nb].unwrap_or_else(|| inspect_cell_neighborhood(state, nb));
            let mult = culture_step_multiplier(
                state,
                culture.culture_type,
                curr_cell,
                nb,
                major_river_flux,
                &hood_to,
                Some(culture.architectural_style),
            );
            let next_cost = curr_cost + (step_dist * mult) / exp_factor;

            if next_cost < epoch1_cost[nb] {
                epoch1_cost[nb] = next_cost;
                epoch1_owner[nb] = cid as u16;
                water_budget_used[nb] = next_water_dist;
                if is_dry_land {
                    state.cells.culture_id[nb] = cid as u16;
                }
                heap.push(nb as u32, next_cost);
            }
        }
    }
}

/// Record Epoch 1 counts & max core costs per culture
fn tally_early_territory(
    state: &WorldState,
    pc: &CultureStage,
    epoch1_cost: &[f64],
) -> (FxHashMap<u32, f64>, FxHashMap<u32, f64>) {
    let n = pc.n;
    let mut epoch1_counts: FxHashMap<u32, f64> = FxHashMap::default();
    let mut epoch1_max_cost: FxHashMap<u32, f64> = FxHashMap::default();
    for c in 0..n {
        if pc.dry_land_mask[c] == 0 {
            continue;
        }
        let cid = state.cells.culture_id[c] as u32;
        if cid == 0 {
            continue;
        }
        *epoch1_counts.entry(cid).or_insert(0.0) += 1.0;
        let prev_max = epoch1_max_cost.get(&cid).copied().unwrap_or(0.0);
        if epoch1_cost[c] < 1e14 && epoch1_cost[c] > prev_max {
            epoch1_max_cost.insert(cid, epoch1_cost[c]);
        }
    }
    (epoch1_counts, epoch1_max_cost)
}
