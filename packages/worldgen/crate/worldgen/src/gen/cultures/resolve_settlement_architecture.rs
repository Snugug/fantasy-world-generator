//! Port of packages/generator/src/cultures/resolve-settlement-architecture.ts.

use super::is_style_biomically_plausible::adapt_style_to_cell_biome;
use crate::core::{
    get_styles_for_tone, resolve_settlement_scale_band, AdministrativeTier, ArchitecturalStyle, ArchitectureLayeringMode,
    CultureStatus, SettlementScaleBand, SettlementTerrainFeature, DEFAULT_WORLD_TONE,
};
use crate::core::{Settlement, SettlementArchitecture, WorldState};
use fmg_js::{sort, JsMap, JsObject};

/// `RULING_ENCLAVE_WEIGHT[tier]`.
pub fn ruling_enclave_weight(tier: AdministrativeTier) -> f64 {
    match tier {
        AdministrativeTier::Capital => 0.36,
        AdministrativeTier::Provincial => 0.24,
        AdministrativeTier::Municipal => 0.14,
        AdministrativeTier::None => 0.05,
    }
}

/// `SUBSTRATE_URBAN_MULT[tier]`.
pub fn substrate_urban_mult(tier: AdministrativeTier) -> f64 {
    match tier {
        AdministrativeTier::Capital => 0.55,
        AdministrativeTier::Provincial => 0.45,
        AdministrativeTier::Municipal => 0.35,
        AdministrativeTier::None => 0.25,
    }
}

/// `TIER_SURVIVAL_BONUS[tier]`.
fn tier_survival_bonus(tier: AdministrativeTier) -> f64 {
    match tier {
        AdministrativeTier::Capital => 0.25,
        AdministrativeTier::Provincial => 0.16,
        AdministrativeTier::Municipal => 0.08,
        AdministrativeTier::None => -0.1,
    }
}

/// `hasAdjacentOceanCell`.
pub fn has_adjacent_ocean_cell(state: &WorldState, s: &Settlement) -> bool {
    if s.physical_form.terrain_features.contains(&SettlementTerrainFeature::Harbor) {
        return true;
    }
    let mesh = &state.mesh;
    let cells = &state.cells;
    let c = s.cell_id as usize;
    if c >= mesh.cell_count as usize {
        return false;
    }
    let start = mesh.cell_neighbor_offsets[c] as usize;
    let end = mesh.cell_neighbor_offsets[c + 1] as usize;
    for i in start..end {
        if cells.waterbody_id[mesh.cell_neighbor_ids[i] as usize] == 0 {
            return true;
        }
    }
    false
}

/// `normalizeCultureWeights`: `weights` in Map order; returns the `Record<number, number>`.
pub fn normalize_culture_weights(weights: &JsMap<u32, f64>, fallback_id: u32) -> JsObject<f64> {
    let mut total = 0.0;
    for &v in weights.values() {
        if v > 0.0 && v.is_finite() {
            total += v;
        }
    }
    if total <= 0.0 {
        let mut out = JsObject::new();
        out.insert_num(fallback_id as f64, 1.0);
        return out;
    }

    let mut entries: Vec<(u32, f64)> = weights
        .iter()
        .filter(|(_, &v)| v > 0.0 && v.is_finite())
        .map(|(&id, &v)| (id, v / total))
        .collect();
    sort::sort_by(&mut entries, |a, b| {
        let d = b.1 - a.1;
        if fmg_js::truthy(d) {
            d
        } else {
            a.0 as f64 - b.0 as f64
        }
    });

    let kept: Vec<(u32, f64)> =
        entries.iter().enumerate().filter(|(idx, e)| *idx == 0 || e.1 >= 0.04).map(|(_, e)| *e).collect();
    let mut kept_sum = kept.iter().fold(0.0, |acc, e| acc + e.1);
    if !fmg_js::truthy(kept_sum) {
        kept_sum = 1.0;
    }
    let mut rounded: Vec<(u32, f64)> =
        kept.iter().map(|e| (e.0, fmg_js::round((e.1 / kept_sum) * 10000.0) / 10000.0)).collect();
    let rounded_sum = rounded.iter().fold(0.0, |acc, e| acc + e.1);
    let diff = fmg_js::round((1.0 - rounded_sum) * 10000.0) / 10000.0;
    if !rounded.is_empty() && diff != 0.0 {
        rounded[0].1 = fmg_js::max(0.0001, fmg_js::round((rounded[0].1 + diff) * 10000.0) / 10000.0);
    }
    let mut out = JsObject::new();
    for e in &rounded {
        out.insert_num(e.0 as f64, e.1);
    }
    out
}

