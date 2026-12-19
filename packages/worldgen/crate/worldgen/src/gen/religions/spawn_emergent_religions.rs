//! The ids, names, colors and hearths the religions have taken, emergent ones included.

use super::religion_lookups::{build_naming_context, pick_palette_color, resolve_namebase_for_culture};
use super::seed_founding_religions::round_fixed;
use super::spawn_syncretic_religions::spawn_syncretic_religions;
use crate::core::{
    AdministrativeTier, Prng, Religion, ReligionExclusivity, ReligionForm, ReligionOriginKind, ReligionOutreach, Settlement,
    WorldState,
};
use crate::core::geo::haversine_meters;
use crate::gen::naming::{generate_deity_set, generate_religion_name, generate_religion_tenets};
use crate::gen::settlement_graph::SettlementGraph;
use fmg_js::JsObject;
use rustc_hash::FxHashSet;
use std::collections::BTreeMap;

pub(super) fn key_num(k: &str) -> f64 {
    crate::parse_num(k)
}

/// The ids, names, colors and hearths the religions have taken, emergent ones included.
pub(super) struct EmergenceRoster {
    used_ids: FxHashSet<u32>,
    pub(super) used_names: FxHashSet<String>,
    pub(super) used_colors: FxHashSet<String>,
    pub(super) used_hearths: FxHashSet<u32>,
    next_id: u32,
}

impl EmergenceRoster {
    fn new(religions: &[Religion]) -> Self {
        EmergenceRoster {
            used_ids: religions.iter().map(|r| r.id).collect(),
            used_names: religions.iter().map(|r| r.name.clone()).collect(),
            used_colors: religions.iter().map(|r| r.color_hex.to_lowercase()).collect(),
            used_hearths: religions.iter().map(|r| r.center_settlement_id).collect(),
            next_id: 1,
        }
    }

    /// The lowest id not yet used, now used.
    pub(super) fn alloc_id(&mut self) -> u32 {
        while self.used_ids.contains(&self.next_id) {
            self.next_id += 1;
        }
        self.used_ids.insert(self.next_id);
        let id = self.next_id;
        self.next_id += 1;
        id
    }
}

pub fn spawn_emergent_religions(
    state: &WorldState,
    graph: &SettlementGraph,
    religions: &mut Vec<Religion>,
    pass1_shares: &[JsObject<f64>],
    rng: &mut Prng,
) -> bool {
    let settlements = &state.settlements;
    if settlements.len() < 10 {
        return false;
    }

    let mut roster = EmergenceRoster::new(religions);
    // 1. Schisms (0..2)
    let schism_spawned = spawn_schisms(state, graph, religions, pass1_shares, &mut roster, rng);
    // 2. Syncretic branches (0..2)
    let syncretic_spawned = spawn_syncretic_religions(state, graph, religions, pass1_shares, &mut roster, rng);
    schism_spawned || syncretic_spawned
}

/// Up to two schisms of the widest-held original sovereign and pantheon religions. Returns
/// whether any was founded.
fn spawn_schisms(
    state: &WorldState,
    graph: &SettlementGraph,
    religions: &mut Vec<Religion>,
    pass1_shares: &[JsObject<f64>],
    roster: &mut EmergenceRoster,
    rng: &mut Prng,
) -> bool {
    let settlements = &state.settlements;
    let schism_parents = rank_schism_parents(religions, &plurality_counts(settlements, pass1_shares));

    let mut schism_count = 0;
    for pi in schism_parents {
        if schism_count >= 2 {
            break;
        }
        let parent = religions[pi].clone();
        let Some(&p_hearth_idx) = graph.idx_by_id.get(&parent.center_settlement_id) else {
            continue;
        };
        let p_hearth = &settlements[p_hearth_idx];

        let Some(bc) = pick_schism_hearth(state, pass1_shares, &roster.used_hearths, &parent, p_hearth) else {
            continue;
        };
        found_schism(state, roster, religions, &parent, &settlements[bc], rng);
        schism_count += 1;
    }
    schism_count > 0
}

/// How many settlements each religion holds the largest share of.
fn plurality_counts(settlements: &[Settlement], pass1_shares: &[JsObject<f64>]) -> BTreeMap<u32, f64> {
    let mut plurality_counts: BTreeMap<u32, f64> = BTreeMap::new();
    for i in 0..settlements.len() {
        let mut best_rid = 0.0;
        let mut best_share = 0.0;
        for (k, &v) in pass1_shares[i].iter() {
            if v > best_share {
                best_share = v;
                best_rid = key_num(&k);
            }
        }
        if best_rid > 0.0 {
            *plurality_counts.entry(best_rid as u32).or_insert(0.0) += 1.0;
        }
    }
    plurality_counts
}

