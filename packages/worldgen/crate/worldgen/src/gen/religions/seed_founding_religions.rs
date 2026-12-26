//! Seed founding religions helpers (`round_fixed`, `seed_founding_religions`) for religions.

use super::religion_lookups::{build_naming_context, pick_palette_color, resolve_namebase_for_culture, settlement_has_harbor};
use super::pick_paradigm_for_hearth::{pick_paradigm_for_hearth, roll_levers};
use crate::core::{
    AdministrativeTier, Polity, Prng, Religion, ReligionExclusivity, ReligionForm, ReligionOriginKind, ReligionOutreach,
    Settlement, WorldState,
};
use crate::core::geo::haversine_meters;
use crate::gen::naming::{generate_deity_set, generate_religion_name, generate_religion_tenets};
use crate::gen::settlement_graph::SettlementGraph;
use rustc_hash::{FxHashMap, FxHashSet};
use std::collections::{BTreeMap, BTreeSet};

/// `Number(x.toFixed(digits))`.
pub(crate) fn round_fixed(x: f64, digits: u32) -> f64 {
    crate::round_to(x, digits)
}

/// The religions seeded so far and the ids, names, colors and hearths they have taken.
struct ReligionRoster {
    religions: Vec<Religion>,
    reserved_ids: FxHashSet<u32>,
    used_names: FxHashSet<String>,
    used_colors: FxHashSet<String>,
    used_hearths: BTreeSet<u32>,
    form_counts: FxHashMap<ReligionForm, f64>,
    next_id: u32,
}

impl ReligionRoster {
    /// Starts from the pinned religions whose hearth is still a settlement of the graph.
    fn from_pinned(state: &WorldState, graph: &SettlementGraph) -> Self {
        let religions: Vec<Religion> = state
            .religions
            .iter()
            .filter(|r| r.pinned && graph.idx_by_id.contains_key(&r.center_settlement_id))
            .cloned()
            .collect();
        let reserved_ids: FxHashSet<u32> = religions.iter().map(|r| r.id).collect();
        let used_names: FxHashSet<String> = religions.iter().map(|r| r.name.clone()).collect();
        let used_colors: FxHashSet<String> = religions.iter().map(|r| r.color_hex.to_lowercase()).collect();
        let used_hearths: BTreeSet<u32> = religions.iter().map(|r| r.center_settlement_id).collect();
        let mut form_counts: FxHashMap<ReligionForm, f64> = FxHashMap::default();
        for r in &religions {
            *form_counts.entry(r.form).or_insert(0.0) += 1.0;
        }
        ReligionRoster { religions, reserved_ids, used_names, used_colors, used_hearths, form_counts, next_id: 1 }
    }

    /// The lowest id not yet reserved, now reserved.
    fn alloc_id(&mut self) -> u32 {
        while self.reserved_ids.contains(&self.next_id) {
            self.next_id += 1;
        }
        self.reserved_ids.insert(self.next_id);
        let id = self.next_id;
        self.next_id += 1;
        id
    }
}

/// Each settlement's distance to the nearest hearth so far, in km.
struct HearthDistances {
    min_hearth_dist_km: Vec<f64>,
    radius: f64,
}

impl HearthDistances {
    /// Lowers each settlement's distance to that of a new hearth at (`hlon`, `hlat`) if nearer.
    fn add_hearth(&mut self, settlements: &[Settlement], hlon: f64, hlat: f64) {
        let (min_hearth_dist_km, radius) = (&mut self.min_hearth_dist_km, self.radius);
        for (i, s) in settlements.iter().enumerate() {
            let km = haversine_meters(s.lon, s.lat, hlon, hlat, radius) / 1000.0;
            if km < min_hearth_dist_km[i] {
                min_hearth_dist_km[i] = km;
            }
        }
    }
}