/// `resolveSettlementArchitecture`: a settlement's palimpsest from its living culture, ruling
/// polity, cell substrate and multi-cultural shares. `polity_by_id` / `culture_by_id` map ids to
/// indexes into `state.polities` / `state.cultures`.
pub fn resolve_settlement_architecture(
    state: &WorldState,
    s: &Settlement,
    polity_by_id: &JsMap<u32, usize>,
    culture_by_id: &JsMap<u32, usize>,
) -> SettlementArchitecture {
    let style_pool = get_styles_for_tone(state.meta.params.world_tone.unwrap_or(DEFAULT_WORLD_TONE));
    let adapt = |st: ArchitecturalStyle| adapt_style_to_cell_biome(st, state, s.cell_id as i64, style_pool);
    let culture = |id: u32| culture_by_id.get(&id).map(|&i| &state.cultures[i]);

    let living_culture = culture(s.culture_id);
    let living_style = adapt(living_culture.map_or(ArchitecturalStyle::MedievalEuropean, |c| c.architectural_style));
    let scale_band = resolve_settlement_scale_band(s.population, s.administrative_tier);
    let polity = polity_by_id.get(&s.polity_id).map(|&i| &state.polities[i]);
    let ruler_culture = polity.and_then(|p| culture(p.dominant_culture_id));
    let ruler_style = ruler_culture.map(|c| adapt(c.architectural_style));

    let cell = s.cell_id as usize;
    let sub_cid: u32 =
        if cell < state.cells.substrate_culture_id.len() { state.cells.substrate_culture_id[cell] as u32 } else { 0 };
    let sub_str: f64 =
        if cell < state.cells.substrate_strength.len() { state.cells.substrate_strength[cell] as f64 / 255.0 } else { 0.0 };
    let sub_culture = if sub_cid > 0 { culture(sub_cid) } else { None };
    let sub_style = sub_culture.map(|c| adapt(c.architectural_style));
    let survival_score = sub_str + tier_survival_bonus(s.administrative_tier);

    // 1. Reoccupied Ruin (extinct precursor heartland/mid-ring)
    if let (Some(sc), Some(ss)) = (sub_culture, sub_style) {
        if sc.status == Some(CultureStatus::Extinct) && sub_str >= 0.42 && survival_score >= 0.45 && ss != living_style {
            return SettlementArchitecture {
                primary_style: living_style,
                substrate_style: Some(ss),
                substrate_culture_id: Some(sc.id),
                layering_mode: ArchitectureLayeringMode::ReoccupiedRuin,
            };
        }
    }

    // 2. Dual City
    if let (Some(rc), Some(rs)) = (ruler_culture, ruler_style) {
        if rc.id != s.culture_id
            && rs != living_style
            && (scale_band == SettlementScaleBand::City
                || scale_band == SettlementScaleBand::Metropolis
                || s.administrative_tier == AdministrativeTier::Capital
                || s.administrative_tier == AdministrativeTier::Provincial)
        {
            let ruler_share =
                s.culture_shares.as_ref().and_then(|o| o.get_num(rc.id as f64).copied()).unwrap_or(0.0);
            if ruler_share >= 0.08 && ruler_share <= 0.48 {
                return SettlementArchitecture {
                    primary_style: rs,
                    substrate_style: Some(living_style),
                    substrate_culture_id: Some(s.culture_id),
                    layering_mode: ArchitectureLayeringMode::DualCity,
                };
            }
        }
    }

    // 3. Conquest Overlay
    if let (Some(sc), Some(ss)) = (sub_culture, sub_style) {
        if sc.status != Some(CultureStatus::Extinct) && sub_str >= 0.5 && survival_score >= 0.56 && ss != living_style {
            return SettlementArchitecture {
                primary_style: living_style,
                substrate_style: Some(ss),
                substrate_culture_id: Some(sc.id),
                layering_mode: ArchitectureLayeringMode::ConquestOverlay,
            };
        }
    }

    // 4. Syncretic
    let mut sorted_shares: Vec<(f64, f64)> = match &s.culture_shares {
        Some(o) => o
            .iter()
            .map(|(k, &v)| (fmg_js::num::string_to_number(&k), v))
            .filter(|&(cid, _)| cid != s.culture_id as f64)
            .collect(),
        None => Vec::new(),
    };
    sort::sort_by(&mut sorted_shares, |a, b| {
        let d = b.1 - a.1;
        if fmg_js::truthy(d) {
            d
        } else {
            a.0 - b.0
        }
    });
    for &(min_cid, share) in &sorted_shares {
        if share < 0.22 {
            break;
        }
        if min_cid >= 0.0 && min_cid <= u32::MAX as f64 {
            if let Some(min_cult) = culture(min_cid as u32) {
                let min_style = adapt(min_cult.architectural_style);
                if min_style != living_style {
                    return SettlementArchitecture {
                        primary_style: living_style,
                        substrate_style: Some(min_style),
                        substrate_culture_id: Some(min_cult.id),
                        layering_mode: ArchitectureLayeringMode::Syncretic,
                    };
                }
            }
        }
    }
    if let (Some(sc), Some(ss)) = (sub_culture, sub_style) {
        if sub_str >= 0.35 && sub_str < 0.5 && scale_band != SettlementScaleBand::Village && ss != living_style {
            return SettlementArchitecture {
                primary_style: living_style,
                substrate_style: Some(ss),
                substrate_culture_id: Some(sc.id),
                layering_mode: ArchitectureLayeringMode::Syncretic,
            };
        }
    }

    // 5. Native
    SettlementArchitecture {
        primary_style: living_style,
        substrate_style: None,
        substrate_culture_id: None,
        layering_mode: ArchitectureLayeringMode::Native,
    }
}