/// The original sovereign and pantheon religions leading eight or more settlements, widest first.
fn rank_schism_parents(religions: &[Religion], plurality_counts: &BTreeMap<u32, f64>) -> Vec<usize> {
    let count_of = |id: u32| plurality_counts.get(&id).copied().unwrap_or(0.0);

    let mut schism_parents: Vec<usize> = (0..religions.len())
        .filter(|&i| {
            let r = &religions[i];
            matches!(r.form, ReligionForm::Sovereign | ReligionForm::Pantheon)
                && r.origin_kind == ReligionOriginKind::Original
                && count_of(r.id) >= 8.0
        })
        .collect();
    schism_parents.sort_by(|&a, &b| count_of(religions[b].id).total_cmp(&count_of(religions[a].id)));
    schism_parents
}

/// The free city or seat where `parent` holds 30% or more that scores highest for a schism: far
/// from the parent's hearth `p_hearth` or under another polity.
fn pick_schism_hearth(
    state: &WorldState,
    pass1_shares: &[JsObject<f64>],
    used_hearths: &FxHashSet<u32>,
    parent: &Religion,
    p_hearth: &Settlement,
) -> Option<usize> {
    let settlements = &state.settlements;
    let radius = state.meta.planet_radius_meters;
    let mut best_cand: Option<usize> = None;
    let mut best_score = f64::NEG_INFINITY;
    for (i, s) in settlements.iter().enumerate() {
        if used_hearths.contains(&s.id) {
            continue;
        }
        let share = pass1_shares[i].get_num(parent.id as f64).copied().unwrap_or(0.0);
        if share < 0.3 {
            continue;
        }
        if s.population < 5_000.0
            && s.administrative_tier != AdministrativeTier::Capital
            && s.administrative_tier != AdministrativeTier::Provincial
        {
            continue;
        }
        let dist_km = haversine_meters(p_hearth.lon, p_hearth.lat, s.lon, s.lat, radius) / 1000.0;
        let foreign_polity = s.polity_id != p_hearth.polity_id;
        if dist_km < 260.0 && !foreign_polity {
            continue;
        }
        let score = dist_km * 0.6 + s.population.sqrt() * 1.4 + (if foreign_polity { 220.0 } else { 0.0 }) + share * 180.0;
        if score > best_score {
            best_score = score;
            best_cand = Some(i);
        }
    }
    best_cand
}

/// Founds a schism of `parent` at `best_cand`.
fn found_schism(
    state: &WorldState,
    roster: &mut EmergenceRoster,
    religions: &mut Vec<Religion>,
    parent: &Religion,
    best_cand: &Settlement,
    rng: &mut Prng,
) {
    roster.used_hearths.insert(best_cand.id);
    let id = roster.alloc_id();
    let namebase = resolve_namebase_for_culture(state, Some(best_cand.culture_id));
    let mut ctx = build_naming_context(state, best_cand);
    ctx.parent_name = Some(parent.name.clone());
    let deities = generate_deity_set(&namebase, parent.form, rng, &ctx);
    let name =
        generate_religion_name(&namebase, parent.form, ReligionOriginKind::Schism, &deities, rng, &ctx, Some(&mut roster.used_names));
    let exclusivity = if parent.exclusivity == ReligionExclusivity::Exclusive {
        ReligionExclusivity::Exclusive
    } else {
        ReligionExclusivity::Pluralist
    };
    let outreach: ReligionOutreach = parent.outreach;
    let tenets = generate_religion_tenets(parent.form, exclusivity, outreach, rng, &ctx);
    let mut avoid = FxHashSet::default();
    avoid.insert(parent.color_hex.to_lowercase());
    let color_hex = pick_palette_color(&mut roster.used_colors, &avoid, (id - 1) as usize);

    religions.push(Religion {
        id,
        name,
        form: parent.form,
        exclusivity,
        outreach,
        origin_kind: ReligionOriginKind::Schism,
        parent_religion_id: Some(parent.id),
        secondary_parent_religion_id: None,
        deities,
        tenets,
        center_settlement_id: best_cand.id,
        holy_site_settlement_ids: Vec::new(),
        origin_culture_id: if best_cand.culture_id > 0 { Some(best_cand.culture_id) } else { None },
        expansionism: round_fixed(f64::max(0.75, parent.expansionism * 0.92), 3),
        color_hex,
        is_cult: false,
        pinned: false,
        liturgical_language_id: None,
    });
}
