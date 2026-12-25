//! Settlement site (`SettlementSite`, `institution`, `tag`) for settlement ontology.

use super::water_features::{SettlementStanding, WaterSetting, WallForm};
use super::detect_terrain_features::detect_terrain_features;
use super::settlement_lookups::{MediumSet, SettlementLookups};
use crate::core::{
    create_prng, resolve_settlement_scale_band, resolve_style_default_wall_topology, ArchitecturalStyle,
    ArchitectureLayeringMode, Biome, Institution, InstitutionDistribution, InstitutionDomain, InstitutionKind,
    InstitutionScale, PolityRegime, Prng, Settlement, SettlementArchitecture, SettlementPhysicalForm,
    SettlementTerrainFeature, WallTopology, WallTopologyOptions, WealthShares, WorldState, BIOMES,
};
use crate::gen::architectural_styles::get_architectural_style_spec;
use crate::gen::settlement_commerce::{commercial_grants, settlement_prosperity, settlement_trade_flux, CommercialGrants};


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

pub struct SettlementSite {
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
    pub wealth_shares: WealthShares,
}

impl SettlementSite {
    /// `nextInstId()`.
    pub fn next_inst_id(&mut self) -> String {
        let id = format!("s{}-inst-{}", self.settlement_id, self.inst_seq);
        self.inst_seq += 1;
        id
    }

    pub fn regime(&self, state: &WorldState) -> Option<PolityRegime> {
        self.polity.map(|p| state.polities[p].regime)
    }

    pub(super) fn push_inst(
        &mut self,
        domain: InstitutionDomain,
        kind: InstitutionKind,
        scale: InstitutionScale,
        distribution: InstitutionDistribution,
        fortified: bool,
        tag_val: Option<Option<String>>,
    ) {
        let id = self.next_inst_id();
        self.institutions.push(institution(id, domain, kind, scale, distribution, fortified, tag_val));
    }
}

/// Reads the settlement's polity, terrain and trade, settles its walls and water (written to
/// `s.physical_form`) and its wealth shares, and starts an empty institutions list.
pub(super) fn survey_settlement_site(state: &WorldState, rep: &SettlementLookups, s: &mut Settlement) -> SettlementSite {
    let cells = &state.cells;
    let mut rng = create_prng(s.city_seed);
    let polity = rep.polity_map.get(&s.polity_id).copied();
    let features = detect_terrain_features(state, s.cell_id as usize);
    let trade_context = rep.trade_contexts[&s.id];
    let flux_split = settlement_trade_flux(s, &trade_context);
    let (land_trade, sea_trade) = flux_split;
    let grants = commercial_grants(s, &trade_context, &rep.top_manufacturers);
    let mediums = rep.connected_mediums.get(&(s.id as i64)).copied().unwrap_or_default();
    let route_degree = rep.route_degree_by_settlement.get(&(s.id as i64)).copied().unwrap_or(0.0);
    // 1. Population is the road economy's (base from hinterland and tier, grown by throughput).

    // 2. Wall topology, inequality & manmade water features (palimpsest-aware)
    let arch = resolve_architecture(state, rep, s);
    let prosperity = settlement_prosperity(s);
    let inequality = draw_inequality(s, &mut rng, arch.primary_style);
    let economy = SettlementEconomy { inequality, prosperity, land_trade: flux_split.0, sea_trade: flux_split.1 };
    let wall_topology = settle_walls_and_water(state, s, &arch, &features, economy, &mut rng);
    let cell = s.cell_id as usize;
    SettlementSite {
        arch,
        biome: BIOMES[cells.biome_id[cell] as usize],
        elev: cells.elevation_meters[cell] as f64,
        features,
        flux: cells.runoff_flux[cell] as f64,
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
        wealth_shares: normalized_wealth_shares(prosperity, inequality),
    }
}

/// The settlement's own architecture, or its culture's style built natively.
fn resolve_architecture(state: &WorldState, rep: &SettlementLookups, s: &Settlement) -> SettlementArchitecture {
    s.architecture.clone().unwrap_or_else(|| SettlementArchitecture {
        primary_style: rep
            .culture_by_id
            .get(&s.culture_id)
            .map(|&ci| state.cultures[ci].architectural_style)
            .unwrap_or(ArchitecturalStyle::MedievalEuropean),
        substrate_style: None,
        substrate_culture_id: None,
        layering_mode: ArchitectureLayeringMode::Native,
    })
}

/// Inequality from the settlement's size, one draw of `rng` and its style, held to 0.08..0.92.
fn draw_inequality(s: &Settlement, rng: &mut Prng, style: ArchitecturalStyle) -> f64 {
    let style_spec = get_architectural_style_spec(style);
    let raw_inequality = 0.2
        + (if s.population > 25_000.0 {
            0.32
        } else if s.population > 8_000.0 {
            0.18
        } else {
            0.04
        })
        + rng.next_unit() * 0.15
        + style_spec.inequality_modifier;
    crate::math::clamp_nan_lo(raw_inequality, 0.08, 0.92)
}

/// A settlement's economy as its walls and water works see it: how unequal and how prosperous it
/// is, and its trade by land and by sea.
#[derive(Clone, Copy)]
struct SettlementEconomy {
    inequality: f64,
    prosperity: f64,
    land_trade: f64,
    sea_trade: f64,
}

/// Picks the wall topology and the manmade water features (a ruin or conquest overlay keeps its
/// substrate's walls) and writes both to `s.physical_form`.
fn settle_walls_and_water(
    state: &WorldState,
    s: &mut Settlement,
    arch: &SettlementArchitecture,
    features: &[SettlementTerrainFeature],
    economy: SettlementEconomy,
    rng: &mut Prng,
) -> WallTopology {
    let SettlementEconomy { inequality, prosperity, land_trade, sea_trade } = economy;
    let cells = &state.cells;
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
    let water_features = super::water_features::select_settlement_water_features(
        WallForm { wall_style: wall_style_for_topology, scale_band, wall_topology }, features,
        WaterSetting { biome, elev, precip, flux },
        SettlementStanding { tier, pop, prosperity, land_trade, sea_trade }, rng,
    );
    s.physical_form =
        SettlementPhysicalForm { wall_topology, terrain_features: features.to_vec(), water_features };
    wall_topology
}

/// 3. Normalized Wealth Shares
fn normalized_wealth_shares(prosperity: f64, inequality: f64) -> WealthShares {
    let raw_elite = 0.02 + prosperity * 0.06;
    let raw_affluent = 0.08 + prosperity * 0.14 * (1.0 - inequality * 0.4);
    let raw_destitute = 0.05 + inequality * 0.24;
    let raw_poor = 0.28 + inequality * 0.18;
    let raw_modest = f64::max(0.12, 1.0 - (raw_elite + raw_affluent + raw_destitute + raw_poor));
    let share_sum = raw_destitute + raw_poor + raw_modest + raw_affluent + raw_elite;
    WealthShares {
        destitute: raw_destitute / share_sum,
        poor: raw_poor / share_sum,
        modest: raw_modest / share_sum,
        affluent: raw_affluent / share_sum,
        elite: raw_elite / share_sum,
    }
}
