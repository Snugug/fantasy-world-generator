//! Assign official languages helpers (`language_index`, `resolve_living_language_id`, `assign_liturgical_languages`) for languages.

use crate::core::{
    AdministrativeTier, Language, LanguageKind, LanguageStatus, PolityRegime, Prng, ReligionForm, Settlement,
    SettlementTerrainFeature, WorldState,
};
use std::collections::BTreeMap;

/// `new Map(languages.map((l) => [l.id, l]))`, as indexes into `languages`.
pub fn language_index(languages: &[Language]) -> BTreeMap<u32, usize> {
    let mut m: BTreeMap<u32, usize> = BTreeMap::new();
    for (i, l) in languages.iter().enumerate() {
        m.insert(l.id, i);
    }
    m
}

/// `findClassicalAncestor`: the id of the first liturgical/extinct language up the parent chain.
fn find_classical_ancestor(start_lang_id: u32, languages: &[Language], lang_by_id: &BTreeMap<u32, usize>) -> Option<u32> {
    let mut cur = lang_by_id.get(&start_lang_id).map(|&i| &languages[i]);
    let mut depth = 0;
    while let Some(l) = cur {
        if depth >= 8 {
            break;
        }
        if l.status == LanguageStatus::Liturgical || l.status == LanguageStatus::Extinct {
            return Some(l.id);
        }
        cur = l.parent_language_id.and_then(|p| lang_by_id.get(&p)).map(|&i| &languages[i]);
        depth += 1;
    }
    None
}

/// `resolveLivingLanguageId`.
pub fn resolve_living_language_id(
    lang_id: u32,
    languages: &[Language],
    lang_by_id: &BTreeMap<u32, usize>,
    fallback_living_id: u32,
) -> u32 {
    if let Some(&i) = lang_by_id.get(&lang_id) {
        let direct = &languages[i];
        if direct.status == LanguageStatus::Living {
            return direct.id;
        }
    }
    for &i in lang_by_id.values() {
        let l = &languages[i];
        if l.status == LanguageStatus::Living && l.parent_language_id == Some(lang_id) {
            return l.id;
        }
    }
    fallback_living_id
}

/// The world's languages, cultures and settlements with their indices by id, and its cells.
struct SacredLanguageSources<'a> {
    languages: &'a [Language],
    lang_by_id: &'a BTreeMap<u32, usize>,
    cultures: &'a [crate::core::Culture],
    culture_by_id: &'a BTreeMap<u32, usize>,
    settlements: &'a [Settlement],
    settlement_by_id: &'a BTreeMap<u32, usize>,
    cells: &'a crate::core::WorldCells,
}

fn resolve_religion_liturgical_language(r: &crate::core::Religion, src: &SacredLanguageSources<'_>, fallback_lang_id: u32) -> u32 {
    let SacredLanguageSources { languages, lang_by_id, cultures, culture_by_id, settlements, settlement_by_id, cells } = *src;
    let hearth = settlement_by_id.get(&r.center_settlement_id).map(|&i| &settlements[i]);
    let origin_culture = hearth
        .and_then(|h| culture_by_id.get(&h.culture_id))
        .or_else(|| r.origin_culture_id.and_then(|o| culture_by_id.get(&o)))
        .map(|&i| &cultures[i]);
    let base_lang_id = match origin_culture {
        Some(oc) if lang_by_id.contains_key(&oc.primary_language_id) => oc.primary_language_id,
        _ => fallback_lang_id,
    };

    if r.form == ReligionForm::Animism || r.form == ReligionForm::Mystery {
        return base_lang_id;
    }
    if let Some(classical) = find_classical_ancestor(base_lang_id, languages, lang_by_id) {
        return classical;
    }
    if let Some(h) = hearth {
        let hc = h.cell_id as usize;
        if hc < cells.substrate_culture_id.len() {
            let sub_cid = cells.substrate_culture_id[hc] as u32;
            if sub_cid > 0 && cells.substrate_strength[hc] >= 140 {
                let sub_lang = culture_by_id
                    .get(&sub_cid)
                    .map(|&i| &cultures[i])
                    .filter(|sc| sc.primary_language_id > 0)
                    .and_then(|sc| lang_by_id.get(&sc.primary_language_id))
                    .map(|&i| &languages[i]);
                if let Some(sl) = sub_lang {
                    if sl.status == LanguageStatus::Liturgical {
                        return sl.id;
                    }
                }
            }
        }
    }
    if r.form == ReligionForm::Sovereign {
        if let Some(bl) = lang_by_id.get(&base_lang_id).map(|&i| &languages[i]) {
            if bl.kind == LanguageKind::Dialect {
                if let Some(parent) = bl.parent_language_id.filter(|p| lang_by_id.contains_key(p)) {
                    return parent;
                }
            }
        }
    }
    base_lang_id
}

