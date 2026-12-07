//! Port of packages/generator/src/religions/spawn-emergent-religions.ts.

use super::ecological_compatibility::{build_naming_context, pick_palette_color, resolve_namebase_for_culture, settlement_has_harbor};
use super::seed_founding_religions::round_fixed;
use crate::core::{
    AdministrativeTier, PolityRegime, Prng, Religion, ReligionExclusivity, ReligionForm, ReligionOriginKind, ReligionOutreach,
    WorldState,
};
use crate::gen::det_geo::haversine_meters;
use crate::gen::naming::{generate_deity_set, generate_religion_name, generate_religion_tenets};
use crate::gen::settlement_graph::SettlementGraph;
use fmg_js::{JsMap, JsObject};
use rustc_hash::FxHashSet;

fn key_num(k: &str) -> f64 {
    fmg_js::num::string_to_number(k)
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

    let radius = state.meta.planet_radius_meters;
    let mut used_ids: FxHashSet<u32> = religions.iter().map(|r| r.id).collect();
    let mut used_names: FxHashSet<String> = religions.iter().map(|r| r.name.clone()).collect();
    let mut used_colors: FxHashSet<String> = religions.iter().map(|r| r.color_hex.to_lowercase()).collect();
    let mut used_hearths: FxHashSet<u32> = religions.iter().map(|r| r.center_settlement_id).collect();
    let mut next_id: u32 = 1;
    let mut alloc_id = |used_ids: &mut FxHashSet<u32>| -> u32 {
        while used_ids.contains(&next_id) {
            next_id += 1;
        }
        used_ids.insert(next_id);
        let id = next_id;
        next_id += 1;
        id
    };

    let mut spawned = false;

    // 1. Schisms (0..2)
    let mut plurality_counts: JsMap<u32, f64> = fmg_js::collections::js_map();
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
    let count_of = |id: u32| plurality_counts.get(&id).copied().unwrap_or(0.0);

    let mut schism_parents: Vec<usize> = (0..religions.len())
        .filter(|&i| {
            let r = &religions[i];
            matches!(r.form, ReligionForm::Sovereign | ReligionForm::Pantheon)
                && r.origin_kind == ReligionOriginKind::Original
                && count_of(r.id) >= 8.0
        })
        .collect();
    fmg_js::sort::sort_by(&mut schism_parents, |&a, &b| count_of(religions[b].id) - count_of(religions[a].id));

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

        let Some(bc) = best_cand else {
            continue;
        };
        let best_cand = &settlements[bc];
        used_hearths.insert(best_cand.id);
        let id = alloc_id(&mut used_ids);
        let namebase = resolve_namebase_for_culture(state, Some(best_cand.culture_id));
        let mut ctx = build_naming_context(state, best_cand);
        ctx.parent_name = Some(parent.name.clone());
        let deities = generate_deity_set(&namebase, parent.form, rng, &ctx);
        let name =
            generate_religion_name(&namebase, parent.form, ReligionOriginKind::Schism, &deities, rng, &ctx, Some(&mut used_names));
        let exclusivity = if parent.exclusivity == ReligionExclusivity::Exclusive {
            ReligionExclusivity::Exclusive
        } else {
            ReligionExclusivity::Pluralist
        };
        let outreach: ReligionOutreach = parent.outreach;
        let tenets = generate_religion_tenets(parent.form, exclusivity, outreach, rng, &ctx);
        let mut avoid = FxHashSet::default();
        avoid.insert(parent.color_hex.to_lowercase());
        let color_hex = pick_palette_color(&mut used_colors, &avoid, (id - 1) as usize);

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
            expansionism: round_fixed(fmg_js::max(0.75, parent.expansionism * 0.92), 3),
            color_hex,
            is_cult: false,
            pinned: false,
            liturgical_language_id: None,
        });
        schism_count += 1;
        spawned = true;
    }

    // 2. Syncretic branches (0..2)
    let rel_by_id: JsMap<u32, usize> = religions.iter().enumerate().map(|(i, r)| (r.id, i)).collect();
    struct Crossroad {
        s: usize,
        a: usize,
        b: usize,
        score: f64,
    }
    let mut crossroads: Vec<Crossroad> = Vec::new();
    for (i, s) in settlements.iter().enumerate() {
        if used_hearths.contains(&s.id) || s.population < 3_500.0 {
            continue;
        }
        let mut sorted: Vec<(usize, f64)> = Vec::new();
        for (k, &v) in pass1_shares[i].iter() {
            let n = key_num(&k);
            let ri = if n >= 0.0 && n.fract() == 0.0 && n < 4294967296.0 { rel_by_id.get(&(n as u32)).copied() } else { None };
            if let Some(ri) = ri {
                let r = &religions[ri];
                if r.form != ReligionForm::Mystery && r.exclusivity != ReligionExclusivity::Exclusive {
                    sorted.push((ri, v));
                }
            }
        }
        fmg_js::sort::sort_by(&mut sorted, |a, b| b.1 - a.1);
        if sorted.len() < 2 {
            continue;
        }
        let first = sorted[0];
        let second = sorted[1];
        if first.1 >= 0.25 && second.1 >= 0.25 {
            let deg = graph.adj.get(i).map_or(0, |a| a.len()) as f64;
            crossroads.push(Crossroad {
                s: i,
                a: first.0,
                b: second.0,
                score: (first.1 + second.1) * 100.0 + deg * 25.0 + s.population.sqrt() * 0.8,
            });
        }
    }
    fmg_js::sort::sort_by(&mut crossroads, |x, y| y.score - x.score);

    let mut syncretic_count = 0;
    for cr in &crossroads {
        if syncretic_count >= 2 {
            break;
        }
        let s = &settlements[cr.s];
        if used_hearths.contains(&s.id) {
            continue;
        }
        used_hearths.insert(s.id);
        let id = alloc_id(&mut used_ids);
        let (a_form, a_name, a_id, a_color) = {
            let a = &religions[cr.a];
            (a.form, a.name.clone(), a.id, a.color_hex.to_lowercase())
        };
        let (b_form, b_name, b_id, b_color) = {
            let b = &religions[cr.b];
            (b.form, b.name.clone(), b.id, b.color_hex.to_lowercase())
        };
        let form = if a_form == ReligionForm::Discipline || b_form == ReligionForm::Discipline {
            ReligionForm::Discipline
        } else {
            ReligionForm::Pantheon
        };
        let namebase = resolve_namebase_for_culture(state, Some(s.culture_id));
        let mut ctx = build_naming_context(state, s);
        ctx.parent_name = Some(a_name);
        ctx.secondary_parent_name = Some(b_name);
        let deities = generate_deity_set(&namebase, form, rng, &ctx);
        let name = generate_religion_name(&namebase, form, ReligionOriginKind::Syncretic, &deities, rng, &ctx, Some(&mut used_names));
        let tenets = generate_religion_tenets(form, ReligionExclusivity::Syncretic, ReligionOutreach::Communal, rng, &ctx);
        let mut avoid = FxHashSet::default();
        avoid.insert(a_color);
        avoid.insert(b_color);
        let color_hex = pick_palette_color(&mut used_colors, &avoid, (id - 1) as usize);

        religions.push(Religion {
            id,
            name,
            form,
            exclusivity: ReligionExclusivity::Syncretic,
            outreach: ReligionOutreach::Communal,
            origin_kind: ReligionOriginKind::Syncretic,
            parent_religion_id: Some(a_id),
            secondary_parent_religion_id: Some(b_id),
            deities,
            tenets,
            center_settlement_id: s.id,
            holy_site_settlement_ids: Vec::new(),
            origin_culture_id: if s.culture_id > 0 { Some(s.culture_id) } else { None },
            expansionism: round_fixed(rng.range(0.8, 1.1), 3),
            color_hex,
            is_cult: false,
            pinned: false,
            liturgical_language_id: None,
        });
        syncretic_count += 1;
        spawned = true;
    }

    spawned
}

