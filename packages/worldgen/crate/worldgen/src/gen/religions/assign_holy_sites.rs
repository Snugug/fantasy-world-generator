//! The holy sites of each religion.
//! (Port of `assignHolySites` from packages/generator/src/religions/spawn-emergent-religions.ts.)

use super::religion_lookups::settlement_has_harbor;
use super::spawn_emergent_religions::key_num;
use crate::core::{AdministrativeTier, PolityRegime, Religion, ReligionForm, WorldState};
use std::collections::BTreeMap;

/// `polityById` (only `stateReligionId` and `regime` are read).
type PolityFaiths = BTreeMap<u32, (Option<u32>, PolityRegime)>;

pub fn assign_holy_sites(state: &WorldState, religions: &mut [Religion]) {
    let polity_by_id: PolityFaiths =
        state.polities.iter().map(|p| (p.id, (p.state_religion_id, p.regime))).collect();

    for r in religions.iter_mut() {
        if r.pinned && !r.holy_site_settlement_ids.is_empty() {
            continue;
        }
        r.holy_site_settlement_ids = Vec::new();
        if r.form == ReligionForm::Mystery {
            continue;
        }

        let (plurality_count, mut candidates) = rank_holy_site_candidates(state, &polity_by_id, r);

        if plurality_count < 4.0 {
            continue;
        }
        candidates.sort_by(|a, b| b.1.total_cmp(&a.1));
        let max_sites = f64::min(3.0, (plurality_count / 5.0).floor() + 1.0) as usize;
        r.holy_site_settlement_ids = candidates.iter().take(max_sites).map(|c| c.0).collect();
    }
}

/// How many settlements `r` leads, and the scored settlements fit to be its holy sites: adopting
/// capitals, cities, and a discipline's mountain seats, where it holds 35% or more.
fn rank_holy_site_candidates(state: &WorldState, polity_by_id: &PolityFaiths, r: &Religion) -> (f64, Vec<(u32, f64)>) {
    let settlements = &state.settlements;
    let cells = &state.cells;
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
    (plurality_count, candidates)
}
