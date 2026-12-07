//! Port of packages/generator/src/languages/assign-official-languages.ts.

use crate::core::{
    AdministrativeTier, Language, LanguageKind, LanguageStatus, PolityRegime, Prng, ReligionForm, Settlement,
    SettlementTerrainFeature, WorldState,
};
use fmg_js::{sort, JsMap};

/// `new Map(languages.map((l) => [l.id, l]))`, as indexes into `languages`.
pub fn language_index(languages: &[Language]) -> JsMap<u32, usize> {
    let mut m: JsMap<u32, usize> = fmg_js::collections::js_map();
    for (i, l) in languages.iter().enumerate() {
        m.insert(l.id, i);
    }
    m
}

/// `findClassicalAncestor`: the id of the first liturgical/extinct language up the parent chain.
fn find_classical_ancestor(start_lang_id: u32, languages: &[Language], lang_by_id: &JsMap<u32, usize>) -> Option<u32> {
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
    lang_by_id: &JsMap<u32, usize>,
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

/// `assignLiturgicalLanguages`: `Religion.liturgicalLanguageId` (lingua sacra), before official
/// languages are chosen.
pub fn assign_liturgical_languages(state: &mut WorldState) {
    if state.religions.is_empty() || state.languages.is_empty() {
        return;
    }
    let languages = &state.languages;
    let lang_by_id = language_index(languages);
    let mut culture_by_id: JsMap<u32, usize> = fmg_js::collections::js_map();
    for (i, c) in state.cultures.iter().enumerate() {
        culture_by_id.insert(c.id, i);
    }
    let mut settlement_by_id: JsMap<u32, usize> = fmg_js::collections::js_map();
    for (i, s) in state.settlements.iter().enumerate() {
        settlement_by_id.insert(s.id, i);
    }
    let fallback_lang_id = languages[0].id;
    let cultures = &state.cultures;
    let settlements = &state.settlements;
    let cells = &state.cells;

    for r in state.religions.iter_mut() {
        if r.pinned && r.liturgical_language_id.is_some_and(|l| lang_by_id.contains_key(&l)) {
            continue;
        }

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
            r.liturgical_language_id = Some(base_lang_id);
            continue;
        }

        if let Some(classical) = find_classical_ancestor(base_lang_id, languages, &lang_by_id) {
            r.liturgical_language_id = Some(classical);
            continue;
        }

        if let Some(h) = hearth {
            let hc = h.cell_id as usize;
            if hc < cells.substrate_culture_id.len() {
                let sub_cid = cells.substrate_culture_id[hc] as u32;
                let sub_str = cells.substrate_strength[hc];
                if sub_cid > 0 && sub_str >= 140 {
                    let sub_cult = culture_by_id.get(&sub_cid).map(|&i| &cultures[i]);
                    let sub_lang = match sub_cult {
                        Some(sc) if sc.primary_language_id > 0 => {
                            lang_by_id.get(&sc.primary_language_id).map(|&i| &languages[i])
                        }
                        _ => None,
                    };
                    if let Some(sl) = sub_lang {
                        if sl.status == LanguageStatus::Liturgical {
                            r.liturgical_language_id = Some(sl.id);
                            continue;
                        }
                    }
                }
            }
        }

        let base_lang = lang_by_id.get(&base_lang_id).map(|&i| &languages[i]);
        if r.form == ReligionForm::Sovereign {
            if let Some(bl) = base_lang {
                if bl.kind == LanguageKind::Dialect {
                    if let Some(parent) = bl.parent_language_id {
                        if lang_by_id.contains_key(&parent) {
                            r.liturgical_language_id = Some(parent);
                            continue;
                        }
                    }
                }
            }
        }

        r.liturgical_language_id = Some(base_lang_id);
    }
}

/// `assignOfficialLanguages`: `Polity.officialLanguageIds`. Respects `polity.pinned`.
pub fn assign_official_languages(state: &mut WorldState, rng: &mut Prng) {
    if state.polities.is_empty() || state.languages.is_empty() {
        return;
    }
    let languages = &state.languages;
    let lang_by_id = language_index(languages);
    let mut culture_by_id: JsMap<u32, usize> = fmg_js::collections::js_map();
    for (i, c) in state.cultures.iter().enumerate() {
        culture_by_id.insert(c.id, i);
    }
    let mut rel_by_id: JsMap<u32, usize> = fmg_js::collections::js_map();
    for (i, r) in state.religions.iter().enumerate() {
        rel_by_id.insert(r.id, i);
    }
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

        let mut pop_by_lang: JsMap<u32, f64> = fmg_js::collections::js_map();
        let mut total_pop = 0.0;
        for s in settlements {
            if s.polity_id != p.id {
                continue;
            }
            let c = culture_by_id.get(&s.culture_id).map(|&i| &cultures[i]);
            let lid = resolve_living_language_id(
                c.map_or(fallback_living_id, |c| c.primary_language_id),
                languages,
                &lang_by_id,
                fallback_living_id,
            );
            let pop = fmg_js::max(1.0, s.population);
            let cur = pop_by_lang.get(&lid).copied().unwrap_or(0.0);
            pop_by_lang.insert(lid, cur + pop);
            total_pop += pop;
        }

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

        let mut ranked: Vec<(u32, f64)> = pop_by_lang.iter().map(|(&id, &pop)| (id, pop / total_pop)).collect();
        sort::sort_by(&mut ranked, |a, b| {
            let d = b.1 - a.1;
            if fmg_js::truthy(d) {
                d
            } else {
                a.0 as f64 - b.0 as f64
            }
        });

        let top = ranked[0];
        let second = ranked.get(1).copied();
        let third = ranked.get(2).copied();

        let is_decentralized = p.regime == PolityRegime::Republic
            || p.regime == PolityRegime::Confederation
            || p.regime == PolityRegime::Oligarchy;
        if is_decentralized && top.1 >= 0.72 && rng.next() < 0.25 {
            p.official_language_ids = Vec::new();
            continue;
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

        if (p.regime == PolityRegime::Theocracy || p.regime == PolityRegime::Magocracy) && rng.next() < 0.45 {
            let state_rel_id = p.official_religion_ids.first().copied().or(p.state_religion_id);
            let state_rel = state_rel_id.and_then(|id| rel_by_id.get(&id)).map(|&i| &religions[i]);
            let rel_lit = state_rel
                .and_then(|r| r.liturgical_language_id)
                .and_then(|l| lang_by_id.get(&l))
                .map(|&i| &languages[i]);
            let classical = match rel_lit {
                Some(rl) if rl.status == LanguageStatus::Liturgical => Some(rl.id),
                _ => find_classical_ancestor(top.0, languages, &lang_by_id),
            };
            if let Some(cl) = classical {
                if !official.contains(&cl) {
                    official.push(cl);
                }
            }
        }

        p.official_language_ids = official;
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
