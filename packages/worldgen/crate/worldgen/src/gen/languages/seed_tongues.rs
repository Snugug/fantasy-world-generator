//! Part of retain-with-ancestors.ts: the tongues seeded for cultures without a kept language —
//! classical/extinct tongues for the non-living cultures, then the living cultures grouped by
//! namebase: a lone culture's own language (sometimes under a classical parent), or a shared
//! parent tongue with each further culture speaking a dialect of it, or sharing a neighbour's.

use super::resolve_culture_language_namebase::{pick_palette_color, resolve_namebase_by_id};
use crate::core::{is_living_culture, CultureStatus, CultureType, Language, LanguageKind, LanguageStatus, Namebase, Prng, WorldState, LANGUAGE_PALETTE};
use crate::gen::naming::{generate_language_name, LanguageNamingOptions, NameSet};
use rustc_hash::{FxHashMap, FxHashSet};

/// `allocLanguageId`.
pub(super) struct IdAllocator {
    pub(super) next: u32,
    pub(super) reserved: FxHashSet<u32>,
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

/// The languages so far and what seeding more draws on: the RNG, ids, names and palette use.
pub(super) struct LanguageSeeder {
    pub(super) rng: Prng,
    pub(super) ids: IdAllocator,
    pub(super) used_names: NameSet,
    pub(super) palette_counts: [i32; LANGUAGE_PALETTE.len()],
    pub(super) languages: Vec<Language>,
}

/// A new language's place: its kind and status, parent language, namebase and origin culture.
struct Tongue<'a> {
    kind: LanguageKind,
    status: LanguageStatus,
    parent: Option<u32>,
    base: &'a Namebase,
    origin: u32,
}

impl LanguageSeeder {
    fn name(&mut self, base: &Namebase, kind: LanguageKind, status: LanguageStatus, parent_name: Option<String>, culture_type: Option<CultureType>) -> String {
        let options = LanguageNamingOptions { kind: Some(kind), status: Some(status), parent_name, culture_type };
        generate_language_name(base, &mut self.rng, &mut self.used_names, &options)
    }

    fn push(&mut self, id: u32, name: String, t: Tongue<'_>) {
        self.languages.push(Language {
            id,
            name,
            kind: t.kind,
            status: t.status,
            parent_language_id: t.parent,
            namebase_id: t.base.id.clone(),
            origin_culture_id: Some(t.origin),
            color_hex: pick_palette_color(&mut self.palette_counts, (id - 1) as usize).to_string(),
            pinned: false,
        });
    }

    /// A culture speaks language `id` of namebase `base`.
    fn assign(state: &mut WorldState, ci: usize, id: u32, base: &Namebase) {
        state.cultures[ci].primary_language_id = id;
        state.cultures[ci].namebase_id = base.id.clone();
    }

    /// Pass 1: Seed non-living (extinct / subsumed) cultures' classical/extinct tongues first.
    pub(super) fn seed_non_living(&mut self, state: &mut WorldState, retained_by_id: &FxHashMap<u32, usize>) {
        for ci in 0..state.cultures.len() {
            let c = &state.cultures[ci];
            if is_living_culture(c) || self.keeps_retained(state, ci, retained_by_id) {
                continue;
            }
            let c = &state.cultures[ci];
            let base = resolve_namebase_by_id(state, &c.namebase_id).clone();
            let lang_status = if c.status == Some(CultureStatus::Subsumed) || c.expansionism >= 1.15 {
                LanguageStatus::Liturgical
            } else {
                LanguageStatus::Extinct
            };
            let (culture_type, culture_id) = (c.culture_type, c.id);
            let id = self.ids.alloc();
            let name = self.name(&base, LanguageKind::Language, lang_status, None, Some(culture_type));
            self.push(id, name, Tongue { kind: LanguageKind::Language, status: lang_status, parent: None, base: &base, origin: culture_id });
            Self::assign(state, ci, id, &base);
        }
    }

    /// A pinned culture whose primary language was kept takes that language's namebase.
    fn keeps_retained(&self, state: &mut WorldState, ci: usize, retained_by_id: &FxHashMap<u32, usize>) -> bool {
        let c = &state.cultures[ci];
        if c.pinned && c.primary_language_id > 0 && retained_by_id.contains_key(&c.primary_language_id) {
            let nb = self.languages[retained_by_id[&c.primary_language_id]].namebase_id.clone();
            state.cultures[ci].namebase_id = nb;
            return true;
        }
        false
    }

    /// Pass 2: Group living cultures that still need a primaryLanguageId by namebaseId, in namebase id order.
    pub(super) fn seed_living(&mut self, state: &mut WorldState, retained_by_id: &FxHashMap<u32, usize>, culture_adj: &FxHashMap<u32, FxHashSet<u32>>) {
        let mut groups: std::collections::BTreeMap<String, Vec<usize>> = Default::default();
        for ci in 0..state.cultures.len() {
            if !is_living_culture(&state.cultures[ci]) || self.keeps_retained(state, ci, retained_by_id) {
                continue;
            }
            groups.entry(state.cultures[ci].namebase_id.clone()).or_default().push(ci);
        }
        for (nb_id, mut group) in groups {
            let cultures = &state.cultures;
            group.sort_by(|&ai, &bi| cultures[bi].expansionism.total_cmp(&cultures[ai].expansionism).then(cultures[ai].id.cmp(&cultures[bi].id)));
            let base = resolve_namebase_by_id(state, &nb_id).clone();
            if group.len() == 1 {
                self.seed_lone_culture(state, group[0], &base);
            } else {
                self.seed_shared_group(state, &group, &base, culture_adj);
            }
        }
    }

