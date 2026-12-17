//! Port of packages/generator/src/settlement-ontology/raw-sectors.ts.
//!
//! Part of `settlementOntologiesAddWard`: wards, `rawSectors`, `gScore`, `sectorTotal`,
//! `normalizedSectors`, and the settlement's final economy, institutions, wards and boundary.

use super::add_ward_2::SettlementOntologiesAddWardAddWard;
use super::detect_terrain_features::build_settlement_boundary;
use super::is_scholarly_hub::SettlementOntologiesAddWardIsScholarlyHub;
use super::register_endpoint::SettlementOntologiesRegisterEndpoint;
use super::wall_topology::SettlementOntologiesAddWardWallTopology;
use super::ward_layout::lay_out_wards;
use crate::core::{
    AdministrativeTier, Biome, InstitutionDomain, InstitutionKind, InstitutionScale, ReligionForm, Settlement,
    SettlementEconomy, SettlementTerrainFeature, WorldState,
};
use crate::gen::rail::SettlementCommodityProfile;
use fmg_js::JsObject;

pub fn settlement_ontologies_add_ward_raw_sectors(
    state: &WorldState,
    rep: &SettlementOntologiesRegisterEndpoint,
    s: &mut Settlement,
    mut wt: SettlementOntologiesAddWardWallTopology,
    hub: SettlementOntologiesAddWardIsScholarlyHub,
    mut aw: SettlementOntologiesAddWardAddWard,
) {
    lay_out_wards(state, rep, s, &mut wt, hub.is_scholarly_hub, &mut aw);
    // 6. Economic sector weights informed by 2-ring hinterland commodity production
    let mut raw_sectors: JsObject<f64> = JsObject::new();
    insert_land_sectors(&mut raw_sectors, &wt, hub.commodity.as_ref());
    insert_town_sectors(&mut raw_sectors, state, s, &wt, hub.is_scholarly_hub);
    let total = raw_sectors.values().fold(0.0, |a, &b| a + b);
    let sector_total = if crate::truthy(total) { total } else { 1.0 };
    let mut normalized_sectors: JsObject<f64> = JsObject::new();
    for (k, &v) in raw_sectors.iter() {
        normalized_sectors.insert(&k, crate::round_to(v / sector_total, 4));
    }
    finish_settlement(state, s, wt, normalized_sectors, aw);
}

/// The farming, herding, forestry and mining sectors, from the hinterland's commodity scores (or
/// the biome and elevation without them).
fn insert_land_sectors(
    raw_sectors: &mut JsObject<f64>,
    wt: &SettlementOntologiesAddWardWallTopology,
    commodity: Option<&SettlementCommodityProfile>,
) {
    let biome = wt.biome;
    let biome_str = biome.as_str();
    let g_score = match commodity {
        Some(c) => c.grain_score,
        None => {
            if biome_str.contains("grassland") || biome_str.contains("deciduous") {
                0.5
            } else {
                0.2
            }
        }
    };
    raw_sectors.insert(
        "crop-farming",
        f64::max(0.12, g_score * 0.65 + if commodity.is_some_and(|c| c.is_polity_top_grain) { 0.22 } else { 0.0 }),
    );
    if commodity.map_or(0.0, |c| c.livestock_score) >= 0.45 || biome == Biome::Savanna || biome == Biome::MediterraneanScrub {
        raw_sectors.insert("livestock", f64::max(0.28, commodity.map_or(0.5, |c| c.livestock_score) * 0.48));
    }
    if commodity.map_or(0.0, |c| c.timber_score) >= 0.32 || biome_str.contains("forest") {
        raw_sectors.insert(
            "forestry",
            f64::max(
                0.3,
                commodity.map_or(0.5, |c| c.timber_score) * 0.62
                    + if commodity.is_some_and(|c| c.is_polity_top_timber) { 0.22 } else { 0.0 },
            ),
        );
    }
    if commodity.map_or(0.0, |c| c.mining_score) >= 0.36 || wt.elev > 700.0 {
        raw_sectors.insert(
            "mining",
            f64::max(
                0.32,
                commodity.map_or(0.55, |c| c.mining_score) * 0.65
                    + if commodity.is_some_and(|c| c.is_polity_top_mining) { 0.22 } else { 0.0 },
            ),
        );
        raw_sectors.insert("metallurgy", f64::max(0.22, commodity.map_or(0.5, |c| c.mining_score) * 0.42));
    }
}

