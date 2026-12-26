//! Implements `run_conquest_waves` for cultures.

use super::culture_stage_setup::CultureStage;
use super::is_style_biomically_plausible::{
    inspect_cell_neighborhood, is_hard_biome_style, is_style_biomically_plausible, CellNeighborhood,
};
use super::plan_peoples::PeoplesPlan;
use super::score_cell_habitability::is_cell_too_close;
use super::score_style_ecological_fit::is_refugium_cell;
use super::settle_early_peoples::EarlySettlement;
use super::subsume_overrun_cultures::subsume_overrun_cultures;
use crate::core::{Culture, CultureType, WorldState, BIOMES, PIN_CULTURE};
use crate::gen::min_heap::MinHeap;
use rustc_hash::{FxHashMap, FxHashSet};
use std::collections::BTreeMap;

/// How many cells of each overrun culture (by id) each conqueror (by id) took.
pub(super) type TakenByMap = FxHashMap<u32, BTreeMap<u32, f64>>;

/// With three or more unpinned living cultures: sends the most expansive out in waves over
/// their neighbours' land, then subsumes the cultures left with almost none.
pub fn run_conquest_waves(state: &mut WorldState, pc: &CultureStage, ac: &mut PeoplesPlan, cb: &EarlySettlement) {
    if cb.unpinned_living.len() < 3 {
        return;
    }
    let wave_conquerors = pick_wave_conquerors(state, ac, cb);
    let wave_conqueror_set: FxHashSet<u32> = wave_conquerors.iter().map(|&i| ac.arena[i].id).collect();
    let mut taken_by_map: TakenByMap = FxHashMap::default();
    if !wave_conquerors.is_empty() {
        let mut wave = ConquestWave::new(pc.n, ac, &wave_conqueror_set, &mut taken_by_map);
        wave.seed_conquerors(pc, ac, &wave_conquerors);
        wave.run(state, pc, ac, cb);
    }
    subsume_overrun_cultures(state, pc, ac, cb, &taken_by_map);
}

/// The one to three most expansive unpinned living cultures with origins well apart (arena indices).
fn pick_wave_conquerors(state: &WorldState, ac: &PeoplesPlan, cb: &EarlySettlement) -> Vec<usize> {
    let planet_radius = state.meta.planet_radius_meters;
    let diag_meters = ac.diag_meters;
    let major_count = ac.major_count;
    let wave_count = if major_count <= 5.0 {
        1
    } else if major_count <= 11.0 {
        2
    } else {
        3
    };
    let mut wave_candidates: Vec<usize> = cb.unpinned_living.clone();
    {
        let arena = &ac.arena;
        let hab = &ac.habitability;
        let pull = |c: &crate::core::Culture| {
            let pen = if is_hard_biome_style(c.architectural_style) { -0.9 } else { 0.0 };
            c.expansionism + pen + hab[c.origin_cell_id as usize] as f64 * 0.5
        };
        wave_candidates.sort_by(|&ai, &bi| pull(&arena[bi]).total_cmp(&pull(&arena[ai])).then(arena[ai].id.cmp(&arena[bi].id)));
    }
    let mut wave_conquerors: Vec<usize> = Vec::new();
    let mut wave_origins: Vec<usize> = Vec::new();
    for &ci in &wave_candidates {
        if wave_conquerors.len() >= wave_count {
            break;
        }
        let oc = ac.arena[ci].origin_cell_id as usize;
        if is_cell_too_close(&state.mesh, oc, &wave_origins, diag_meters * 0.25, planet_radius) {
            continue;
        }
        wave_conquerors.push(ci);
        wave_origins.push(oc);
    }
    wave_conquerors
}

/// A conquest wave's search: each cell's cheapest cost and the conqueror reaching it, within a
/// budget of travel; and what it took from whom.
struct ConquestWave<'a> {
    wave_cost: Vec<f64>,
    wave_owner: Vec<u16>,
    wave_heap: MinHeap,
    wave_budget: f64,
    wave_conqueror_set: &'a FxHashSet<u32>,
    taken_by_map: &'a mut TakenByMap,
}

/// A cell on a conquest's front and the cost at which the conqueror reached it.
#[derive(Clone, Copy)]
struct WaveFront {
    curr: usize,
    key: f64,
}

impl<'a> ConquestWave<'a> {
    fn new(n: usize, ac: &PeoplesPlan, wave_conqueror_set: &'a FxHashSet<u32>, taken_by_map: &'a mut TakenByMap) -> Self {
        ConquestWave {
            wave_cost: vec![1e15f64; n],
            wave_owner: vec![0u16; n],
            wave_heap: MinHeap::new(),
            wave_budget: ac.diag_meters * 0.085,
            wave_conqueror_set,
            taken_by_map,
        }
    }

    /// Starts every conqueror at its origin, if that is dry land.
    fn seed_conquerors(&mut self, pc: &CultureStage, ac: &PeoplesPlan, wave_conquerors: &[usize]) {
        let n = pc.n;
        let (wave_cost, wave_owner, wave_heap) = (&mut self.wave_cost, &mut self.wave_owner, &mut self.wave_heap);
        for &ci in wave_conquerors {
            let conq = &ac.arena[ci];
            let oc = conq.origin_cell_id as usize;
            if oc >= n || pc.dry_land_mask[oc] == 0 {
                continue;
            }
            wave_cost[oc] = 0.0;
            wave_owner[oc] = conq.id as u16;
            wave_heap.push(oc as u32, 0.0);
        }
    }

