//! Port of packages/generator/src/settlement-ontology/wall-topology.ts.
//!
//! Part of `settlementOntologiesAddWard`: `rng`, `polity`, `features`, `tradeContext`, `landTrade`,
//! `seaTrade` and what goes with them. The returned part also carries the institutions list and the
//! `nextInstId` counter the later parts push to.

use super::detect_terrain_features::detect_terrain_features;
use super::register_endpoint::{MediumSet, SettlementOntologiesRegisterEndpoint};
use crate::core::{
    create_prng, resolve_settlement_scale_band, resolve_style_default_wall_topology, AdministrativeTier,
    ArchitecturalStyle, ArchitectureLayeringMode, Biome, Institution, InstitutionDistribution, InstitutionDomain,
    InstitutionKind, InstitutionScale, ManmadeWaterFeature, PolityRegime, Prng, Settlement, SettlementArchitecture,
    SettlementPhysicalForm, SettlementTerrainFeature, WallTopology, WallTopologyOptions, WorldState, BIOMES,
};
use crate::gen::architectural_styles::get_architectural_style_spec;
use crate::gen::settlement_commerce::{commercial_grants, settlement_prosperity, settlement_trade_flux, CommercialGrants};
use fmg_js as js;
use fmg_js::JsObject;

/// `{ id, domain, kind, scale, distribution, fortified, [tag,] pinned: false }`: `tag` is `None` when
/// the literal has no `tag` key, `Some(None)` for `tag: undefined`.
pub fn institution(
    id: String,
    domain: InstitutionDomain,
    kind: InstitutionKind,
    scale: InstitutionScale,
    distribution: InstitutionDistribution,
    fortified: bool,
    tag: Option<Option<String>>,
) -> Institution {
    Institution { id, domain, kind, scale, distribution, fortified, tag, pinned: false, anchored_ward_id: None }
}

/// `Some(Some(s))`: a literal `tag: '...'`.
pub fn tag(s: &str) -> Option<Option<String>> {
    Some(Some(s.to_string()))
}

pub struct SettlementOntologiesAddWardWallTopology {
    pub arch: SettlementArchitecture,
    pub biome: Biome,
    pub elev: f64,
    pub features: Vec<SettlementTerrainFeature>,
    pub flux: f64,
    pub grants: CommercialGrants,
    /// Index into `state.religions`.
    pub hearth_rel: Option<usize>,
    /// Index into `state.religions`.
    pub holy_site_rel: Option<usize>,
    pub inequality: f64,
    pub institutions: Vec<Institution>,
    pub is_major_holy_site: bool,
    pub land_trade: f64,
    pub mediums: MediumSet,
    inst_seq: u32,
    settlement_id: u32,
    pub parkland_name: Option<&'static str>,
    /// Index into `state.polities`.
    pub polity: Option<usize>,
    /// Index into `state.religions`.
    pub primary_faith: Option<usize>,
    pub primary_religious_inst_ids: Vec<String>,
    pub prosperity: f64,
    pub rng: Prng,
    pub route_degree: f64,
    pub sea_trade: f64,
    /// `(index into state.religions, share)`.
    pub sorted_faiths: Vec<(usize, f64)>,
    pub wall_topology: WallTopology,
    pub wealth_shares: JsObject<f64>,
}

impl SettlementOntologiesAddWardWallTopology {
    /// `nextInstId()`.
    pub fn next_inst_id(&mut self) -> String {
        let id = format!("s{}-inst-{}", self.settlement_id, self.inst_seq);
        self.inst_seq += 1;
        id
    }

    pub fn regime(&self, state: &WorldState) -> Option<PolityRegime> {
        self.polity.map(|p| state.polities[p].regime)
    }
}

