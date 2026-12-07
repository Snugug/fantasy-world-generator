//! Port of packages/generator/src/languages/retain-with-ancestors.ts.
//!
//! The cultures are `state.cultures` (see `cultures.rs`); the TS's `Culture` references are indices
//! into it.

use super::resolve_culture_language_namebase::{build_culture_adjacency, pick_palette_color, resolve_namebase_by_id};
use crate::core::{
    create_prng, derive_seed, is_living_culture, CultureStatus, Language, LanguageKind, LanguageStatus, WorldState,
    LANGUAGE_PALETTE,
};
use crate::gen::naming::{generate_language_name, LanguageNamingOptions, NameSet};
use rustc_hash::{FxHashMap, FxHashSet};

/// What `seedLanguagesRetainWithAncestors` hands on.
pub struct SeedLanguagesRetainWithAncestors {
    pub culture_adj: FxHashMap<u32, FxHashSet<u32>>,
    /// `cultureById`: culture id -> index into `state.cultures`.
    pub culture_by_id: FxHashMap<u32, usize>,
    /// `langById`: language id -> index into `languages`.
    pub lang_by_id: FxHashMap<u32, usize>,
    pub languages: Vec<Language>,
}

struct IdAllocator {
    next: u32,
    reserved: FxHashSet<u32>,
}

impl IdAllocator {
    fn alloc(&mut self) -> u32 {
        while self.reserved.contains(&self.next) {
            self.next += 1;
        }
        self.reserved.insert(self.next);
        let id = self.next;
        self.next += 1;
        id
    }
}

