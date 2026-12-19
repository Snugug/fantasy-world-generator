//! Subsumption vs Refugium classification after the conquest waves: a culture left with almost
//! none of its land is subsumed by the conqueror that took most of it.
//! (Port of the second part of packages/generator/src/cultures/final-subsumed.ts.)

use super::conquest_waves::TakenByMap;
use super::culture_stage_setup::CultureStage;
use super::plan_peoples::PeoplesPlan;
use super::settle_early_peoples::EarlySettlement;
use crate::core::{CultureStatus, WorldState, PIN_CULTURE};
use rustc_hash::FxHashMap;
use std::collections::BTreeMap;

/// Subsumes each unpinned living culture the waves left under 8 cells and 15% of its land, while
/// enough living cultures remain.
pub(super) fn subsume_overrun_cultures(
    state: &mut WorldState,
    pc: &CultureStage,
    ac: &mut PeoplesPlan,
    cb: &EarlySettlement,
    taken_by_map: &TakenByMap,
) {
    let major_count = ac.major_count;
    let post_wave_counts = count_cells_by_culture(state, pc);

    let living_len = ac.living_cultures.len() as f64;
    let mut remaining_living_count = living_len;
    let min_living_floor = f64::max(2.0, f64::min(major_count, (living_len * 0.7).ceil()));
    for li in 0..ac.living_cultures.len() {
        let ci = ac.living_cultures[li];
        let c_id = ac.arena[ci].id;
        if ac.arena[ci].pinned || remaining_living_count <= min_living_floor {
            continue;
        }
        let before = cb.epoch1_counts.get(&c_id).copied().unwrap_or(0.0);
        let after = post_wave_counts.get(&c_id).copied().unwrap_or(0.0);
        let Some(taken_by) = taken_by_map.get(&c_id) else {
            continue;
        };
        if before == 0.0 || after >= before {
            continue;
        }

        if after < 8.0 && after < before * 0.15 {
            let dom_conq_id = dominant_conqueror(taken_by);
            if dom_conq_id > 0 {
                ac.arena[ci].status = Some(CultureStatus::Subsumed);
                ac.arena[ci].subsumed_by_culture_id = Some(dom_conq_id);
                remaining_living_count -= 1.0;
                absorb_territory(state, pc, c_id, dom_conq_id);
            }
        }
    }
}

/// How many dry cells each culture holds.
fn count_cells_by_culture(state: &WorldState, pc: &CultureStage) -> FxHashMap<u32, f64> {
    let n = pc.n;
    let mut post_wave_counts: FxHashMap<u32, f64> = FxHashMap::default();
    for c in 0..n {
        if pc.dry_land_mask[c] == 0 {
            continue;
        }
        let cid = state.cells.culture_id[c] as u32;
        if cid > 0 {
            *post_wave_counts.entry(cid).or_insert(0.0) += 1.0;
        }
    }
    post_wave_counts
}

/// The conqueror that took the most cells (the lowest id on a tie), or 0 without any.
fn dominant_conqueror(taken_by: &BTreeMap<u32, f64>) -> u32 {
    let mut dom_conq_id: u32 = 0;
    let mut dom_taken = -1.0;
    for (&conq_id, &cnt) in taken_by.iter() {
        if cnt > dom_taken || (cnt == dom_taken && conq_id < dom_conq_id) {
            dom_taken = cnt;
            dom_conq_id = conq_id;
        }
    }
    dom_conq_id
}

/// Hands every unpinned dry cell of culture `c_id` to `dom_conq_id`, leaving `c_id` as a strong
/// substrate.
fn absorb_territory(state: &mut WorldState, pc: &CultureStage, c_id: u32, dom_conq_id: u32) {
    let n = pc.n;
    let cells = &mut state.cells;
    for cell in 0..n {
        if pc.dry_land_mask[cell] == 1
            && (cells.pinned_mask[cell] & PIN_CULTURE) == 0
            && cells.culture_id[cell] as u32 == c_id
        {
            cells.culture_id[cell] = dom_conq_id as u16;
            if 155 > cells.substrate_strength[cell] {
                cells.substrate_culture_id[cell] = c_id as u16;
                cells.substrate_strength[cell] = 155;
            }
        }
    }
}