pub fn settlement_ontologies_add_ward_wall_topology(
    state: &WorldState,
    rep: &SettlementOntologiesRegisterEndpoint,
    s: &mut Settlement,
) -> SettlementOntologiesAddWardWallTopology {
    let cells = &state.cells;
    let mut rng = create_prng(s.city_seed);
    let polity = rep.polity_map.get(&s.polity_id).copied();
    let regime = polity.map(|p| state.polities[p].regime);
    let features = detect_terrain_features(state, s.cell_id as usize);
    let trade_context = rep.trade_contexts[&s.id];
    let flux_split = settlement_trade_flux(s, &trade_context);
    let (land_trade, sea_trade) = (flux_split.land_trade, flux_split.sea_trade);
    let grants = commercial_grants(s, &trade_context, &rep.top_manufacturers);
    let mediums = rep.connected_mediums.get(&(s.id as i64)).copied().unwrap_or_default();
    let route_degree = rep.route_degree_by_settlement.get(&(s.id as i64)).copied().unwrap_or(0.0);
    // 1. Population is the road economy's (base from hinterland and tier, grown by throughput).

    // 2. Wall topology, inequality & manmade water features (palimpsest-aware)
    let arch = s.architecture.clone().unwrap_or_else(|| SettlementArchitecture {
        primary_style: rep
            .culture_by_id
            .get(&s.culture_id)
            .map(|&ci| state.cultures[ci].architectural_style)
            .unwrap_or(ArchitecturalStyle::MedievalEuropean),
        substrate_style: None,
        substrate_culture_id: None,
        layering_mode: ArchitectureLayeringMode::Native,
    });
    let style = arch.primary_style;
    let style_spec = get_architectural_style_spec(style);
    let prosperity = settlement_prosperity(s);
    let raw_inequality = 0.2
        + (if s.population > 25_000.0 {
            0.32
        } else if s.population > 8_000.0 {
            0.18
        } else {
            0.04
        })
        + rng.next() * 0.15
        + style_spec.inequality_modifier;
    let inequality = js::min(0.92, js::max(0.08, raw_inequality));
    let scale_band = resolve_settlement_scale_band(s.population, s.administrative_tier);
    let wall_style_for_topology = if arch.layering_mode == ArchitectureLayeringMode::ReoccupiedRuin
        || arch.layering_mode == ArchitectureLayeringMode::ConquestOverlay
    {
        arch.substrate_style.unwrap_or(arch.primary_style)
    } else {
        arch.primary_style
    };
    let has = |f: SettlementTerrainFeature| features.contains(&f);
    let wall_topology = resolve_style_default_wall_topology(
        wall_style_for_topology,
        scale_band,
        WallTopologyOptions {
            administrative_tier: Some(s.administrative_tier),
            inequality: Some(inequality),
            has_bluffs: Some(has(SettlementTerrainFeature::Bluffs)),
        },
    );
    let cell = s.cell_id as usize;
    let elev = cells.elevation_meters[cell] as f64;
    let precip = cells.precip_mm[cell] as f64;
    let flux = cells.runoff_flux[cell] as f64;
    let biome = BIOMES[cells.biome_id[cell] as usize];
    let tier = s.administrative_tier;
    let pop = s.population;
    let mut water_features: Vec<ManmadeWaterFeature> = Vec::new();
    if has(SettlementTerrainFeature::Canals)
        || biome == Biome::Wetland
        || (elev < 140.0
            && (has(SettlementTerrainFeature::RiverCrossing) || has(SettlementTerrainFeature::Harbor))
            && land_trade + sea_trade >= 0.85
            && pop >= 2_200.0)
    {
        water_features.push(ManmadeWaterFeature::Canal);
    }
    if wall_topology != WallTopology::Unwalled
        && !has(SettlementTerrainFeature::Bluffs)
        && elev < 550.0
        && (flux > 4.0 || precip > 600.0 || has(SettlementTerrainFeature::RiverCrossing))
        && (tier == AdministrativeTier::Capital || tier == AdministrativeTier::Provincial || rng.next() < 0.45)
    {
        water_features.push(ManmadeWaterFeature::Moat);
    }
    if pop >= 6_000.0
        && (precip < 580.0
            || has(SettlementTerrainFeature::Bluffs)
            || (tier == AdministrativeTier::Capital && precip < 800.0))
    {
        water_features.push(ManmadeWaterFeature::Aqueduct);
    }
    if ((elev > 400.0 || precip < 500.0) && pop >= 2_200.0)
        || (pop >= 9_000.0 && !has(SettlementTerrainFeature::RiverCrossing))
    {
        water_features.push(ManmadeWaterFeature::Reservoir);
    }
    if (tier == AdministrativeTier::Capital && (prosperity > 0.5 || pop >= 26_000.0))
        || (tier == AdministrativeTier::Provincial && prosperity > 0.58)
    {
        water_features.push(ManmadeWaterFeature::ArtificialLake);
    }
    s.physical_form =
        SettlementPhysicalForm { wall_topology, terrain_features: features.clone(), water_features };
    // 3. Normalized Wealth Shares
    let raw_elite = 0.02 + prosperity * 0.06;
    let raw_affluent = 0.08 + prosperity * 0.14 * (1.0 - inequality * 0.4);
    let raw_destitute = 0.05 + inequality * 0.24;
    let raw_poor = 0.28 + inequality * 0.18;
    let raw_modest = js::max(0.12, 1.0 - (raw_elite + raw_affluent + raw_destitute + raw_poor));
    let share_sum = raw_destitute + raw_poor + raw_modest + raw_affluent + raw_elite;
    let mut wealth_shares: JsObject<f64> = JsObject::new();
    wealth_shares.insert("destitute", raw_destitute / share_sum);
    wealth_shares.insert("poor", raw_poor / share_sum);
    wealth_shares.insert("modest", raw_modest / share_sum);
    wealth_shares.insert("affluent", raw_affluent / share_sum);
    wealth_shares.insert("elite", raw_elite / share_sum);

    let mut part = SettlementOntologiesAddWardWallTopology {
        arch,
        biome,
        elev,
        features,
        flux,
        grants,
        hearth_rel: None,
        holy_site_rel: None,
        inequality,
        institutions: Vec::new(),
        is_major_holy_site: false,
        land_trade,
        mediums,
        inst_seq: 1,
        settlement_id: s.id,
        parkland_name: None,
        polity,
        primary_faith: None,
        primary_religious_inst_ids: Vec::new(),
        prosperity,
        rng,
        route_degree,
        sea_trade,
        sorted_faiths: Vec::new(),
        wall_topology,
        wealth_shares,
    };

    // 4. Institutions (Civic, Military, Religious, Education, Commercial)
    use InstitutionDistribution as D;
    use InstitutionDomain as Dom;
    use InstitutionKind as K;
    use InstitutionScale as Sc;
    // Civic & Regime Seats + Gardens & Parks
    if tier == AdministrativeTier::Capital {
        let ruler_seat = if regime == Some(PolityRegime::Republic)
            || regime == Some(PolityRegime::Oligarchy)
            || regime == Some(PolityRegime::Confederation)
        {
            K::Parliament
        } else {
            K::Palace
        };
        let id = part.next_inst_id();
        part.institutions.push(institution(
            id,
            Dom::Civic,
            ruler_seat,
            if pop > 40_000.0 { Sc::Monumental } else { Sc::Major },
            D::Compound,
            ruler_seat == K::Palace && regime != Some(PolityRegime::Theocracy),
            None,
        ));
        let id = part.next_inst_id();
        part.institutions.push(institution(id, Dom::Civic, K::Chancellery, Sc::Major, D::Compound, false, None));
        let id = part.next_inst_id();
        part.institutions.push(institution(id, Dom::Civic, K::Treasury, Sc::Standard, D::Landmark, true, None));
        let id = part.next_inst_id();
        part.institutions.push(institution(id, Dom::Civic, K::Mint, Sc::Standard, D::Landmark, true, None));
        let id = part.next_inst_id();
        part.institutions.push(institution(id, Dom::Civic, K::Courthouse, Sc::Major, D::Landmark, false, None));
        let id = part.next_inst_id();
        part.institutions.push(institution(
            id,
            Dom::Civic,
            K::Garden,
            if pop > 35_000.0 { Sc::Major } else { Sc::Standard },
            D::Compound,
            false,
            tag(if ruler_seat == K::Palace { "Palace Gardens" } else { "Botanical Gardens" }),
        ));
        let id = part.next_inst_id();
        part.institutions.push(institution(id, Dom::Civic, K::Park, Sc::Major, D::Compound, false, tag("Grand Commons")));
        part.parkland_name = Some(if ruler_seat == K::Palace { "Royal Gardens" } else { "Botanical Green" });
        if pop > 25_000.0 {
            let id = part.next_inst_id();
            part.institutions.push(institution(id, Dom::Civic, K::Embassy, Sc::Standard, D::Clustered, false, None));
        }
    } else if tier == AdministrativeTier::Provincial || tier == AdministrativeTier::Municipal {
        let id = part.next_inst_id();
        part.institutions.push(institution(
            id,
            Dom::Civic,
            K::TownHall,
            if tier == AdministrativeTier::Provincial { Sc::Major } else { Sc::Standard },
            D::Landmark,
            false,
            None,
        ));
        if tier == AdministrativeTier::Provincial {
            let id = part.next_inst_id();
            part.institutions.push(institution(id, Dom::Civic, K::Courthouse, Sc::Standard, D::Landmark, false, None));
            let id = part.next_inst_id();
            part.institutions.push(institution(id, Dom::Civic, K::Park, Sc::Standard, D::Compound, false, None));
            if prosperity > 0.55 {
                let id = part.next_inst_id();
                part.institutions.push(institution(id, Dom::Civic, K::Garden, Sc::Standard, D::Landmark, false, None));
            }
            part.parkland_name = Some("Commons Park");
        } else if prosperity >= 0.45 && pop >= 2_500.0 {
            let id = part.next_inst_id();
            let kind = if part.rng.next() < 0.6 { K::Park } else { K::Garden };
            part.institutions.push(institution(id, Dom::Civic, kind, Sc::Minor, D::Dispersed, false, None));
            part.parkland_name = Some("Commons Park");
        }
    }
    // Military (Guardhouses + Barracks / Fortified Compound)
    if pop >= 1_800.0 {
        let id = part.next_inst_id();
        part.institutions.push(institution(
            id,
            Dom::Military,
            K::Guardhouse,
            if pop > 12_000.0 { Sc::Standard } else { Sc::Minor },
            if wall_topology == WallTopology::Unwalled { D::Dispersed } else { D::Portal },
            wall_topology != WallTopology::Unwalled,
            None,
        ));
    }
    if tier == AdministrativeTier::Capital
        || tier == AdministrativeTier::Provincial
        || regime == Some(PolityRegime::Stratocracy)
    {
        let id = part.next_inst_id();
        part.institutions.push(institution(
            id,
            Dom::Military,
            K::Barracks,
            if tier == AdministrativeTier::Capital { Sc::Major } else { Sc::Standard },
            D::Compound,
            true,
            tag("Citadel Garrison"),
        ));
        let id = part.next_inst_id();
        part.institutions.push(institution(id, Dom::Military, K::Armory, Sc::Standard, D::Landmark, true, None));
    }
    if part.features.contains(&SettlementTerrainFeature::Harbor) && pop > 10_000.0 {
        let id = part.next_inst_id();
        part.institutions.push(institution(id, Dom::Military, K::NavalYard, Sc::Major, D::Portal, true, None));
    }
    // Religious (Proportional multi-faith institutions grounded in state.religions)
    part.hearth_rel = rep.hearth_religion_by_settlement.get(&s.id).copied();
    part.holy_site_rel = rep.holy_site_religion_by_settlement.get(&s.id).copied();
    part.is_major_holy_site = part.hearth_rel.is_some() || part.holy_site_rel.is_some();
    let mut sorted_faiths: Vec<(usize, f64)> = Vec::new();
    for (k, &share) in s.religion_shares.iter() {
        let id = js::num::string_to_number(&k);
        let r = if id >= 0.0 && id < 4294967296.0 && id.trunc() == id {
            rep.religion_by_id.get(&(id as u32)).copied()
        } else {
            None
        };
        if let Some(r) = r {
            if share > 0.0 {
                sorted_faiths.push((r, share));
            }
        }
    }
    js::sort::sort_by(&mut sorted_faiths, |a, b| {
        let d = b.1 - a.1;
        if js::truthy(d) {
            d
        } else {
            state.religions[a.0].id as f64 - state.religions[b.0].id as f64
        }
    });
    part.primary_faith = sorted_faiths.first().map(|f| f.0).or(part.hearth_rel).or(part.holy_site_rel);
    part.sorted_faiths = sorted_faiths;
    part
}
