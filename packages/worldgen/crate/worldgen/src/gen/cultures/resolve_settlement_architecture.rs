//! Resolve settlement architecture helpers (`ruling_enclave_weight`, `substrate_urban_mult`, `has_adjacent_ocean_cell`) for cultures.

use super::is_style_biomically_plausible::adapt_style_to_cell_biome;
use crate::core::{
    get_styles_for_tone, resolve_settlement_scale_band, AdministrativeTier, ArchitecturalStyle, ArchitectureLayeringMode,
    CultureStatus, SettlementScaleBand, SettlementTerrainFeature, DEFAULT_WORLD_TONE,
};
use crate::core::{Culture, Settlement, SettlementArchitecture, WorldState};
use fmg_js::JsObject;
use std::collections::BTreeMap;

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
pub fn normalize_culture_weights(weights: &BTreeMap<u32, f64>, fallback_id: u32) -> JsObject<f64> {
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
    entries.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));

    let kept: Vec<(u32, f64)> =
        entries.iter().enumerate().filter(|(idx, e)| *idx == 0 || e.1 >= 0.04).map(|(_, e)| *e).collect();
    let mut kept_sum = kept.iter().fold(0.0, |acc, e| acc + e.1);
    if !crate::truthy(kept_sum) {
        kept_sum = 1.0;
    }
    let mut rounded: Vec<(u32, f64)> =
        kept.iter().map(|e| (e.0, ((e.1 / kept_sum) * 10000.0).round() / 10000.0)).collect();
    let rounded_sum = rounded.iter().fold(0.0, |acc, e| acc + e.1);
    let diff = ((1.0 - rounded_sum) * 10000.0).round() / 10000.0;
    if !rounded.is_empty() && diff != 0.0 {
        rounded[0].1 = f64::max(0.0001, ((rounded[0].1 + diff) * 10000.0).round() / 10000.0);
    }
    let mut out = JsObject::new();
    for e in &rounded {
        out.insert_num(e.0 as f64, e.1);
    }
    out
}

/// A settlement's architectural layers: its living culture's style, its ruler's, and the
/// substrate culture under its cell (each style adapted to the cell's biome).
struct ArchitectureLayers<'a> {
    living_style: ArchitecturalStyle,
    scale_band: SettlementScaleBand,
    ruler: Option<(&'a Culture, ArchitecturalStyle)>,
    substrate: Option<(&'a Culture, ArchitecturalStyle)>,
    sub_str: f64,
    survival_score: f64,
}

impl ArchitectureLayers<'_> {
    /// `living_style` over `substrate_style` of culture `substrate_culture_id`, in `layering_mode`.
    fn layered(
        &self,
        substrate_style: ArchitecturalStyle,
        substrate_culture_id: u32,
        layering_mode: ArchitectureLayeringMode,
    ) -> SettlementArchitecture {
        SettlementArchitecture {
            primary_style: self.living_style,
            substrate_style: Some(substrate_style),
            substrate_culture_id: Some(substrate_culture_id),
            layering_mode,
        }
    }

    /// 1. Reoccupied Ruin (extinct precursor heartland/mid-ring)
    fn reoccupied_ruin(&self) -> Option<SettlementArchitecture> {
        let (sc, ss) = self.substrate?;
        let (sub_str, survival_score, living_style) = (self.sub_str, self.survival_score, self.living_style);
        if sc.status == Some(CultureStatus::Extinct) && sub_str >= 0.42 && survival_score >= 0.45 && ss != living_style {
            return Some(self.layered(ss, sc.id, ArchitectureLayeringMode::ReoccupiedRuin));
        }
        None
    }

    /// 2. Dual City
    fn dual_city(&self, s: &Settlement) -> Option<SettlementArchitecture> {
        let (rc, rs) = self.ruler?;
        let (scale_band, living_style) = (self.scale_band, self.living_style);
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
                return Some(SettlementArchitecture {
                    primary_style: rs,
                    substrate_style: Some(living_style),
                    substrate_culture_id: Some(s.culture_id),
                    layering_mode: ArchitectureLayeringMode::DualCity,
                });
            }
        }
        None
    }

    /// 3. Conquest Overlay
    fn conquest_overlay(&self) -> Option<SettlementArchitecture> {
        let (sc, ss) = self.substrate?;
        let (sub_str, survival_score, living_style) = (self.sub_str, self.survival_score, self.living_style);
        if sc.status != Some(CultureStatus::Extinct) && sub_str >= 0.5 && survival_score >= 0.56 && ss != living_style {
            return Some(self.layered(ss, sc.id, ArchitectureLayeringMode::ConquestOverlay));
        }
        None
    }

    /// 4. Syncretic, from a middling substrate under anything larger than a village.
    fn syncretic_substrate(&self) -> Option<SettlementArchitecture> {
        let (sc, ss) = self.substrate?;
        let (sub_str, scale_band, living_style) = (self.sub_str, self.scale_band, self.living_style);
        if sub_str >= 0.35 && sub_str < 0.5 && scale_band != SettlementScaleBand::Village && ss != living_style {
            return Some(self.layered(ss, sc.id, ArchitectureLayeringMode::Syncretic));
        }
        None
    }
}

