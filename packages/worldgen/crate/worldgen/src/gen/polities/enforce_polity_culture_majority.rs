//! Port of packages/generator/src/polities/enforce-polity-culture-majority.ts.

use crate::core::{is_living_culture, Biome, Polity, Settlement, WorldCells, WorldState, BIOMES, PIN_CULTURE};
use rustc_hash::{FxHashMap, FxHashSet};

/// The ids of the living cultures, or of every culture when none is living.
fn valid_culture_ids(state: &WorldState) -> FxHashSet<u32> {
    let mut valid_culture_ids: FxHashSet<u32> =
        state.cultures.iter().filter(|c| is_living_culture(c)).map(|c| c.id).collect();
    if valid_culture_ids.is_empty() {
        for c in &state.cultures {
            valid_culture_ids.insert(c.id);
        }
    }
    valid_culture_ids
}

/// The dry land cells each polity claims, in cell order.
fn claimed_land_by_polity(cells: &WorldCells, n: usize) -> FxHashMap<u32, Vec<usize>> {
    let mut claimed_by_polity: FxHashMap<u32, Vec<usize>> = FxHashMap::default();
    for c in 0..n {
        if (cells.elevation_meters[c] as f64) < 0.0 || cells.waterbody_id[c] != -1 {
            continue;
        }
        let pid = cells.polity_id[c] as u32;
        if pid == 0 {
            continue;
        }
        claimed_by_polity.entry(pid).or_default().push(c);
    }
    claimed_by_polity
}

/// How many of a polity's cells each culture holds, and the culture holding most (the lowest id on a tie).
struct CultureCensus {
    culture_counts: FxHashMap<u32, usize>,
    plurality_culture_id: u32,
    plurality_count: usize,
}

/// Counts the cultures over the `claimed` cells.
fn culture_census(cells: &WorldCells, claimed: &[usize]) -> CultureCensus {
    let mut culture_counts: FxHashMap<u32, usize> = FxHashMap::default();
    let mut plurality_culture_id: u32 = 0;
    let mut plurality_count: usize = 0;
    for &c in claimed {
        let cid = cells.culture_id[c] as u32;
        if cid == 0 {
            continue;
        }
        let next = culture_counts.get(&cid).copied().unwrap_or(0) + 1;
        culture_counts.insert(cid, next);
        if next > plurality_count || (next == plurality_count && cid < plurality_culture_id) {
            plurality_count = next;
            plurality_culture_id = cid;
        }
    }
    CultureCensus { culture_counts, plurality_culture_id, plurality_count }
}

/// How strongly the cell `c` resists assimilation: 2 for highland and deep-forest or wetland
/// refugia, 1 where a substrate culture is strong, else 0.
fn refugium_rank(cells: &WorldCells, c: usize) -> i32 {
    let elev = cells.elevation_meters[c] as f64;
    let b = BIOMES[cells.biome_id[c] as usize];
    if elev > 750.0
        || b == Biome::Alpine
        || b == Biome::Wetland
        || b == Biome::BorealForest
        || b == Biome::TemperateRainforest
        || b == Biome::TropicalRainforest
    {
        return 2;
    }
    if cells.substrate_strength[c] >= 120 {
        return 1;
    }
    0
}

/// Flips unpinned `claimed` cells to the culture `dom_id` (least resistant and cheapest to reach
/// first, leaving the old culture as substrate) until it holds over 54%; returns how many flipped.
fn flip_to_dominant(cells: &mut WorldCells, claimed: &[usize], best_cost: &[f64], dom_id: u32, dom_count: usize) -> usize {
    let total = claimed.len();
    let target_count = f64::min(total as f64, (total as f64 * 0.54).floor() + 1.0) as usize;
    let mut flippable: Vec<usize> = claimed
        .iter()
        .copied()
        .filter(|&c| cells.culture_id[c] as u32 != dom_id && (cells.pinned_mask[c] & PIN_CULTURE) == 0)
        .collect();
    let is_refugium = |c: usize| -> i32 { refugium_rank(cells, c) };
    flippable.sort_by(|&a, &b| is_refugium(a).cmp(&is_refugium(b)).then(best_cost[a].total_cmp(&best_cost[b])).then(a.cmp(&b)));
    // `targetCount - domCount` is positive here: domCount <= total/2 < floor(total*0.54)+1.
    let to_flip = f64::min(flippable.len() as f64, target_count as f64 - dom_count as f64) as usize;
    for &cell in &flippable[..to_flip] {
        let prev_cid = cells.culture_id[cell] as u32;
        if prev_cid > 0 && prev_cid != dom_id && 145 > cells.substrate_strength[cell] {
            cells.substrate_culture_id[cell] = prev_cid as u16;
            cells.substrate_strength[cell] = 145;
        }
        cells.culture_id[cell] = dom_id as u16;
    }
    to_flip
}

/// `enforcePolityCultureMajority`.
pub fn enforce_polity_culture_majority(
    state: &mut WorldState,
    polities: &mut [Polity],
    settlements: &[Settlement],
    best_cost: &[f64],
) {
    let n = state.mesh.cell_count as usize;
    let valid_culture_ids = valid_culture_ids(state);
    if valid_culture_ids.is_empty() {
        return;
    }

    // `new Map(settlements.map((s) => [s.id, s]))`: the last settlement with an id wins.
    let mut settlement_by_id: FxHashMap<u32, usize> = FxHashMap::default();
    for (i, s) in settlements.iter().enumerate() {
        settlement_by_id.insert(s.id, i);
    }
    let cells = &mut state.cells;
    let claimed_by_polity = claimed_land_by_polity(cells, n);

    for p in polities.iter_mut() {
        if p.pinned {
            continue;
        }
        let Some(claimed) = claimed_by_polity.get(&p.id) else {
            continue;
        };
        if claimed.is_empty() {
            continue;
        }

        let CultureCensus { culture_counts, plurality_culture_id, plurality_count } = culture_census(cells, claimed);

        if p.dominant_culture_id == 0 || !valid_culture_ids.contains(&p.dominant_culture_id) {
            let cap_culture = settlement_by_id
                .get(&p.capital_settlement_id)
                .map(|&i| cells.culture_id[settlements[i].cell_id as usize] as u32)
                .unwrap_or(0);
            if cap_culture > 0 && valid_culture_ids.contains(&cap_culture) {
                p.dominant_culture_id = cap_culture;
            } else if plurality_culture_id > 0 && valid_culture_ids.contains(&plurality_culture_id) {
                p.dominant_culture_id = plurality_culture_id;
            }
        }

        let dom_id = p.dominant_culture_id;
        if dom_id == 0 {
            continue;
        }

        let total = claimed.len();
        let dom_count = culture_counts.get(&dom_id).copied().unwrap_or(0);
        if dom_count * 2 <= total {
            let to_flip = flip_to_dominant(cells, claimed, best_cost, dom_id, dom_count);
            if (dom_count + to_flip) * 2 <= total
                && plurality_culture_id > 0
                && valid_culture_ids.contains(&plurality_culture_id)
                && plurality_count * 2 > total
            {
                p.dominant_culture_id = plurality_culture_id;
            }
        }
    }
}