    /// A culture alone on its namebase: its own living language, an expansive one sometimes
    /// descended from a classical tongue of the same root.
    fn seed_lone_culture(&mut self, state: &mut WorldState, ci: usize, base: &Namebase) {
        let c = &state.cultures[ci];
        let (c_exp, c_type, c_id) = (c.expansionism, c.culture_type, c.id);
        let mut parent_id: Option<u32> = None;
        let mut root_name: Option<String> = None;
        if c_exp >= 1.15 && self.rng.next() < 0.45 {
            let living_name = self.name(base, LanguageKind::Language, LanguageStatus::Living, None, Some(c_type));
            let classical_name = self.name(base, LanguageKind::Language, LanguageStatus::Liturgical, Some(living_name.clone()), None);
            let classical_id = self.ids.alloc();
            let tongue = Tongue { kind: LanguageKind::Language, status: LanguageStatus::Liturgical, parent: None, base, origin: c_id };
            self.push(classical_id, classical_name, tongue);
            parent_id = Some(classical_id);
            root_name = Some(living_name);
        }
        let id = self.ids.alloc();
        let name = match root_name {
            Some(r) => r,
            None => self.name(base, LanguageKind::Language, LanguageStatus::Living, None, Some(c_type)),
        };
        self.push(id, name, Tongue { kind: LanguageKind::Language, status: LanguageStatus::Living, parent: parent_id, base, origin: c_id });
        Self::assign(state, ci, id, base);
    }

    /// Multiple cultures sharing a Namebase sound preset: create a shared parent (classical or
    /// living) spoken by the lead culture; returns the parent `(id, name, status)` and the base
    /// tongue's name.
    fn seed_group_parent(&mut self, state: &mut WorldState, lead: usize, base: &Namebase) -> ((u32, String, LanguageStatus), String) {
        let lead_id = state.cultures[lead].id;
        let use_classical_parent = self.rng.next() < 0.6;
        let base_tongue_name = self.name(base, LanguageKind::Language, LanguageStatus::Living, None, Some(state.cultures[lead].culture_type));
        let living = |parent| Tongue { kind: LanguageKind::Language, status: LanguageStatus::Living, parent, base, origin: lead_id };
        if use_classical_parent {
            let classical_name = self.name(base, LanguageKind::Language, LanguageStatus::Liturgical, Some(base_tongue_name.clone()), None);
            let classical_id = self.ids.alloc();
            let parent_lang = (classical_id, classical_name.clone(), LanguageStatus::Liturgical);
            let tongue = Tongue { kind: LanguageKind::Language, status: LanguageStatus::Liturgical, parent: None, base, origin: lead_id };
            self.push(classical_id, classical_name, tongue);
            let lead_lang_id = self.ids.alloc();
            self.push(lead_lang_id, base_tongue_name.clone(), living(Some(classical_id)));
            Self::assign(state, lead, lead_lang_id, base);
            (parent_lang, base_tongue_name)
        } else {
            let parent_id = self.ids.alloc();
            let parent_lang = (parent_id, base_tongue_name.clone(), LanguageStatus::Living);
            self.push(parent_id, base_tongue_name.clone(), living(None));
            Self::assign(state, lead, parent_id, base);
            (parent_lang, base_tongue_name)
        }
    }

    /// The lead culture speaks the group's parent tongue (or its living daughter); each further
    /// culture shares a same-type neighbour's language now and then, else speaks a dialect.
    fn seed_shared_group(&mut self, state: &mut WorldState, group: &[usize], base: &Namebase, culture_adj: &FxHashMap<u32, FxHashSet<u32>>) {
        let lead = group[0];
        let (parent_lang, base_tongue_name) = self.seed_group_parent(state, lead, base);
        // `assignedInGroup`: (culture index, langId).
        let mut assigned_in_group: Vec<(usize, u32)> = vec![(lead, state.cultures[lead].primary_language_id)];
        for &ci in &group[1..] {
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
                if self.rng.next() < 0.35 {
                    Self::assign(state, ci, shared_lang_id, base);
                    assigned_in_group.push((ci, shared_lang_id));
                    continue;
                }
            }
            let dialect_id = self.ids.alloc();
            let living_parent = parent_lang.2 == LanguageStatus::Living;
            let dialect_parent_id = if living_parent { parent_lang.0 } else { state.cultures[lead].primary_language_id };
            let dialect_parent_name = if living_parent { parent_lang.1.clone() } else { base_tongue_name.clone() };
            let dialect_name = self.name(base, LanguageKind::Dialect, LanguageStatus::Living, Some(dialect_parent_name), Some(c_type));
            let tongue = Tongue { kind: LanguageKind::Dialect, status: LanguageStatus::Living, parent: Some(dialect_parent_id), base, origin: c_id };
            self.push(dialect_id, dialect_name, tongue);
            Self::assign(state, ci, dialect_id, base);
            assigned_in_group.push((ci, dialect_id));
        }
    }
}
