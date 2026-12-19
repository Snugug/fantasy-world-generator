//! The commercial institutions of a settlement: markets, hospitality, maritime, freight, and the
//! rail, airship and teleportation hubs.
//! (Port of the second half of packages/generator/src/settlement-ontology/is-scholarly-hub.ts.)

use super::settlement_lookups::SettlementLookups;
use super::settlement_site::{institution, tag, SettlementSite};
use crate::core::{
    AdministrativeTier, InstitutionDistribution as D, InstitutionDomain as Dom, InstitutionKind as K,
    InstitutionScale as Sc, RouteMedium, Settlement, SettlementTerrainFeature,
};
use crate::gen::rail::commodities::DominantCommodity;
use crate::gen::rail::SettlementCommodityProfile;
use crate::gen::settlement_commerce::{manufactured_output, MANUFACTORY_MAJOR_OUTPUT};

/// Commercial (Markets, Hospitality, Maritime, Rail & Skyport Hubs). Returns the settlement's
/// commodity profile, which the freight institutions and every later stage read.
pub(super) fn add_commercial_institutions(
    rep: &SettlementLookups,
    s: &Settlement,
    wt: &mut SettlementSite,
) -> Option<SettlementCommodityProfile> {
    add_markets_and_lodging(wt, s.population);
    add_trade_houses(s, wt);
    let commodity = rep.commodity_profiles.get(&s.id).cloned();
    let rail_degree = rep.rail_degree_by_settlement.get(&(s.id as i64)).copied().unwrap_or(0.0);
    add_freight_stores(wt, commodity.as_ref());
    add_transit_hubs(s, wt, commodity.as_ref(), rail_degree);
    commodity
}

/// The market, the taverns and the inns at the gates.
fn add_markets_and_lodging(wt: &mut SettlementSite, pop: f64) {
    let grants = wt.grants;
    if grants.market {
        let id = wt.next_inst_id();
        wt.institutions.push(institution(
            id,
            Dom::Commercial,
            K::Market,
            if pop > 20_000.0 {
                Sc::Major
            } else if pop > 4_000.0 {
                Sc::Standard
            } else {
                Sc::Minor
            },
            if pop > 15_000.0 { D::Hierarchical } else { D::Landmark },
            false,
            None,
        ));
    }
    if pop >= 600.0 || wt.route_degree > 0.0 {
        let id = wt.next_inst_id();
        wt.institutions.push(institution(
            id,
            Dom::Commercial,
            K::Tavern,
            if pop > 15_000.0 {
                Sc::Major
            } else if pop > 3_500.0 {
                Sc::Standard
            } else {
                Sc::Minor
            },
            D::Dispersed,
            false,
            None,
        ));
    }
    let mediums = wt.mediums;
    if mediums.has(RouteMedium::Land) || mediums.has(RouteMedium::Sea) || mediums.has(RouteMedium::Rail) || pop >= 1_200.0 {
        let id = wt.next_inst_id();
        wt.institutions.push(institution(
            id,
            Dom::Commercial,
            K::Inn,
            if pop > 15_000.0 {
                Sc::Major
            } else if pop > 4_000.0 {
                Sc::Standard
            } else {
                Sc::Minor
            },
            D::Portal,
            false,
            None,
        ));
    }
}