/// The maritime, trade, craft, administrative, scholarly, pilgrimage and garrison sectors.
fn insert_town_sectors(
    raw_sectors: &mut JsObject<f64>,
    state: &WorldState,
    s: &Settlement,
    wt: &SettlementOntologiesAddWardWallTopology,
    is_scholarly_hub: bool,
) {
    use InstitutionKind as K;
    let (pop, tier) = (s.population, s.administrative_tier);
    let institutions = &wt.institutions;
    if wt.features.contains(&SettlementTerrainFeature::Harbor) {
        raw_sectors.insert("fishing", 0.25);
        raw_sectors.insert("maritime-trade", 0.3 + wt.sea_trade * 0.4);
        if pop > 8_000.0 {
            raw_sectors.insert("shipbuilding", 0.25);
        }
    }
    if wt.land_trade > 0.0 {
        raw_sectors.insert("overland-trade", 0.15 + wt.land_trade * 0.35);
    }
    if pop >= 3_000.0 {
        raw_sectors.insert("craftwork", 0.25);
    }
    if tier == AdministrativeTier::Capital || tier == AdministrativeTier::Provincial {
        raw_sectors.insert("administration", 0.35);
    }
    if is_scholarly_hub {
        raw_sectors.insert("scholarship", 0.45);
    }
    if let Some(h) = wt.hearth_rel {
        raw_sectors.insert("pilgrimage", if state.religions[h].form == ReligionForm::Patron { 0.8 } else { 0.55 });
    } else if wt.holy_site_rel.is_some() {
        raw_sectors.insert("pilgrimage", 0.35);
    } else if institutions.iter().any(|i| {
        i.domain == InstitutionDomain::Religious && (i.scale == InstitutionScale::Major || i.scale == InstitutionScale::Monumental)
    }) {
        raw_sectors.insert("pilgrimage", 0.18);
    }
    if institutions.iter().any(|i| i.domain == InstitutionDomain::Military && i.kind == K::Barracks) {
        raw_sectors.insert("garrison", 0.25);
    }
}

/// Gives `s` its final economy (with `sectors`), institutions, wards and boundary.
fn finish_settlement(
    state: &WorldState,
    s: &mut Settlement,
    mut wt: SettlementOntologiesAddWardWallTopology,
    normalized_sectors: JsObject<f64>,
    aw: SettlementOntologiesAddWardAddWard,
) {
    let old = std::mem::replace(
        &mut s.economy,
        SettlementEconomy {
            prosperity: 0.0,
            inequality: 0.0,
            wealth_shares: JsObject::new(),
            sectors: JsObject::new(),
            production: JsObject::new(),
            demand: JsObject::new(),
            surplus_deficit: JsObject::new(),
            trade_throughput: 0.0,
        },
    );
    s.economy = SettlementEconomy {
        prosperity: wt.prosperity,
        inequality: wt.inequality,
        wealth_shares: std::mem::take(&mut wt.wealth_shares),
        sectors: normalized_sectors,
        production: old.production,
        demand: old.demand,
        surplus_deficit: old.surplus_deficit,
        trade_throughput: old.trade_throughput,
    };
    s.institutions = std::mem::take(&mut wt.institutions);
    s.wards = aw.wards;
    let planet_radius_meters = state.meta.planet_radius_meters;
    let rng = &mut wt.rng;
    s.boundary_polygon = build_settlement_boundary(s.lon, s.lat, s.population, planet_radius_meters, || rng.next());
}