/// `assignLiturgicalLanguages`: `Religion.liturgicalLanguageId` (lingua sacra), before official
/// languages are chosen.
pub fn assign_liturgical_languages(state: &mut WorldState) {
    if state.religions.is_empty() || state.languages.is_empty() {
        return;
    }
    let languages = &state.languages;
    let lang_by_id = language_index(languages);
    let culture_by_id: BTreeMap<u32, usize> = state.cultures.iter().enumerate().map(|(i, c)| (c.id, i)).collect();
    let settlement_by_id: BTreeMap<u32, usize> = state.settlements.iter().enumerate().map(|(i, s)| (s.id, i)).collect();
    let fallback_lang_id = languages[0].id;
    let src = SacredLanguageSources {
        languages,
        lang_by_id: &lang_by_id,
        cultures: &state.cultures,
        culture_by_id: &culture_by_id,
        settlements: &state.settlements,
        settlement_by_id: &settlement_by_id,
        cells: &state.cells,
    };

    for r in state.religions.iter_mut() {
        if r.pinned && r.liturgical_language_id.is_some_and(|l| lang_by_id.contains_key(&l)) {
            continue;
        }
        let lid = resolve_religion_liturgical_language(r, &src, fallback_lang_id);
        r.liturgical_language_id = Some(lid);
    }
}

fn rank_polity_languages(
    polity_id: u32,
    settlements: &[Settlement],
    cultures: &[crate::core::Culture],
    culture_by_id: &BTreeMap<u32, usize>,
    languages: &[Language],
    lang_by_id: &BTreeMap<u32, usize>,
    fallback_living_id: u32,
) -> (Vec<(u32, f64)>, f64) {
    let mut pop_by_lang: BTreeMap<u32, f64> = BTreeMap::new();
    let mut total_pop = 0.0;
    for s in settlements {
        if s.polity_id != polity_id {
            continue;
        }
        let c = culture_by_id.get(&s.culture_id).map(|&i| &cultures[i]);
        let lid = resolve_living_language_id(
            c.map_or(fallback_living_id, |c| c.primary_language_id),
            languages,
            lang_by_id,
            fallback_living_id,
        );
        let pop = f64::max(1.0, s.population);
        let cur = pop_by_lang.get(&lid).copied().unwrap_or(0.0);
        pop_by_lang.insert(lid, cur + pop);
        total_pop += pop;
    }
    if total_pop <= 0.0 {
        return (Vec::new(), total_pop);
    }
    let mut ranked: Vec<(u32, f64)> = pop_by_lang.iter().map(|(&id, &pop)| (id, pop / total_pop)).collect();
    ranked.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
    (ranked, total_pop)
}