/// The harbor, customs house, caravanserai, manufactory and guildhall the site is granted.
fn add_trade_houses(s: &Settlement, wt: &mut SettlementSite) {
    let pop = s.population;
    let grants = wt.grants;
    let mediums = wt.mediums;
    let harbor = wt.features.contains(&SettlementTerrainFeature::Harbor);
    if harbor || mediums.has(RouteMedium::River) {
        let id = wt.next_inst_id();
        wt.institutions.push(institution(
            id,
            Dom::Commercial,
            K::Harbor,
            if pop > 12_000.0 { Sc::Major } else { Sc::Standard },
            D::Portal,
            false,
            Some(if !harbor { Some("River Port & Estuary Wharves".to_string()) } else { None }),
        ));
    }
    if grants.customs_house {
        let id = wt.next_inst_id();
        wt.institutions.push(institution(id, Dom::Commercial, K::CustomsHouse, Sc::Standard, D::Portal, false, None));
    }
    if grants.caravanserai {
        let id = wt.next_inst_id();
        wt.institutions.push(institution(id, Dom::Commercial, K::Caravanserai, Sc::Standard, D::Portal, false, None));
    }
    if grants.manufactory {
        let id = wt.next_inst_id();
        wt.institutions.push(institution(
            id,
            Dom::Commercial,
            K::Manufactory,
            if manufactured_output(s) >= MANUFACTORY_MAJOR_OUTPUT { Sc::Major } else { Sc::Standard },
            D::Clustered,
            false,
            None,
        ));
    }
    if grants.guildhall {
        let id = wt.next_inst_id();
        wt.institutions.push(institution(id, Dom::Commercial, K::Guildhall, Sc::Standard, D::Landmark, false, None));
    }
}

/// The grain elevators of a leading grain producer and the freight warehouse.
fn add_freight_stores(wt: &mut SettlementSite, commodity: Option<&SettlementCommodityProfile>) {
    let grants = wt.grants;
    if let Some(c) = commodity {
        if c.is_polity_top_grain || (c.is_continental_top_producer && c.dominant_commodity == Some(DominantCommodity::Grain)) {
            let id = wt.next_inst_id();
            wt.institutions.push(institution(
                id,
                Dom::Civic,
                K::Granary,
                if c.is_continental_top_producer { Sc::Major } else { Sc::Standard },
                D::Compound,
                false,
                tag("Regional Grain Elevators"),
            ));
        }
    }
    if grants.warehouse {
        let id = wt.next_inst_id();
        let dominant = commodity.and_then(|c| c.dominant_commodity);
        wt.institutions.push(institution(
            id,
            Dom::Commercial,
            K::Warehouse,
            if commodity.is_some_and(|c| c.is_continental_top_producer) { Sc::Major } else { Sc::Standard },
            D::Portal,
            false,
            Some(match dominant {
                Some(DominantCommodity::Mining) => Some("Ore & Coal Freight Depot".to_string()),
                Some(DominantCommodity::Timber) => Some("Timber & Lumber Yards".to_string()),
                _ => None,
            }),
        ));
    }
}

/// The rail station, skyport and teleportation circle of a settlement those networks reach.
fn add_transit_hubs(
    s: &Settlement,
    wt: &mut SettlementSite,
    commodity: Option<&SettlementCommodityProfile>,
    rail_degree: f64,
) {
    let tier = s.administrative_tier;
    let mediums = wt.mediums;
    if mediums.has(RouteMedium::Rail) {
        let id = wt.next_inst_id();
        let capital = tier == AdministrativeTier::Capital;
        wt.institutions.push(institution(
            id,
            Dom::Commercial,
            K::RailStation,
            if capital && rail_degree >= 3.0 {
                Sc::Monumental
            } else if capital {
                Sc::Major
            } else {
                Sc::Standard
            },
            D::Portal,
            false,
            Some(if capital {
                Some("Grand Central Terminus".to_string())
            } else if commodity.is_some_and(|c| c.is_strategic_commodity_town) {
                Some("Freight & Passenger Junction".to_string())
            } else {
                None
            }),
        ));
    }
    if mediums.has(RouteMedium::Airship) {
        let id = wt.next_inst_id();
        let capital = tier == AdministrativeTier::Capital;
        wt.institutions.push(institution(
            id,
            Dom::Commercial,
            K::Skyport,
            if capital { Sc::Major } else { Sc::Standard },
            if capital { D::Landmark } else { D::Portal },
            capital,
            None,
        ));
    }
    let capital = tier == AdministrativeTier::Capital;
    if wt.mediums.has(RouteMedium::Teleportation) {
        let id = wt.next_inst_id();
        wt.institutions.push(institution(
            id,
            Dom::Commercial,
            K::TeleportationCircle,
            if capital { Sc::Major } else { Sc::Standard },
            if capital { D::Landmark } else { D::Portal },
            capital,
            None,
        ));
    }
}
