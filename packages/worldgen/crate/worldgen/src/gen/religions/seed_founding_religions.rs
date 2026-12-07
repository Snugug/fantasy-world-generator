//! Port of packages/generator/src/religions/seed-founding-religions.ts.

use super::ecological_compatibility::{build_naming_context, pick_palette_color, resolve_namebase_for_culture, settlement_has_harbor};
use super::pick_paradigm_for_hearth::{pick_paradigm_for_hearth, roll_levers};
use crate::core::{
    AdministrativeTier, Polity, Prng, Religion, ReligionExclusivity, ReligionForm, ReligionOriginKind, ReligionOutreach,
    WorldState,
};
use crate::gen::det_geo::haversine_meters;
use crate::gen::naming::{generate_deity_set, generate_religion_name, generate_religion_tenets};
use crate::gen::settlement_graph::SettlementGraph;
use fmg_js::{JsMap, JsSet};
use rustc_hash::FxHashSet;

/// `Number(x.toFixed(digits))`.
pub(crate) fn round_fixed(x: f64, digits: u32) -> f64 {
    fmg_js::num::string_to_number(&fmg_js::num::to_fixed(x, digits))
}

pub fn seed_founding_religions(state: &WorldState, graph: &SettlementGraph, rng: &mut Prng) -> Vec<Religion> {
    let settlements = &state.settlements;
    let polities = &state.polities;
    let cultures = &state.cultures;
    let meta = &state.meta;
    let mut religions: Vec<Religion> = state
        .religions
        .iter()
        .filter(|r| r.pinned && graph.idx_by_id.contains_key(&r.center_settlement_id))
        .cloned()
        .collect();

    if settlements.is_empty() {
        return religions;
    }

    let mut reserved_ids: FxHashSet<u32> = religions.iter().map(|r| r.id).collect();
    let mut used_names: FxHashSet<String> = religions.iter().map(|r| r.name.clone()).collect();
    let mut used_colors: FxHashSet<String> = religions.iter().map(|r| r.color_hex.to_lowercase()).collect();
    let mut used_hearths: JsSet<u32> = religions.iter().map(|r| r.center_settlement_id).collect();
    let mut form_counts: JsMap<ReligionForm, f64> = fmg_js::collections::js_map();
    for r in &religions {
        *form_counts.entry(r.form).or_insert(0.0) += 1.0;
    }

    let mut next_id: u32 = 1;
    let mut alloc_id = |reserved_ids: &mut FxHashSet<u32>| -> u32 {
        while reserved_ids.contains(&next_id) {
            next_id += 1;
        }
        reserved_ids.insert(next_id);
        let id = next_id;
        next_id += 1;
        id
    };

    let s_len = settlements.len() as f64;
    let target_founding = fmg_js::min(
        s_len,
        fmg_js::max(
            fmg_js::min(4.0, s_len),
            fmg_js::min(10.0, fmg_js::round(polities.len() as f64 * 0.65 + cultures.len() as f64 * 0.25)),
        ),
    );

    let polity_by_id: JsMap<u32, &Polity> = polities.iter().map(|p| (p.id, p)).collect();
    let radius = meta.planet_radius_meters;

    let non_mystery_existing = religions.iter().filter(|r| r.form != ReligionForm::Mystery).count() as f64;
    let to_add_founding = fmg_js::max(0.0, target_founding - non_mystery_existing);
    let mut min_hearth_dist_km = vec![f64::INFINITY; settlements.len()];
    let update_min_hearth_dist = |min_hearth_dist_km: &mut Vec<f64>, hlon: f64, hlat: f64| {
        for (i, s) in settlements.iter().enumerate() {
            let km = haversine_meters(s.lon, s.lat, hlon, hlat, radius) / 1000.0;
            if km < min_hearth_dist_km[i] {
                min_hearth_dist_km[i] = km;
            }
        }
    };
    for &hid in used_hearths.iter() {
        if let Some(&h_idx) = graph.idx_by_id.get(&hid) {
            let h = &settlements[h_idx];
            update_min_hearth_dist(&mut min_hearth_dist_km, h.lon, h.lat);
        }
    }

    let mut k = 0.0;
    while k < to_add_founding {
        k += 1.0;
        let mut best: Option<usize> = None;
        let mut best_score = f64::NEG_INFINITY;

        for (i, s) in settlements.iter().enumerate() {
            if used_hearths.contains(&s.id) {
                continue;
            }
            let min_dist_km = min_hearth_dist_km[i];
            let dist_score = if min_dist_km.is_finite() { fmg_js::min(1200.0, min_dist_km) } else { 900.0 };
            let deg = graph.adj.get(i).map_or(0, |a| a.len()) as f64;
            let tier_bonus = match s.administrative_tier {
                AdministrativeTier::Capital => 140.0,
                AdministrativeTier::Provincial => 120.0,
                AdministrativeTier::Municipal => 85.0,
                AdministrativeTier::None => 45.0,
            };
            let pop_bonus = fmg_js::min(140.0, fmg_js::max(100.0, s.population).sqrt() * 1.1);
            let hub_bonus = fmg_js::min(90.0, deg * 18.0);
            let jitter = rng.range(0.0, 130.0);
            let score = dist_score + tier_bonus + pop_bonus + hub_bonus + jitter;
            if score > best_score {
                best_score = score;
                best = Some(i);
            }
        }

        let Some(bi) = best else {
            break;
        };
        let best_settlement = &settlements[bi];
        used_hearths.insert(best_settlement.id);
        update_min_hearth_dist(&mut min_hearth_dist_km, best_settlement.lon, best_settlement.lat);

        let polity = polity_by_id.get(&best_settlement.polity_id).copied();
        let form = pick_paradigm_for_hearth(state, best_settlement, polity, &form_counts, rng);
        *form_counts.entry(form).or_insert(0.0) += 1.0;

        let (exclusivity, outreach) = roll_levers(form, rng);
        let namebase = resolve_namebase_for_culture(state, Some(best_settlement.culture_id));
        let ctx = build_naming_context(state, best_settlement);
        let deities = generate_deity_set(&namebase, form, rng, &ctx);
        let name =
            generate_religion_name(&namebase, form, ReligionOriginKind::Original, &deities, rng, &ctx, Some(&mut used_names));
        let tenets = generate_religion_tenets(form, exclusivity, outreach, rng, &ctx);
        let id = alloc_id(&mut reserved_ids);
        let color_hex = pick_palette_color(&mut used_colors, &FxHashSet::default(), (id - 1) as usize);

        religions.push(Religion {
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

    // Seed 1..3 mystery orders in cosmopolitan/high-traffic cities when world has >= 12 settlements
    let existing_mysteries = religions.iter().filter(|r| r.form == ReligionForm::Mystery).count() as f64;
    let target_mysteries = if settlements.len() >= 12 {
        fmg_js::max(1.0, fmg_js::min(3.0, (s_len / 40.0).floor() + 1.0))
    } else {
        0.0
    };
    let to_add_mysteries = fmg_js::max(0.0, target_mysteries - existing_mysteries);

    if to_add_mysteries > 0.0 {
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
        fmg_js::sort::sort_by(&mut urban_candidates, |a, b| b.1 - a.1);

        let mut m = 0usize;
        while (m as f64) < to_add_mysteries && m < urban_candidates.len() {
            let hearth = &settlements[urban_candidates[m].0];
            m += 1;
            used_hearths.insert(hearth.id);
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
                Some(&mut used_names),
            );
            let tenets =
                generate_religion_tenets(ReligionForm::Mystery, ReligionExclusivity::Syncretic, ReligionOutreach::Communal, rng, &ctx);
            let id = alloc_id(&mut reserved_ids);
            let color_hex = pick_palette_color(&mut used_colors, &FxHashSet::default(), (id - 1) as usize);

            religions.push(Religion {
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
    }

    religions
}