fn select_polity_official_languages(
    p: &crate::core::Polity,
    ranked: &[(u32, f64)],
    languages: &[Language],
    lang_by_id: &BTreeMap<u32, usize>,
    religions: &[crate::core::Religion],
    rel_by_id: &BTreeMap<u32, usize>,
    rng: &mut Prng,
) -> Vec<u32> {
    let top = ranked[0];
    let second = ranked.get(1).copied();
    let third = ranked.get(2).copied();

    let is_decentralized =
        matches!(p.regime, PolityRegime::Republic | PolityRegime::Confederation | PolityRegime::Oligarchy);
    if is_decentralized && top.1 >= 0.72 && rng.next_unit() < 0.25 {
        return Vec::new();
    }

    let mut official: Vec<u32> = vec![top.0];
    let second_threshold =
        if p.regime == PolityRegime::Confederation || p.regime == PolityRegime::Republic { 0.12 } else { 0.2 };
    if let Some(sec) = second {
        if sec.1 >= second_threshold {
            official.push(sec.0);
        }
    }
    if let Some(th) = third {
        if p.regime == PolityRegime::Confederation && th.1 >= 0.15 {
            official.push(th.0);
        }
    }

    if (p.regime == PolityRegime::Theocracy || p.regime == PolityRegime::Magocracy) && rng.next_unit() < 0.45 {
        let state_rel_id = p.official_religion_ids.first().copied().or(p.state_religion_id);
        let state_rel = state_rel_id.and_then(|id| rel_by_id.get(&id)).map(|&i| &religions[i]);
        let rel_lit = state_rel
            .and_then(|r| r.liturgical_language_id)
            .and_then(|l| lang_by_id.get(&l))
            .map(|&i| &languages[i]);
        let classical = match rel_lit {
            Some(rl) if rl.status == LanguageStatus::Liturgical => Some(rl.id),
            _ => find_classical_ancestor(top.0, languages, lang_by_id),
        };
        if let Some(cl) = classical {
            if !official.contains(&cl) {
                official.push(cl);
            }
        }
    }
    official
}

/// `assignOfficialLanguages`: `Polity.officialLanguageIds`. Respects `polity.pinned`.
pub fn assign_official_languages(state: &mut WorldState, rng: &mut Prng) {
    if state.polities.is_empty() || state.languages.is_empty() {
        return;
    }
    let languages = &state.languages;
    let lang_by_id = language_index(languages);
    let culture_by_id: BTreeMap<u32, usize> = state.cultures.iter().enumerate().map(|(i, c)| (c.id, i)).collect();
    let rel_by_id: BTreeMap<u32, usize> = state.religions.iter().enumerate().map(|(i, r)| (r.id, i)).collect();
    let fallback_living_id =
        languages.iter().find(|l| l.status == LanguageStatus::Living).map(|l| l.id).unwrap_or(languages[0].id);
    let cultures = &state.cultures;
    let settlements = &state.settlements;
    let religions = &state.religions;

    for p in state.polities.iter_mut() {
        if p.pinned {
            p.official_language_ids.retain(|lid| lang_by_id.contains_key(lid));
            continue;
        }
        let (ranked, total_pop) = rank_polity_languages(
            p.id,
            settlements,
            cultures,
            &culture_by_id,
            languages,
            &lang_by_id,
            fallback_living_id,
        );
        if total_pop <= 0.0 {
            let dom_culture = culture_by_id.get(&p.dominant_culture_id).map(|&i| &cultures[i]);
            let dom_lang_id = resolve_living_language_id(
                dom_culture.map_or(fallback_living_id, |c| c.primary_language_id),
                languages,
                &lang_by_id,
                fallback_living_id,
            );
            p.official_language_ids = vec![dom_lang_id];
            continue;
        }
        p.official_language_ids =
            select_polity_official_languages(p, &ranked, languages, &lang_by_id, religions, &rel_by_id, rng);
    }
}

/// `hasAdjacentOceanCell` (this file's copy).
pub fn has_adjacent_ocean_cell(state: &WorldState, s: &Settlement) -> bool {
    if s.physical_form.terrain_features.contains(&SettlementTerrainFeature::Harbor) {
        return true;
    }
    let mesh = &state.mesh;
    let c = s.cell_id as usize;
    if c >= mesh.cell_count as usize {
        return false;
    }
    let start = mesh.cell_neighbor_offsets[c] as usize;
    let end = mesh.cell_neighbor_offsets[c + 1] as usize;
    for i in start..end {
        if state.cells.waterbody_id[mesh.cell_neighbor_ids[i] as usize] == 0 {
            return true;
        }
    }
    false
}

/// `OFFICIAL_TIER_WEIGHT[tier]`.
pub fn official_tier_weight(tier: AdministrativeTier) -> f64 {
    match tier {
        AdministrativeTier::Capital => 0.35,
        AdministrativeTier::Provincial => 0.22,
        AdministrativeTier::Municipal => 0.12,
        AdministrativeTier::None => 0.05,
    }
}

/// `OFFICIAL_SLOT_SCALE`.
pub const OFFICIAL_SLOT_SCALE: [f64; 3] = [1.0, 0.6, 0.4];
