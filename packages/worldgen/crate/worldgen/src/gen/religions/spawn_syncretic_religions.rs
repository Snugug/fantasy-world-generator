//! The syncretic religions that emerge where two open religions meet at a crossroads.
//! (Port of the second half of packages/generator/src/religions/spawn-emergent-religions.ts.)

use super::religion_lookups::{build_naming_context, pick_palette_color, resolve_namebase_for_culture};
use super::seed_founding_religions::round_fixed;
use super::spawn_emergent_religions::{key_num, EmergenceRoster};
use crate::core::{Prng, Religion, ReligionExclusivity, ReligionForm, ReligionOriginKind, ReligionOutreach, WorldState};
use crate::gen::naming::{generate_deity_set, generate_religion_name, generate_religion_tenets};
use crate::gen::settlement_graph::SettlementGraph;
use fmg_js::JsObject;
use rustc_hash::FxHashSet;
use std::collections::BTreeMap;

/// A settlement `s` where the religions `a` and `b` (indexes) each hold a quarter or more.
struct Crossroad {
    s: usize,
    a: usize,
    b: usize,
    score: f64,
}

/// Up to two syncretic branches at the best crossroads. Returns whether any was founded.
pub(super) fn spawn_syncretic_religions(
    state: &WorldState,
    graph: &SettlementGraph,
    religions: &mut Vec<Religion>,
    pass1_shares: &[JsObject<f64>],
    roster: &mut EmergenceRoster,
    rng: &mut Prng,
) -> bool {
    let settlements = &state.settlements;
    let crossroads = find_crossroads(state, graph, religions, pass1_shares, &roster.used_hearths);

    let mut syncretic_count = 0;
    for cr in &crossroads {
        if syncretic_count >= 2 {
            break;
        }
        let s = &settlements[cr.s];
        if roster.used_hearths.contains(&s.id) {
            continue;
        }
        found_syncretic_religion(state, roster, religions, cr, rng);
        syncretic_count += 1;
    }
    syncretic_count > 0
}

/// The free towns of 3,500 or more whose two leading open religions each hold a quarter, best
/// first.
fn find_crossroads(
    state: &WorldState,
    graph: &SettlementGraph,
    religions: &[Religion],
    pass1_shares: &[JsObject<f64>],
    used_hearths: &FxHashSet<u32>,
) -> Vec<Crossroad> {
    let settlements = &state.settlements;
    let rel_by_id: BTreeMap<u32, usize> = religions.iter().enumerate().map(|(i, r)| (r.id, i)).collect();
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
        sorted.sort_by(|a, b| b.1.total_cmp(&a.1));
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
    crossroads.sort_by(|x, y| y.score.total_cmp(&x.score));
    crossroads
}

/// Founds the syncretic religion of crossroad `cr`, a discipline if either parent is one.
fn found_syncretic_religion(
    state: &WorldState,
    roster: &mut EmergenceRoster,
    religions: &mut Vec<Religion>,
    cr: &Crossroad,
    rng: &mut Prng,
) {
    let s = &state.settlements[cr.s];
    roster.used_hearths.insert(s.id);
    let id = roster.alloc_id();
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
    let name = generate_religion_name(&namebase, form, ReligionOriginKind::Syncretic, &deities, rng, &ctx, Some(&mut roster.used_names));
    let tenets = generate_religion_tenets(form, ReligionExclusivity::Syncretic, ReligionOutreach::Communal, rng, &ctx);
    let mut avoid = FxHashSet::default();
    avoid.insert(a_color);
    avoid.insert(b_color);
    let color_hex = pick_palette_color(&mut roster.used_colors, &avoid, (id - 1) as usize);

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
}