pub fn seed_founding_religions(state: &WorldState, graph: &SettlementGraph, rng: &mut Prng) -> Vec<Religion> {
    let settlements = &state.settlements;
    let mut roster = ReligionRoster::from_pinned(state, graph);

    if settlements.is_empty() {
        return roster.religions;
    }

    let s_len = settlements.len() as f64;
    let target_founding = f64::min(
        s_len,
        f64::max(
            f64::min(4.0, s_len),
            f64::min(10.0, (state.polities.len() as f64 * 0.65 + state.cultures.len() as f64 * 0.25).round()),
        ),
    );

    let polity_by_id: BTreeMap<u32, &Polity> = state.polities.iter().map(|p| (p.id, p)).collect();
    let radius = state.meta.planet_radius_meters;

    let non_mystery_existing = roster.religions.iter().filter(|r| r.form != ReligionForm::Mystery).count() as f64;
    let to_add_founding = f64::max(0.0, target_founding - non_mystery_existing);
    let mut distances = HearthDistances { min_hearth_dist_km: vec![f64::INFINITY; settlements.len()], radius };
    for &hid in roster.used_hearths.iter() {
        if let Some(&h_idx) = graph.idx_by_id.get(&hid) {
            let h = &settlements[h_idx];
            distances.add_hearth(settlements, h.lon, h.lat);
        }
    }

    let mut k = 0.0;
    while k < to_add_founding {
        k += 1.0;
        let Some(bi) = pick_founding_hearth(settlements, graph, &roster.used_hearths, &distances.min_hearth_dist_km, rng) else {
            break;
        };
        let best_settlement = &settlements[bi];
        roster.used_hearths.insert(best_settlement.id);
        distances.add_hearth(settlements, best_settlement.lon, best_settlement.lat);
        let polity = polity_by_id.get(&best_settlement.polity_id).copied();
        found_religion(state, &mut roster, best_settlement, polity, rng);
    }

    seed_mystery_orders(state, graph, &mut roster, s_len, rng);
    roster.religions
}

/// The free settlement scoring highest as a hearth: far from the hearths so far, of high tier,
/// populous and well connected, with one draw of jitter each.
fn pick_founding_hearth(
    settlements: &[Settlement],
    graph: &SettlementGraph,
    used_hearths: &BTreeSet<u32>,
    min_hearth_dist_km: &[f64],
    rng: &mut Prng,
) -> Option<usize> {
    let mut best: Option<usize> = None;
    let mut best_score = f64::NEG_INFINITY;

    for (i, s) in settlements.iter().enumerate() {
        if used_hearths.contains(&s.id) {
            continue;
        }
        let min_dist_km = min_hearth_dist_km[i];
        let dist_score = if min_dist_km.is_finite() { f64::min(1200.0, min_dist_km) } else { 900.0 };
        let deg = graph.adj.get(i).map_or(0, |a| a.len()) as f64;
        let tier_bonus = match s.administrative_tier {
            AdministrativeTier::Capital => 140.0,
            AdministrativeTier::Provincial => 120.0,
            AdministrativeTier::Municipal => 85.0,
            AdministrativeTier::None => 45.0,
        };
        let pop_bonus = f64::min(140.0, f64::max(100.0, s.population).sqrt() * 1.1);
        let hub_bonus = f64::min(90.0, deg * 18.0);
        let jitter = rng.range(0.0, 130.0);
        let score = dist_score + tier_bonus + pop_bonus + hub_bonus + jitter;
        if score > best_score {
            best_score = score;
            best = Some(i);
        }
    }
    best
}

/// Founds an original religion at `best_settlement`: its paradigm, levers, deities, name and tenets.
fn found_religion(
    state: &WorldState,
    roster: &mut ReligionRoster,
    best_settlement: &Settlement,
    polity: Option<&Polity>,
    rng: &mut Prng,
) {
    let form = pick_paradigm_for_hearth(state, best_settlement, polity, &roster.form_counts, rng);
    *roster.form_counts.entry(form).or_insert(0.0) += 1.0;

    let (exclusivity, outreach) = roll_levers(form, rng);
    let namebase = resolve_namebase_for_culture(state, Some(best_settlement.culture_id));
    let ctx = build_naming_context(state, best_settlement);
    let deities = generate_deity_set(&namebase, form, rng, &ctx);
    let name =
        generate_religion_name(&namebase, form, ReligionOriginKind::Original, &deities, rng, &ctx, Some(&mut roster.used_names));
    let tenets = generate_religion_tenets(form, exclusivity, outreach, rng, &ctx);
    let id = roster.alloc_id();
    let color_hex = pick_palette_color(&mut roster.used_colors, &FxHashSet::default(), (id - 1) as usize);

    roster.religions.push(Religion {
        id,
        name,
        form,
        exclusivity,
        outreach,
        origin_kind: ReligionOriginKind::Original,
        parent_religion_id: None,
        secondary_parent_religion_id: None,
        deities,
        tenets,
        center_settlement_id: best_settlement.id,
        holy_site_settlement_ids: Vec::new(),
        origin_culture_id: if best_settlement.culture_id > 0 { Some(best_settlement.culture_id) } else { None },
        expansionism: round_fixed(rng.range(0.85, 1.35), 3),
        color_hex,
        is_cult: false,
        pinned: false,
        liturgical_language_id: None,
    });
}