/// How settlement `s` reads the world when resolving its architecture.
struct ArchitectureResolver<'a> {
    state: &'a WorldState,
    s: &'a Settlement,
    culture_by_id: &'a BTreeMap<u32, usize>,
    style_pool: &'static [ArchitecturalStyle],
}

impl<'a> ArchitectureResolver<'a> {
    fn adapt(&self, st: ArchitecturalStyle) -> ArchitecturalStyle {
        adapt_style_to_cell_biome(st, self.state, self.s.cell_id as i64, self.style_pool)
    }

    fn culture(&self, id: u32) -> Option<&'a Culture> {
        self.culture_by_id.get(&id).map(|&i| &self.state.cultures[i])
    }

    /// The settlement's living, ruling and substrate layers.
    fn layers(&self, polity_by_id: &BTreeMap<u32, usize>) -> ArchitectureLayers<'a> {
        let (state, s) = (self.state, self.s);
        let living_culture = self.culture(s.culture_id);
        let living_style = self.adapt(living_culture.map_or(ArchitecturalStyle::MedievalEuropean, |c| c.architectural_style));
        let scale_band = resolve_settlement_scale_band(s.population, s.administrative_tier);
        let polity = polity_by_id.get(&s.polity_id).map(|&i| &state.polities[i]);
        let ruler_culture = polity.and_then(|p| self.culture(p.dominant_culture_id));
        let ruler_style = ruler_culture.map(|c| self.adapt(c.architectural_style));

        let cell = s.cell_id as usize;
        let sub_cid: u32 =
            if cell < state.cells.substrate_culture_id.len() { state.cells.substrate_culture_id[cell] as u32 } else { 0 };
        let sub_str: f64 =
            if cell < state.cells.substrate_strength.len() { state.cells.substrate_strength[cell] as f64 / 255.0 } else { 0.0 };
        let sub_culture = if sub_cid > 0 { self.culture(sub_cid) } else { None };
        let sub_style = sub_culture.map(|c| self.adapt(c.architectural_style));
        let survival_score = sub_str + tier_survival_bonus(s.administrative_tier);
        ArchitectureLayers {
            living_style,
            scale_band,
            ruler: ruler_culture.zip(ruler_style),
            substrate: sub_culture.zip(sub_style),
            sub_str,
            survival_score,
        }
    }

    /// 4. Syncretic, from the largest minority culture of 22% or more whose style differs.
    fn syncretic_minority(&self, living_style: ArchitecturalStyle) -> Option<SettlementArchitecture> {
        let s = self.s;
        let mut sorted_shares: Vec<(f64, f64)> = match &s.culture_shares {
            Some(o) => o
                .iter()
                .map(|(k, &v)| (crate::parse_num(&k), v))
                .filter(|&(cid, _)| cid != s.culture_id as f64)
                .collect(),
            None => Vec::new(),
        };
        sorted_shares.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.total_cmp(&b.0)));
        for &(min_cid, share) in &sorted_shares {
            if share < 0.22 {
                break;
            }
            if min_cid >= 0.0 && min_cid <= u32::MAX as f64 {
                if let Some(min_cult) = self.culture(min_cid as u32) {
                    let min_style = self.adapt(min_cult.architectural_style);
                    if min_style != living_style {
                        return Some(SettlementArchitecture {
                            primary_style: living_style,
                            substrate_style: Some(min_style),
                            substrate_culture_id: Some(min_cult.id),
                            layering_mode: ArchitectureLayeringMode::Syncretic,
                        });
                    }
                }
            }
        }
        None
    }
}

/// `resolveSettlementArchitecture`: a settlement's palimpsest from its living culture, ruling
/// polity, cell substrate and multi-cultural shares. `polity_by_id` / `culture_by_id` map ids to
/// indexes into `state.polities` / `state.cultures`.
pub fn resolve_settlement_architecture(
    state: &WorldState,
    s: &Settlement,
    polity_by_id: &BTreeMap<u32, usize>,
    culture_by_id: &BTreeMap<u32, usize>,
) -> SettlementArchitecture {
    let style_pool = get_styles_for_tone(state.meta.params.world_tone.unwrap_or(DEFAULT_WORLD_TONE));
    let resolver = ArchitectureResolver { state, s, culture_by_id, style_pool };
    let layers = resolver.layers(polity_by_id);
    if let Some(arch) = layers.reoccupied_ruin() {
        return arch;
    }
    if let Some(arch) = layers.dual_city(s) {
        return arch;
    }
    if let Some(arch) = layers.conquest_overlay() {
        return arch;
    }
    if let Some(arch) = resolver.syncretic_minority(layers.living_style) {
        return arch;
    }
    if let Some(arch) = layers.syncretic_substrate() {
        return arch;
    }

    // 5. Native
    SettlementArchitecture {
        primary_style: layers.living_style,
        substrate_style: None,
        substrate_culture_id: None,
        layering_mode: ArchitectureLayeringMode::Native,
    }
}
