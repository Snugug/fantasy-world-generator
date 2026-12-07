//! Port of packages/generator/src/settlement-ontology/is-scholarly-hub.ts.
//!
//! Part of `settlementOntologiesAddWard`: `isScholarlyHub`, `commodity`, `railDegree`.

use super::detect_terrain_features::{primary_institution_kind_for, religion_tag_for};
use super::register_endpoint::SettlementOntologiesRegisterEndpoint;
use super::wall_topology::{institution, tag, SettlementOntologiesAddWardWallTopology};
use crate::core::{
    AdministrativeTier, InstitutionDistribution, InstitutionDomain, InstitutionKind, InstitutionScale, PolityRegime,
    ReligionForm, RouteMedium, Settlement, SettlementTerrainFeature, WorldState,
};
use crate::gen::rail::commodities::DominantCommodity;
use crate::gen::rail::SettlementCommodityProfile;
use crate::gen::settlement_commerce::{manufactured_output, MANUFACTORY_MAJOR_OUTPUT};

pub struct SettlementOntologiesAddWardIsScholarlyHub {
    pub commodity: Option<SettlementCommodityProfile>,
    pub is_scholarly_hub: bool,
}

pub fn settlement_ontologies_add_ward_is_scholarly_hub(
    state: &WorldState,
    rep: &SettlementOntologiesRegisterEndpoint,
    s: &Settlement,
    wt: &mut SettlementOntologiesAddWardWallTopology,
) -> SettlementOntologiesAddWardIsScholarlyHub {
    use InstitutionDistribution as D;
    use InstitutionDomain as Dom;
    use InstitutionKind as K;
    use InstitutionScale as Sc;
    let pop = s.population;
    let tier = s.administrative_tier;
    let regime = wt.regime(state);
    let has_feature = |f: SettlementTerrainFeature| wt.features.contains(&f);
    let harbor = has_feature(SettlementTerrainFeature::Harbor);
    if !wt.sorted_faiths.is_empty() {
        let top = &state.religions[wt.sorted_faiths[0].0];
        let primary_kind = primary_institution_kind_for(top, pop, wt.is_major_holy_site);
        let primary_scale = if wt.is_major_holy_site || regime == Some(PolityRegime::Theocracy) || pop > 35_000.0 {
            Sc::Monumental
        } else if pop >= 6_000.0 {
            Sc::Major
        } else if pop >= 1_200.0 {
            Sc::Standard
        } else {
            Sc::Minor
        };
        let primary_id = wt.next_inst_id();
        wt.primary_religious_inst_ids.push(primary_id.clone());
        let t = religion_tag_for(top, &wt.features, wt.elev, wt.land_trade, wt.sea_trade);
        wt.institutions.push(institution(
            primary_id,
            Dom::Religious,
            primary_kind,
            primary_scale,
            if primary_scale == Sc::Monumental || primary_scale == Sc::Major { D::Compound } else { D::Landmark },
            false,
            Some(Some(t)),
        ));

        // Pantheons and animist traditions also maintain dispersed local shrines in towns+
        if (top.form == ReligionForm::Pantheon || top.form == ReligionForm::Animism) && pop >= 6_000.0 {
            let id = wt.next_inst_id();
            wt.institutions.push(institution(id, Dom::Religious, K::Shrine, Sc::Minor, D::Dispersed, false, tag(&top.name)));
        }

        // Significant minority faiths (>= 15%, or mystery >= 8% in cities >= 6k)
        for fi in 1..wt.sorted_faiths.len() {
            let (ri, share) = wt.sorted_faiths[fi];
            let r = &state.religions[ri];
            if r.form == ReligionForm::Mystery {
                if pop >= 6_000.0 && share >= 0.08 {
                    let id = wt.next_inst_id();
                    wt.institutions.push(institution(id, Dom::Religious, K::Shrine, Sc::Minor, D::Dispersed, false, tag(&r.name)));
                }
                continue;
            }
            if share < 0.15 {
                continue;
            }
            let is_large_minority = share >= 0.28 && pop >= 5_000.0;
            let kind = if is_large_minority {
                primary_institution_kind_for(r, pop, false)
            } else if r.form == ReligionForm::Discipline {
                K::Monastery
            } else {
                K::Shrine
            };
            let id = wt.next_inst_id();
            let t = religion_tag_for(r, &wt.features, wt.elev, wt.land_trade, wt.sea_trade);
            wt.institutions.push(institution(
                id,
                Dom::Religious,
                kind,
                if is_large_minority { Sc::Standard } else { Sc::Minor },
                if is_large_minority { D::Landmark } else { D::Dispersed },
                false,
                Some(Some(t)),
            ));
        }
    } else {
        // Standalone fallback when synthesizeSettlementOntologies is called before generateReligions
        let primary_id = wt.next_inst_id();
        wt.primary_religious_inst_ids.push(primary_id.clone());
        if pop >= 6_000.0 || regime == Some(PolityRegime::Theocracy) {
            wt.institutions.push(institution(
                primary_id,
                Dom::Religious,
                K::Temple,
                if regime == Some(PolityRegime::Theocracy) || pop > 35_000.0 { Sc::Monumental } else { Sc::Major },
                D::Compound,
                false,
                tag("Civic Sanctuary"),
            ));
        } else {
            wt.institutions.push(institution(
                primary_id,
                Dom::Religious,
                if pop >= 1_200.0 { K::Temple } else { K::Shrine },
                if pop >= 1_200.0 { Sc::Standard } else { Sc::Minor },
                D::Landmark,
                false,
                tag("Local Shrine"),
            ));
        }
    }
    // Education (Schools, Libraries, Archives, Universities, Arcane Spires)
    let magocracy = regime == Some(PolityRegime::Magocracy);
    let is_scholarly_hub = magocracy || (pop >= 5_000.0 && wt.rng.next() < 0.28);
    if is_scholarly_hub {
        let id = wt.next_inst_id();
        wt.institutions.push(institution(
            id,
            Dom::Education,
            if magocracy { K::ArcaneSpire } else { K::University },
            if pop > 20_000.0 { Sc::Monumental } else { Sc::Major },
            if magocracy { D::Compound } else { D::Clustered },
            magocracy,
            None,
        ));
        let id = wt.next_inst_id();
        let fortified = wt.rng.next() < 0.2;
        wt.institutions.push(institution(id, Dom::Education, K::Library, Sc::Major, D::Landmark, fortified, None));
    } else if pop >= 3_500.0 {
        let id = wt.next_inst_id();
        wt.institutions.push(institution(id, Dom::Education, K::School, Sc::Minor, D::Dispersed, false, None));
        let id = wt.next_inst_id();
        wt.institutions.push(institution(id, Dom::Education, K::Library, Sc::Standard, D::Landmark, false, None));
    }
    // Commercial (Markets, Hospitality, Maritime, Rail & Skyport Hubs)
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
    let commodity = rep.commodity_profiles.get(&s.id).cloned();
    let rail_degree = rep.rail_degree_by_settlement.get(&(s.id as i64)).copied().unwrap_or(0.0);
    if let Some(c) = &commodity {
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
        let dominant = commodity.as_ref().and_then(|c| c.dominant_commodity);
        wt.institutions.push(institution(
            id,
            Dom::Commercial,
            K::Warehouse,
            if commodity.as_ref().is_some_and(|c| c.is_continental_top_producer) { Sc::Major } else { Sc::Standard },
            D::Portal,
            false,
            Some(match dominant {
                Some(DominantCommodity::Mining) => Some("Ore & Coal Freight Depot".to_string()),
                Some(DominantCommodity::Timber) => Some("Timber & Lumber Yards".to_string()),
                _ => None,
            }),
        ));
    }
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
            } else if commodity.as_ref().is_some_and(|c| c.is_strategic_commodity_town) {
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
    SettlementOntologiesAddWardIsScholarlyHub { commodity, is_scholarly_hub }
}