pub fn assign_holy_sites(state: &WorldState, religions: &mut [Religion]) {
    let settlements = &state.settlements;
    let cells = &state.cells;
    let polity_by_id: JsMap<u32, (Option<u32>, PolityRegime)> =
        state.polities.iter().map(|p| (p.id, (p.state_religion_id, p.regime))).collect();

    for r in religions.iter_mut() {
        if r.pinned && !r.holy_site_settlement_ids.is_empty() {
            continue;
        }
        r.holy_site_settlement_ids = Vec::new();
        if r.form == ReligionForm::Mystery {
            continue;
        }

        let mut plurality_count = 0.0f64;
        let mut candidates: Vec<(u32, f64)> = Vec::new();

        for s in settlements {
            let share = s.religion_shares.get_num(r.id as f64).copied().unwrap_or(0.0);
            if share <= 0.0 {
                continue;
            }
            let mut is_plurality = true;
            for (k, &v) in s.religion_shares.iter() {
                if key_num(&k) != r.id as f64 && v > share {
                    is_plurality = false;
                    break;
                }
            }
            if is_plurality {
                plurality_count += 1.0;
            }
            if s.id == r.center_settlement_id {
                continue;
            }
            if share < 0.35 {
                continue;
            }

            let pol = polity_by_id.get(&s.polity_id);
            let is_adopting_capital =
                s.administrative_tier == AdministrativeTier::Capital && pol.is_some_and(|p| p.0 == Some(r.id));
            let elev = cells.elevation_meters.get(s.cell_id as usize).map_or(0.0, |&v| v as f64);
            let mut score = share * 100.0 + s.population.sqrt() * 0.9;
            if is_adopting_capital {
                score += if pol.is_some_and(|p| p.1 == PolityRegime::Theocracy) { 240.0 } else { 150.0 };
            }
            if r.form == ReligionForm::Discipline && elev >= 600.0 {
                score += 130.0;
            }
            if r.form == ReligionForm::Pantheon && settlement_has_harbor(state, s) {
                score += 90.0;
            }
            if s.administrative_tier == AdministrativeTier::Provincial {
                score += 50.0;
            }

            if is_adopting_capital || s.population >= 6_000.0 || (r.form == ReligionForm::Discipline && elev >= 600.0) {
                candidates.push((s.id, score));
            }
        }

        if plurality_count < 4.0 {
            continue;
        }
        fmg_js::sort::sort_by(&mut candidates, |a, b| b.1 - a.1);
        let max_sites = fmg_js::min(3.0, (plurality_count / 5.0).floor() + 1.0) as usize;
        r.holy_site_settlement_ids = candidates.iter().take(max_sites).map(|c| c.0).collect();
    }
}