/// Seed 1..3 mystery orders in cosmopolitan/high-traffic cities when world has >= 12 settlements
fn seed_mystery_orders(state: &WorldState, graph: &SettlementGraph, roster: &mut ReligionRoster, s_len: f64, rng: &mut Prng) {
    let settlements = &state.settlements;
    let existing_mysteries = roster.religions.iter().filter(|r| r.form == ReligionForm::Mystery).count() as f64;
    let target_mysteries = if settlements.len() >= 12 {
        crate::math::clamp_nan_hi((s_len / 40.0).floor() + 1.0, 1.0, 3.0)
    } else {
        0.0
    };
    let to_add_mysteries = f64::max(0.0, target_mysteries - existing_mysteries);

    if to_add_mysteries > 0.0 {
        let urban_candidates = rank_mystery_hearths(state, graph, &roster.used_hearths, rng);

        let mut m = 0usize;
        while (m as f64) < to_add_mysteries && m < urban_candidates.len() {
            let hearth = &settlements[urban_candidates[m].0];
            m += 1;
            found_mystery_order(state, roster, hearth, rng);
        }
    }
}

/// The free towns of 2,500 or more by falling urban score (one draw of jitter per settlement).
fn rank_mystery_hearths(
    state: &WorldState,
    graph: &SettlementGraph,
    used_hearths: &BTreeSet<u32>,
    rng: &mut Prng,
) -> Vec<(usize, f64)> {
    let settlements = &state.settlements;
    let mut urban_candidates: Vec<(usize, f64)> = Vec::with_capacity(settlements.len());
    for (idx, s) in settlements.iter().enumerate() {
        let tier = if s.population >= 4_000.0 {
            2.0
        } else if s.population >= 2_500.0 {
            1.0
        } else {
            0.0
        };
        let score = tier
            * (s.population.sqrt()
                + (if settlement_has_harbor(state, s) { 60.0 } else { 0.0 })
                + graph.adj.get(idx).map_or(0, |a| a.len()) as f64 * 18.0
                + s.economy.inequality * 90.0
                + rng.range(0.0, 40.0));
        urban_candidates.push((idx, score));
    }
    let mut urban_candidates: Vec<(usize, f64)> = urban_candidates
        .into_iter()
        .filter(|&(i, _)| settlements[i].population >= 2_500.0 && !used_hearths.contains(&settlements[i].id))
        .collect();
    urban_candidates.sort_by(|a, b| b.1.total_cmp(&a.1));
    urban_candidates
}

/// Founds a syncretic mystery order (a cult) at `hearth`.
fn found_mystery_order(state: &WorldState, roster: &mut ReligionRoster, hearth: &Settlement, rng: &mut Prng) {
    roster.used_hearths.insert(hearth.id);
    let namebase = resolve_namebase_for_culture(state, Some(hearth.culture_id));
    let ctx = build_naming_context(state, hearth);
    let deities = generate_deity_set(&namebase, ReligionForm::Mystery, rng, &ctx);
    let name = generate_religion_name(
        &namebase,
        ReligionForm::Mystery,
        ReligionOriginKind::Original,
        &deities,
        rng,
        &ctx,
        Some(&mut roster.used_names),
    );
    let tenets =
        generate_religion_tenets(ReligionForm::Mystery, ReligionExclusivity::Syncretic, ReligionOutreach::Communal, rng, &ctx);
    let id = roster.alloc_id();
    let color_hex = pick_palette_color(&mut roster.used_colors, &FxHashSet::default(), (id - 1) as usize);

    roster.religions.push(Religion {
        id,
        name,
        form: ReligionForm::Mystery,
        exclusivity: ReligionExclusivity::Syncretic,
        outreach: ReligionOutreach::Communal,
        origin_kind: ReligionOriginKind::Original,
        parent_religion_id: None,
        secondary_parent_religion_id: None,
        deities,
        tenets,
        center_settlement_id: hearth.id,
        holy_site_settlement_ids: Vec::new(),
        origin_culture_id: if hearth.culture_id > 0 { Some(hearth.culture_id) } else { None },
        expansionism: round_fixed(rng.range(0.95, 1.3), 3),
        color_hex,
        is_cult: true,
        pinned: false,
        liturgical_language_id: None,
    });
}
