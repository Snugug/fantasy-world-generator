//! The civic seats and military institutions of a settlement, and its faiths ranked by share.
//! (Port of the second half of packages/generator/src/settlement-ontology/wall-topology.ts.)

use super::settlement_lookups::SettlementLookups;
use super::settlement_site::{tag, SettlementSite};
use crate::core::{
    AdministrativeTier, InstitutionDistribution as D, InstitutionDomain as Dom, InstitutionKind as K,
    InstitutionScale as Sc, PolityRegime, Settlement, SettlementTerrainFeature, WallTopology, WorldState,
};

/// 4. Institutions (Civic, Military): the regime's seats with gardens and parks, then the guard.
pub(super) fn add_civic_and_military_institutions(state: &WorldState, s: &Settlement, part: &mut SettlementSite) {
    let regime = part.regime(state);
    let tier = s.administrative_tier;
    let pop = s.population;
    // Civic & Regime Seats + Gardens & Parks
    if tier == AdministrativeTier::Capital {
        add_capital_seats(part, regime, pop);
    } else if tier == AdministrativeTier::Provincial || tier == AdministrativeTier::Municipal {
        add_local_seats(part, tier, pop);
    }
    add_military_institutions(part, regime, tier, pop);
}

/// A capital's palace or parliament, its offices of state, gardens, commons and embassies.
fn add_capital_seats(part: &mut SettlementSite, regime: Option<PolityRegime>, pop: f64) {
    let ruler_seat = if regime == Some(PolityRegime::Republic)
        || regime == Some(PolityRegime::Oligarchy)
        || regime == Some(PolityRegime::Confederation)
    {
        K::Parliament
    } else {
        K::Palace
    };
    part.push_inst(
        Dom::Civic,
        ruler_seat,
        if pop > 40_000.0 { Sc::Monumental } else { Sc::Major },
        D::Compound,
        ruler_seat == K::Palace && regime != Some(PolityRegime::Theocracy),
        None,
    );
    part.push_inst(Dom::Civic, K::Chancellery, Sc::Major, D::Compound, false, None);
    part.push_inst(Dom::Civic, K::Treasury, Sc::Standard, D::Landmark, true, None);
    part.push_inst(Dom::Civic, K::Mint, Sc::Standard, D::Landmark, true, None);
    part.push_inst(Dom::Civic, K::Courthouse, Sc::Major, D::Landmark, false, None);
    part.push_inst(
        Dom::Civic,
        K::Garden,
        if pop > 35_000.0 { Sc::Major } else { Sc::Standard },
        D::Compound,
        false,
        tag(if ruler_seat == K::Palace { "Palace Gardens" } else { "Botanical Gardens" }),
    );
    part.push_inst(Dom::Civic, K::Park, Sc::Major, D::Compound, false, tag("Grand Commons"));
    part.parkland_name = Some(if ruler_seat == K::Palace { "Royal Gardens" } else { "Botanical Green" });
    if pop > 25_000.0 {
        part.push_inst(Dom::Civic, K::Embassy, Sc::Standard, D::Clustered, false, None);
    }
}

/// A provincial or municipal seat: its town hall, a provincial court, and parks where warranted.
fn add_local_seats(part: &mut SettlementSite, tier: AdministrativeTier, pop: f64) {
    let prosperity = part.prosperity;
    part.push_inst(
        Dom::Civic,
        K::TownHall,
        if tier == AdministrativeTier::Provincial { Sc::Major } else { Sc::Standard },
        D::Landmark,
        false,
        None,
    );
    if tier == AdministrativeTier::Provincial {
        part.push_inst(Dom::Civic, K::Courthouse, Sc::Standard, D::Landmark, false, None);
        part.push_inst(Dom::Civic, K::Park, Sc::Standard, D::Compound, false, None);
        if prosperity > 0.55 {
            part.push_inst(Dom::Civic, K::Garden, Sc::Standard, D::Landmark, false, None);
        }
        part.parkland_name = Some("Commons Park");
    } else if prosperity >= 0.45 && pop >= 2_500.0 {
        let kind = if part.rng.next() < 0.6 { K::Park } else { K::Garden };
        part.push_inst(Dom::Civic, kind, Sc::Minor, D::Dispersed, false, None);
        part.parkland_name = Some("Commons Park");
    }
}

/// Military (Guardhouses + Barracks / Fortified Compound)
fn add_military_institutions(part: &mut SettlementSite, regime: Option<PolityRegime>, tier: AdministrativeTier, pop: f64) {
    let wall_topology = part.wall_topology;
    if pop >= 1_800.0 {
        part.push_inst(
            Dom::Military,
            K::Guardhouse,
            if pop > 12_000.0 { Sc::Standard } else { Sc::Minor },
            if wall_topology == WallTopology::Unwalled { D::Dispersed } else { D::Portal },
            wall_topology != WallTopology::Unwalled,
            None,
        );
    }
    if tier == AdministrativeTier::Capital
        || tier == AdministrativeTier::Provincial
        || regime == Some(PolityRegime::Stratocracy)
    {
        part.push_inst(
            Dom::Military,
            K::Barracks,
            if tier == AdministrativeTier::Capital { Sc::Major } else { Sc::Standard },
            D::Compound,
            true,
            tag("Citadel Garrison"),
        );
        part.push_inst(Dom::Military, K::Armory, Sc::Standard, D::Landmark, true, None);
    }
    if part.features.contains(&SettlementTerrainFeature::Harbor) && pop > 10_000.0 {
        part.push_inst(Dom::Military, K::NavalYard, Sc::Major, D::Portal, true, None);
    }
}

/// Religious (Proportional multi-faith institutions grounded in state.religions): the hearth or
/// holy-site religion of the settlement and its faiths, largest share first.
pub(super) fn rank_settlement_faiths(state: &WorldState, rep: &SettlementLookups, s: &Settlement, part: &mut SettlementSite) {
    part.hearth_rel = rep.hearth_religion_by_settlement.get(&s.id).copied();
    part.holy_site_rel = rep.holy_site_religion_by_settlement.get(&s.id).copied();
    part.is_major_holy_site = part.hearth_rel.is_some() || part.holy_site_rel.is_some();
    let mut sorted_faiths: Vec<(usize, f64)> = Vec::new();
    for (k, &share) in s.religion_shares.iter() {
        let id = crate::parse_num(&k);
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
    sorted_faiths.sort_by(|a, b| b.1.total_cmp(&a.1).then(state.religions[a.0].id.cmp(&state.religions[b.0].id)));
    part.primary_faith = sorted_faiths.first().map(|f| f.0).or(part.hearth_rel).or(part.holy_site_rel);
    part.sorted_faiths = sorted_faiths;
}