/// Part of `seedLanguages`: `rng`, `prevById`, `retainedIds`, `retainWithAncestors`, `languages`,
/// `reservedIds` and what goes with them.
pub fn seed_languages_retain_with_ancestors(state: &mut WorldState) -> SeedLanguagesRetainWithAncestors {
    let mut rng = create_prng(derive_seed(state.meta.world_seed as f64, "stage:languages:seed"));
    let mut prev_by_id: FxHashMap<u32, usize> = FxHashMap::default();
    for (i, l) in state.languages.iter().enumerate() {
        prev_by_id.insert(l.id, i);
    }
    // Retain explicitly pinned languages AND any language referenced by a pinned culture (plus ancestors)
    let mut retained_ids: FxHashSet<u32> = FxHashSet::default();
    let retain_with_ancestors = |retained: &mut FxHashSet<u32>, lid: Option<u32>, langs: &[Language]| {
        let mut cur = lid;
        let mut guard = 0;
        while let Some(c) = cur {
            if !(c > 0 && guard < 12) {
                break;
            }
            if retained.contains(&c) {
                break;
            }
            let Some(&li) = prev_by_id.get(&c) else {
                break;
            };
            retained.insert(c);
            cur = langs[li].parent_language_id;
            guard += 1;
        }
    };
    for l in &state.languages {
        if l.pinned {
            retain_with_ancestors(&mut retained_ids, Some(l.id), &state.languages);
        }
    }
    for c in &state.cultures {
        if !c.pinned {
            continue;
        }
        retain_with_ancestors(&mut retained_ids, Some(c.primary_language_id), &state.languages);
        for &sid in c.secondary_language_ids.as_deref().unwrap_or(&[]) {
            retain_with_ancestors(&mut retained_ids, Some(sid), &state.languages);
        }
    }
    let mut languages: Vec<Language> = Vec::new();
    let mut ids = IdAllocator { next: 1, reserved: FxHashSet::default() };
    let mut used_names: NameSet = NameSet::default();
    let mut palette_counts = [0i32; LANGUAGE_PALETTE.len()];
    for l in &state.languages {
        if !retained_ids.contains(&l.id) {
            continue;
        }
        languages.push(l.clone());
        ids.reserved.insert(l.id);
        used_names.insert(l.name.clone());
        let lower = l.color_hex.to_lowercase();
        if let Some(p_idx) = LANGUAGE_PALETTE.iter().position(|hex| hex.to_lowercase() == lower) {
            palette_counts[p_idx] += 1;
        }
    }
    let culture_adj = build_culture_adjacency(state);
    let mut retained_by_id: FxHashMap<u32, usize> = FxHashMap::default();
    for (i, l) in languages.iter().enumerate() {
        retained_by_id.insert(l.id, i);
    }
    // Pass 1: Seed non-living (extinct / subsumed) cultures' classical/extinct tongues first
    for ci in 0..state.cultures.len() {
        let c = &state.cultures[ci];
        if is_living_culture(c) {
            continue;
        }
        if c.pinned && c.primary_language_id > 0 && retained_by_id.contains_key(&c.primary_language_id) {
            let nb = languages[retained_by_id[&c.primary_language_id]].namebase_id.clone();
            state.cultures[ci].namebase_id = nb;
            continue;
        }
        let base = resolve_namebase_by_id(state, &c.namebase_id).clone();
        let lang_status = if c.status == Some(CultureStatus::Subsumed) || c.expansionism >= 1.15 {
            LanguageStatus::Liturgical
        } else {
            LanguageStatus::Extinct
        };
        let culture_type = c.culture_type;
        let culture_id = c.id;
        let id = ids.alloc();
        let name = generate_language_name(
            &base,
            &mut rng,
            &mut used_names,
            &LanguageNamingOptions {
                kind: Some(LanguageKind::Language),
                status: Some(lang_status),
                parent_name: None,
                culture_type: Some(culture_type),
            },
        );
        languages.push(Language {
            id,
            name,
            kind: LanguageKind::Language,
            status: lang_status,
            parent_language_id: None,
            namebase_id: base.id.clone(),
            origin_culture_id: Some(culture_id),
            color_hex: pick_palette_color(&mut palette_counts, (id - 1) as usize).to_string(),
            pinned: false,
        });
        state.cultures[ci].primary_language_id = id;
        state.cultures[ci].namebase_id = base.id.clone();
    }
    // Pass 2: Group living cultures that still need a primaryLanguageId by namebaseId
    let mut groups: fmg_js::JsMap<String, Vec<usize>> = fmg_js::collections::js_map();
    for ci in 0..state.cultures.len() {
        let c = &state.cultures[ci];
        if !is_living_culture(c) {
            continue;
        }
        if c.pinned && c.primary_language_id > 0 && retained_by_id.contains_key(&c.primary_language_id) {
            let nb = languages[retained_by_id[&c.primary_language_id]].namebase_id.clone();
            state.cultures[ci].namebase_id = nb;
            continue;
        }
        groups.entry(c.namebase_id.clone()).or_default().push(ci);
    }
    let mut sorted_group_keys: Vec<String> = groups.keys().cloned().collect();
    fmg_js::sort::sort_default_str(&mut sorted_group_keys);
    for nb_id in &sorted_group_keys {
        let mut group = groups.get(nb_id).unwrap().clone();
        {
            let cultures = &state.cultures;
            fmg_js::sort::v8_sort_copy(&mut group, |ai, bi| {
                let a = &cultures[ai];
                let b = &cultures[bi];
                let d = b.expansionism - a.expansionism;
                if fmg_js::truthy(d) {
                    d
                } else {
                    a.id as f64 - b.id as f64
                }
            });
        }
        let base = resolve_namebase_by_id(state, nb_id).clone();

        if group.len() == 1 {
            let ci = group[0];
            let c_exp = state.cultures[ci].expansionism;
            let c_type = state.cultures[ci].culture_type;
            let c_id = state.cultures[ci].id;
            let mut parent_id: Option<u32> = None;
            let mut root_name: Option<String> = None;

            if c_exp >= 1.15 && rng.next() < 0.45 {
                let living_name = generate_language_name(
                    &base,
                    &mut rng,
                    &mut used_names,
                    &LanguageNamingOptions {
                        kind: Some(LanguageKind::Language),
                        status: Some(LanguageStatus::Living),
                        parent_name: None,
                        culture_type: Some(c_type),
                    },
                );
                let classical_name = generate_language_name(
                    &base,
                    &mut rng,
                    &mut used_names,
                    &LanguageNamingOptions {
                        kind: Some(LanguageKind::Language),
                        status: Some(LanguageStatus::Liturgical),
                        parent_name: Some(living_name.clone()),
                        culture_type: None,
                    },
                );
                let classical_id = ids.alloc();
                languages.push(Language {
                    id: classical_id,
                    name: classical_name,
                    kind: LanguageKind::Language,
                    status: LanguageStatus::Liturgical,
                    parent_language_id: None,
                    namebase_id: base.id.clone(),
                    origin_culture_id: Some(c_id),
                    color_hex: pick_palette_color(&mut palette_counts, (classical_id - 1) as usize).to_string(),
                    pinned: false,
                });
                parent_id = Some(classical_id);
                root_name = Some(living_name);
            }

            let id = ids.alloc();
            let name = match root_name {
                Some(r) => r,
                None => generate_language_name(
                    &base,
                    &mut rng,
                    &mut used_names,
                    &LanguageNamingOptions {
                        kind: Some(LanguageKind::Language),
                        status: Some(LanguageStatus::Living),
                        parent_name: None,
                        culture_type: Some(c_type),
                    },
                ),
            };
            languages.push(Language {
                id,
                name,
                kind: LanguageKind::Language,
                status: LanguageStatus::Living,
                parent_language_id: parent_id,
                namebase_id: base.id.clone(),
                origin_culture_id: Some(c_id),
                color_hex: pick_palette_color(&mut palette_counts, (id - 1) as usize).to_string(),
                pinned: false,
            });
            state.cultures[ci].primary_language_id = id;
            state.cultures[ci].namebase_id = base.id.clone();
            continue;
        }

        // Multiple cultures sharing a Namebase sound preset: create a shared parent (classical or living)
        let lead = group[0];
        let lead_id = state.cultures[lead].id;
        let use_classical_parent = rng.next() < 0.6;
        let base_tongue_name = generate_language_name(
            &base,
            &mut rng,
            &mut used_names,
            &LanguageNamingOptions {
                kind: Some(LanguageKind::Language),
                status: Some(LanguageStatus::Living),
                parent_name: None,
                culture_type: Some(state.cultures[lead].culture_type),
            },
        );

        // `parentLang`: (id, name, status).
        let parent_lang: (u32, String, LanguageStatus);
        let start_idx: usize;

        if use_classical_parent {
            let classical_name = generate_language_name(
                &base,
                &mut rng,
                &mut used_names,
                &LanguageNamingOptions {
                    kind: Some(LanguageKind::Language),
                    status: Some(LanguageStatus::Liturgical),
                    parent_name: Some(base_tongue_name.clone()),
                    culture_type: None,
                },
            );
            let classical_id = ids.alloc();
            let lang = Language {
                id: classical_id,
                name: classical_name,
                kind: LanguageKind::Language,
                status: LanguageStatus::Liturgical,
                parent_language_id: None,
                namebase_id: base.id.clone(),
                origin_culture_id: Some(lead_id),
                color_hex: pick_palette_color(&mut palette_counts, (classical_id - 1) as usize).to_string(),
                pinned: false,
            };
            parent_lang = (lang.id, lang.name.clone(), lang.status);
            languages.push(lang);

            let lead_lang_id = ids.alloc();
            languages.push(Language {
                id: lead_lang_id,
                name: base_tongue_name.clone(),
                kind: LanguageKind::Language,
                status: LanguageStatus::Living,
                parent_language_id: Some(classical_id),
                namebase_id: base.id.clone(),
                origin_culture_id: Some(lead_id),
                color_hex: pick_palette_color(&mut palette_counts, (lead_lang_id - 1) as usize).to_string(),
                pinned: false,
            });
            state.cultures[lead].primary_language_id = lead_lang_id;
            state.cultures[lead].namebase_id = base.id.clone();
            start_idx = 1;
        } else {
            let parent_id = ids.alloc();
            let lang = Language {
                id: parent_id,
                name: base_tongue_name.clone(),
                kind: LanguageKind::Language,
                status: LanguageStatus::Living,
                parent_language_id: None,
                namebase_id: base.id.clone(),
                origin_culture_id: Some(lead_id),
                color_hex: pick_palette_color(&mut palette_counts, (parent_id - 1) as usize).to_string(),
                pinned: false,
            };
            parent_lang = (lang.id, lang.name.clone(), lang.status);
            languages.push(lang);
            state.cultures[lead].primary_language_id = parent_id;
            state.cultures[lead].namebase_id = base.id.clone();
            start_idx = 1;
        }

        // `assignedInGroup`: (culture index, langId).
        let mut assigned_in_group: Vec<(usize, u32)> = vec![(lead, state.cultures[lead].primary_language_id)];

        for &ci in &group[start_idx..] {
            let c_id = state.cultures[ci].id;
            let c_type = state.cultures[ci].culture_type;
            let neighbors = culture_adj.get(&c_id);
            let shared_candidate = assigned_in_group
                .iter()
                .find(|(pci, _)| {
                    let prev = &state.cultures[*pci];
                    prev.culture_type == c_type && neighbors.is_some_and(|nb| nb.contains(&prev.id))
                })
                .copied();
            if let Some((_, shared_lang_id)) = shared_candidate {
                if rng.next() < 0.35 {
                    state.cultures[ci].primary_language_id = shared_lang_id;
                    state.cultures[ci].namebase_id = base.id.clone();
                    assigned_in_group.push((ci, shared_lang_id));
                    continue;
                }
            }

            let dialect_id = ids.alloc();
            let dialect_parent_id =
                if parent_lang.2 == LanguageStatus::Living { parent_lang.0 } else { state.cultures[lead].primary_language_id };
            let dialect_parent_name =
                if parent_lang.2 == LanguageStatus::Living { parent_lang.1.clone() } else { base_tongue_name.clone() };
            let dialect_name = generate_language_name(
                &base,
                &mut rng,
                &mut used_names,
                &LanguageNamingOptions {
                    kind: Some(LanguageKind::Dialect),
                    status: Some(LanguageStatus::Living),
                    parent_name: Some(dialect_parent_name),
                    culture_type: Some(c_type),
                },
            );
            languages.push(Language {
                id: dialect_id,
                name: dialect_name,
                kind: LanguageKind::Dialect,
                status: LanguageStatus::Living,
                parent_language_id: Some(dialect_parent_id),
                namebase_id: base.id.clone(),
                origin_culture_id: Some(c_id),
                color_hex: pick_palette_color(&mut palette_counts, (dialect_id - 1) as usize).to_string(),
                pinned: false,
            });
            state.cultures[ci].primary_language_id = dialect_id;
            state.cultures[ci].namebase_id = base.id.clone();
            assigned_in_group.push((ci, dialect_id));
        }
    }
    // Attach optional border-contact secondaryLanguageIds for minority cultures adjacent to major cultures
    let mut culture_by_id: FxHashMap<u32, usize> = FxHashMap::default();
    for (i, c) in state.cultures.iter().enumerate() {
        culture_by_id.insert(c.id, i);
    }
    let mut lang_by_id: FxHashMap<u32, usize> = FxHashMap::default();
    for (i, l) in languages.iter().enumerate() {
        lang_by_id.insert(l.id, i);
    }
    SeedLanguagesRetainWithAncestors { culture_adj, culture_by_id, lang_by_id, languages }
}
