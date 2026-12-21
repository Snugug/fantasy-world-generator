//! Demographic share resolution (cultures, substrate culture, religions, languages)
//! matching `prov-id.ts` and `raw-land-use-code.ts`.

use super::types::{HitCultureShare, HitLanguageShare, HitReligionShare, HitSubstrateCulture};
use super::SpatialHitIndex;
use crate::core::{Biome, Religion, Settlement, WorldState};

pub fn resolve_culture_shares<'a>(
    index: &SpatialHitIndex,
    state: &'a WorldState,
    cell_id: usize,
    best_settlement: Option<&'a Settlement>,
    is_dry_ground: bool,
    cid: u32,
) -> Vec<HitCultureShare<'a>> {
    let mut cultures: Vec<HitCultureShare<'a>> = Vec::new();
    let cells = &state.cells;
    let cell_count = state.mesh.cell_count as usize;
    if let Some(s) = best_settlement {
        if let Some(ref map) = s.culture_shares {
            for (&k, &v) in map {
                if v <= 0.0 {
                    continue;
                }
                if let Some(&idx) = index.culture_by_id.get(&k) {
                    cultures.push(HitCultureShare { culture: &state.cultures[idx], share: v });
                }
            }
        }
    } else if is_dry_ground {
        if cells.culture_share_offsets.len() == cell_count + 1 {
            let start = cells.culture_share_offsets[cell_id] as usize;
            let end = cells.culture_share_offsets[cell_id + 1] as usize;
            for k in start..end {
                let entry_cid = cells.culture_share_ids[k] as u32;
                let w = cells.culture_share_weights[k] as f64 / 255.0;
                if entry_cid == 0 || w <= 0.0 {
                    continue;
                }
                if let Some(&idx) = index.culture_by_id.get(&entry_cid) {
                    cultures.push(HitCultureShare { culture: &state.cultures[idx], share: w });
                }
            }
        }
    } else {
        return cultures;
    }
    if cultures.is_empty() && cid > 0 {
        if let Some(&idx) = index.culture_by_id.get(&cid) {
            cultures.push(HitCultureShare { culture: &state.cultures[idx], share: 1.0 });
        }
    }
    cultures.sort_by(|a, b| b.share.total_cmp(&a.share).then_with(|| a.culture.id.cmp(&b.culture.id)));
    cultures
}

pub fn resolve_substrate_culture<'a>(
    index: &SpatialHitIndex,
    state: &'a WorldState,
    cell_id: usize,
    is_dry_ground: bool,
) -> Option<HitSubstrateCulture<'a>> {
    if !is_dry_ground {
        return None;
    }
    let cells = &state.cells;
    let sub_cid = cells.substrate_culture_id.get(cell_id).copied().unwrap_or(0) as u32;
    let sub_str = cells.substrate_strength.get(cell_id).copied().unwrap_or(0);
    if sub_cid == 0 || sub_str == 0 {
        return None;
    }
    let &idx = index.culture_by_id.get(&sub_cid)?;
    Some(HitSubstrateCulture {
        culture: &state.cultures[idx],
        strength: sub_str as f64 / 255.0,
    })
}

pub fn resolve_religion_shares<'a>(
    index: &SpatialHitIndex,
    state: &'a WorldState,
    cell_id: usize,
    best_settlement: Option<&'a Settlement>,
    resolved_biome: Biome,
) -> (Option<&'a Religion>, Option<HitReligionShare<'a>>, Vec<HitReligionShare<'a>>) {
    let mut religions: Vec<HitReligionShare<'a>> = Vec::new();
    let cells = &state.cells;
    let cell_count = state.mesh.cell_count as usize;
    if let Some(s) = best_settlement {
        for (&k, &v) in &s.religion_shares {
            if v <= 0.0 {
                continue;
            }
            if let Some(&idx) = index.religion_by_id.get(&k) {
                religions.push(HitReligionShare { religion: &state.religions[idx], share: v });
            }
        }
        religions.sort_by(|a, b| b.share.total_cmp(&a.share).then_with(|| a.religion.id.cmp(&b.religion.id)));
    } else if !matches!(resolved_biome, Biome::Ocean | Biome::Lake) {
        if cells.religion_share_offsets.len() == cell_count + 1 {
            let start = cells.religion_share_offsets[cell_id] as usize;
            let end = cells.religion_share_offsets[cell_id + 1] as usize;
            for k in start..end {
                let entry_rid = cells.religion_share_ids[k] as u32;
                let w = cells.religion_share_weights[k] as f64 / 255.0;
                if entry_rid == 0 || w <= 0.0 {
                    continue;
                }
                if let Some(&idx) = index.religion_by_id.get(&entry_rid) {
                    religions.push(HitReligionShare { religion: &state.religions[idx], share: w });
                }
            }
        }
        if religions.is_empty() {
            let rid = cells.religion_id[cell_id] as u32;
            if rid > 0 {
                if let Some(&idx) = index.religion_by_id.get(&rid) {
                    religions.push(HitReligionShare { religion: &state.religions[idx], share: 1.0 });
                }
            }
        }
    } else {
        return (None, None, religions);
    }
    let primary = religions.first().map(|r| r.religion);
    let secondary = if religions.len() >= 2 && religions[1].share >= 0.1 {
        Some(religions[1].clone())
    } else {
        None
    };
    (primary, secondary, religions)
}

pub fn resolve_language_shares<'a>(
    index: &SpatialHitIndex,
    state: &'a WorldState,
    cell_id: usize,
    best_settlement: Option<&'a Settlement>,
    resolved_biome: Biome,
) -> Vec<HitLanguageShare<'a>> {
    let mut languages: Vec<HitLanguageShare<'a>> = Vec::new();
    let cells = &state.cells;
    let cell_count = state.mesh.cell_count as usize;
    if let Some(s) = best_settlement {
        for (&k, &v) in &s.language_shares {
            if v <= 0.0 {
                continue;
            }
            if let Some(&idx) = index.language_by_id.get(&k) {
                languages.push(HitLanguageShare { language: &state.languages[idx], share: v });
            }
        }
        languages.sort_by(|a, b| b.share.total_cmp(&a.share).then_with(|| a.language.id.cmp(&b.language.id)));
    } else if !matches!(resolved_biome, Biome::Ocean | Biome::Lake) {
        if cells.language_share_offsets.len() == cell_count + 1 {
            let start = cells.language_share_offsets[cell_id] as usize;
            let end = cells.language_share_offsets[cell_id + 1] as usize;
            for k in start..end {
                let entry_lid = cells.language_share_ids[k] as u32;
                let w = cells.language_share_weights[k] as f64 / 255.0;
                if entry_lid == 0 || w <= 0.0 {
                    continue;
                }
                if let Some(&idx) = index.language_by_id.get(&entry_lid) {
                    languages.push(HitLanguageShare { language: &state.languages[idx], share: w });
                }
            }
        }
        if languages.is_empty() {
            let lid = cells.language_id.get(cell_id).copied().unwrap_or(0) as u32;
            if lid > 0 {
                if let Some(&idx) = index.language_by_id.get(&lid) {
                    languages.push(HitLanguageShare { language: &state.languages[idx], share: 1.0 });
                }
            }
        }
        languages.sort_by(|a, b| b.share.total_cmp(&a.share).then_with(|| a.language.id.cmp(&b.language.id)));
    }
    languages
}