    /// Advances the wave cheapest cell first until its budget is spent.
    fn run(&mut self, state: &mut WorldState, pc: &CultureStage, ac: &PeoplesPlan, cb: &EarlySettlement) {
        while let Some((curr, key)) = self.wave_heap.pop() {
            let curr = curr as usize;
            if key > self.wave_cost[curr] + 1e-4 {
                continue;
            }

            let conq_id = self.wave_owner[curr] as u32;
            let conq = &ac.arena[cb.culture_by_id[&conq_id]];
            self.advance_from(state, pc, ac, cb, conq, WaveFront { curr, key });
        }
    }

    /// Offers conqueror `conq` each neighbour of `curr` it may enter (unpinned dry land and open
    /// sea), overrunning the dry cells it reaches more cheaply than anyone before.
    fn advance_from(
        &mut self,
        state: &mut WorldState,
        pc: &CultureStage,
        ac: &PeoplesPlan,
        cb: &EarlySettlement,
        conq: &Culture,
        front: WaveFront,
    ) {
        let WaveFront { curr, key } = front;
        let conq_id = conq.id;
        let exp_factor = f64::max(0.5, conq.expansionism * 1.25);

        let s = state.mesh.cell_neighbor_offsets[curr] as usize;
        let e = state.mesh.cell_neighbor_offsets[curr + 1] as usize;
        for i in s..e {
            let nb = state.mesh.cell_neighbor_ids[i] as usize;
            let is_dry = pc.dry_land_mask[nb] == 1;
            if !is_dry && state.cells.waterbody_id[nb] != 0 {
                continue;
            }
            if is_dry && (state.cells.pinned_mask[nb] & PIN_CULTURE) != 0 {
                continue;
            }

            let step = ac.half_edge_meters[i];
            let hood_to = ac.neighborhoods[nb].unwrap_or_else(|| inspect_cell_neighborhood(state, nb));
            let mult = wave_step_multiplier(state, conq, nb, is_dry, &hood_to);

            let next_cost = key + (step * mult) / exp_factor;
            if next_cost <= self.wave_budget && next_cost < self.wave_cost[nb] {
                self.wave_cost[nb] = next_cost;
                self.wave_owner[nb] = conq_id as u16;
                if is_dry {
                    self.overrun_cell(state, ac, cb, nb, conq_id);
                }
                self.wave_heap.push(nb as u32, next_cost);
            }
        }
    }

    /// Hands dry cell `nb` to conqueror `conq_id` if an unpinned culture outside the wave held it,
    /// leaving that culture as the cell's substrate (stronger nearer its core).
    fn overrun_cell(&mut self, state: &mut WorldState, ac: &PeoplesPlan, cb: &EarlySettlement, nb: usize, conq_id: u32) {
        let diag_meters = ac.diag_meters;
        let (wave_conqueror_set, taken_by_map) = (self.wave_conqueror_set, &mut *self.taken_by_map);
        let cells = &mut state.cells;
        let prev_cid = cells.culture_id[nb] as u32;
        let prev_culture =
            if prev_cid > 0 { cb.culture_by_id.get(&prev_cid).map(|&i| &ac.arena[i]) } else { None };
        if prev_cid > 0
            && prev_cid != conq_id
            && prev_culture.is_some_and(|p| !p.pinned)
            && !wave_conqueror_set.contains(&prev_cid)
        {
            let max_prev =
                f64::max(1.0, cb.epoch1_max_cost.get(&prev_cid).copied().unwrap_or(diag_meters * 0.2));
            let closeness = f64::max(0.0, 1.0 - f64::min(1.0, cb.epoch1_cost[nb] / max_prev));
            let sub_strength = (110.0 + closeness * 125.0).round();
            if sub_strength > cells.substrate_strength[nb] as f64 {
                cells.substrate_culture_id[nb] = prev_cid as u16;
                cells.substrate_strength[nb] = sub_strength as i64 as u8;
            }
            cells.culture_id[nb] = conq_id as u16;
            let by_conq = taken_by_map.entry(prev_cid).or_default();
            *by_conq.entry(conq_id).or_insert(0.0) += 1.0;
        }
    }
}

/// The cost for a conqueror to step onto `nb`: easy along rivers and coasts, hard into refugia
/// (highlands and rough relief), across water, and where its style cannot live.
fn wave_step_multiplier(state: &WorldState, conq: &Culture, nb: usize, is_dry: bool, hood_to: &CellNeighborhood) -> f64 {
    let conq_type = conq.culture_type;
    let conq_style = conq.architectural_style;
    let cells = &state.cells;
    let mut mult: f64;
    if !is_dry {
        mult = if conq_type == CultureType::Naval { 1.5 } else { 4.5 };
    } else if is_refugium_cell(state, nb, hood_to) {
        let elev = cells.elevation_meters[nb] as f64;
        mult = if elev > 950.0 || hood_to.max_relief > 280.0 { 4.2 } else { 2.9 };
    } else {
        mult = if cells.runoff_flux[nb] as f64 >= 6.0 || hood_to.ocean_neighbors > 0 { 0.68 } else { 0.82 };
    }
    if is_dry
        && is_hard_biome_style(conq_style)
        && !is_style_biomically_plausible(
            conq_style,
            cells.elevation_meters[nb] as f64,
            BIOMES[cells.biome_id[nb] as usize],
            cells.temp_mean_c[nb] as f64,
            cells.precip_mm[nb] as f64,
            cells.runoff_flux[nb] as f64,
            hood_to,
        )
    {
        mult *= 3.8;
    }
    mult
}
