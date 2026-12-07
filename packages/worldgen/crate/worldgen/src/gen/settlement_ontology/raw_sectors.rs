//! Port of packages/generator/src/settlement-ontology/raw-sectors.ts.
//!
//! Part of `settlementOntologiesAddWard`: wards, `rawSectors`, `gScore`, `sectorTotal`,
//! `normalizedSectors`, and the settlement's final economy, institutions, wards and boundary.

use super::add_ward_2::SettlementOntologiesAddWardAddWard;
use super::detect_terrain_features::build_settlement_boundary;
use super::is_scholarly_hub::SettlementOntologiesAddWardIsScholarlyHub;
use super::register_endpoint::SettlementOntologiesRegisterEndpoint;
use super::wall_topology::SettlementOntologiesAddWardWallTopology;
use crate::core::{
    AdministrativeTier, ArchitectureLayeringMode, Biome, InstitutionDistribution, InstitutionDomain, InstitutionKind,
    InstitutionScale, PolityRegime, ReligionForm, Settlement, SettlementEconomy, SettlementTerrainFeature,
    UrbanDensity, WallTopology, WardCultureTag, WardLandUse, WealthStratum, WorldState,
};
use fmg_js as js;
use fmg_js::JsObject;

pub fn settlement_ontologies_add_ward_raw_sectors(
    state: &WorldState,
    rep: &SettlementOntologiesRegisterEndpoint,
    s: &mut Settlement,
    mut wt: SettlementOntologiesAddWardWallTopology,
    hub: SettlementOntologiesAddWardIsScholarlyHub,
    mut aw: SettlementOntologiesAddWardAddWard,
) {
    use InstitutionKind as K;
    let pop = s.population;
    let tier = s.administrative_tier;
    let polity = wt.polity.map(|p| &state.polities[p]);
    let regime = polity.map(|p| p.regime);
    let wall_topology = wt.wall_topology;
    let arch = wt.arch.clone();
    let harbor = wt.features.contains(&SettlementTerrainFeature::Harbor);
    let commodity = hub.commodity.as_ref();
    let is_scholarly_hub = hub.is_scholarly_hub;
    let institutions = &mut wt.institutions;
    if pop < 2_500.0 {
        let center = aw.add_ward(
            "Village Commons",
            WardLandUse::Residential,
            WealthStratum::Modest,
            UrbanDensity::Sparse,
            if wall_topology == WallTopology::Unwalled { 0 } else { 1 },
        );
        aw.add_ward("Outlying Farms", WardLandUse::Agrarian, WealthStratum::Poor, UrbanDensity::Sparse, 0);
        let park_ward = wt.parkland_name.map(|name| {
            aw.add_ward(
                name,
                WardLandUse::Parkland,
                WealthStratum::Modest,
                UrbanDensity::Sparse,
                if wall_topology == WallTopology::Unwalled { 0 } else { 1 },
            )
        });
        for inst in institutions.iter_mut() {
            let target = match park_ward {
                Some(p) if inst.kind == K::Park || inst.kind == K::Garden => p,
                _ => center,
            };
            inst.anchored_ward_id = Some(aw.wards[target].id.clone());
            aw.wards[target].institution_ids.push(inst.id.clone());
        }

        if arch.layering_mode == ArchitectureLayeringMode::DualCity {
            aw.wards[center].culture_tag = Some(WardCultureTag::CitadelEnclave);
            aw.wards[center].culture_id = Some(polity.map_or(s.culture_id, |p| p.dominant_culture_id));
        } else if arch.layering_mode == ArchitectureLayeringMode::ConquestOverlay
            && arch.substrate_culture_id.is_some_and(|c| c != 0)
        {
            aw.wards[center].culture_tag = Some(WardCultureTag::OldTown);
            aw.wards[center].culture_id = arch.substrate_culture_id;
        }
    } else {
        let max_enclosure: u32 = match wall_topology {
            WallTopology::ConcentricRings => 3,
            WallTopology::WardWalls => 2,
            WallTopology::RingWall => 1,
            WallTopology::Unwalled => 0,
        };
        let high_ward = aw.add_ward(
            "Upper Ward",
            if tier == AdministrativeTier::Capital { WardLandUse::Civic } else { WardLandUse::Residential },
            WealthStratum::Elite,
            UrbanDensity::Sparse,
            max_enclosure,
        );
        let sub_ward_enclosure = if max_enclosure > 0 { std::cmp::max(1, max_enclosure - 1) } else { 0 };
        let market_ward = aw.add_ward(
            "Trades & Market Ward",
            WardLandUse::Commercial,
            WealthStratum::Affluent,
            UrbanDensity::Moderate,
            sub_ward_enclosure,
        );
        let craft_ward = aw.add_ward(
            "Artisans Quarter",
            WardLandUse::Artisanal,
            WealthStratum::Modest,
            UrbanDensity::Dense,
            if max_enclosure > 0 { 1 } else { 0 },
        );
        let outer_ward = aw.add_ward(
            "Outer Sprawl",
            if harbor { WardLandUse::Maritime } else { WardLandUse::Industrial },
            WealthStratum::Poor,
            UrbanDensity::Dense,
            0,
        );

        let park_ward = wt.parkland_name.map(|name| {
            aw.add_ward(
                name,
                WardLandUse::Parkland,
                if tier == AdministrativeTier::Capital { WealthStratum::Affluent } else { WealthStratum::Modest },
                UrbanDensity::Sparse,
                max_enclosure.saturating_sub(1),
            )
        });

        let academic_ward = if is_scholarly_hub {
            Some(aw.add_ward(
                "Collegiate Precinct",
                WardLandUse::Academic,
                WealthStratum::Affluent,
                UrbanDensity::Moderate,
                sub_ward_enclosure,
            ))
        } else {
            None
        };
        let needs_sacred_ward = wt.is_major_holy_site || regime == Some(PolityRegime::Theocracy) || pop > 12_000.0;
        let sacred_ward_name = if let Some(h) = wt.hearth_rel {
            let h = &state.religions[h];
            match h.deities.first() {
                Some(d) if h.form == ReligionForm::Patron => format!("{} Sanctuary", d.name),
                _ => format!("{} Precinct", h.name),
            }
        } else if let Some(p) = wt.primary_faith {
            format!("{} Precinct", state.religions[p].name)
        } else {
            "Temple Precinct".to_string()
        };
        let sacred_ward = if needs_sacred_ward {
            Some(aw.add_ward(&sacred_ward_name, WardLandUse::Sacred, WealthStratum::Affluent, UrbanDensity::Moderate, max_enclosure))
        } else {
            None
        };

        for inst in institutions.iter_mut() {
            let mut target = market_ward;
            if (inst.kind == K::Park || inst.kind == K::Garden) && park_ward.is_some() {
                target = park_ward.unwrap();
            } else if matches!(
                inst.kind,
                K::Mill | K::Granary
                    | K::Smithy
                    | K::Bakery
                    | K::Brewery
                    | K::Distillery
                    | K::Tannery
                    | K::Kiln
                    | K::Carpenter
                    | K::Tailor
                    | K::Glassworks
                    | K::Stonemason
                    | K::PaperMill
                    | K::Manufactory
            ) {
                target = craft_ward;
            } else if inst.kind == K::GeneralStore || inst.kind == K::Jeweler {
                target = market_ward;
            } else if inst.domain == InstitutionDomain::Civic
                || (inst.domain == InstitutionDomain::Military && inst.kind == K::Barracks)
            {
                target = high_ward;
            } else if inst.domain == InstitutionDomain::Education && academic_ward.is_some() {
                target = academic_ward.unwrap();
            } else if inst.domain == InstitutionDomain::Religious
                && sacred_ward.is_some()
                && wt.primary_religious_inst_ids.contains(&inst.id)
                && (inst.kind == K::Temple || inst.kind == K::Monastery || inst.kind == K::Necropolis)
            {
                target = sacred_ward.unwrap();
            } else if (inst.kind == K::Skyport || inst.kind == K::TeleportationCircle)
                && inst.distribution == InstitutionDistribution::Landmark
            {
                target = high_ward;
            } else if inst.distribution == InstitutionDistribution::Portal || inst.kind == K::Harbor {
                target = outer_ward;
            } else if inst.distribution == InstitutionDistribution::Dispersed {
                target = craft_ward;
            }

            inst.anchored_ward_id = Some(aw.wards[target].id.clone());
            aw.wards[target].institution_ids.push(inst.id.clone());
        }

        // Cultural ward tagging honoring outside-in enclosureRank (0 = Outer Sprawl, maxEnclosure = Upper Ward)
        if arch.layering_mode == ArchitectureLayeringMode::DualCity {
            aw.wards[high_ward].culture_tag = Some(WardCultureTag::CitadelEnclave);
            aw.wards[high_ward].culture_id = Some(polity.map_or(s.culture_id, |p| p.dominant_culture_id));
        } else if arch.layering_mode == ArchitectureLayeringMode::ConquestOverlay
            && arch.substrate_culture_id.is_some_and(|c| c != 0)
        {
            let core_target = if aw.wards[market_ward].enclosure_rank > 0 { market_ward } else { high_ward };
            aw.wards[core_target].culture_tag = Some(WardCultureTag::OldTown);
            aw.wards[core_target].culture_id = arch.substrate_culture_id;
        }

        let is_cosmopolitan_hub = harbor || s.economy.trade_throughput > rep.median_trade;
        if let (true, Some(culture_shares)) = (is_cosmopolitan_hub, s.culture_shares.as_ref()) {
            let mut minority_entries: Vec<(f64, f64)> = Vec::new();
            for (k, &v) in culture_shares.iter() {
                let cid = js::num::string_to_number(&k);
                let known = cid >= 0.0 && cid < 4294967296.0 && cid.trunc() == cid && rep.culture_by_id.contains_key(&(cid as u32));
                if cid != s.culture_id as f64
                    && (arch.layering_mode != ArchitectureLayeringMode::ConquestOverlay
                        || Some(cid) != arch.substrate_culture_id.map(|c| c as f64))
                    && v >= 0.08
                    && known
                {
                    minority_entries.push((cid, v));
                }
            }
            let style_of = |cid: f64| state.cultures[rep.culture_by_id[&(cid as u32)]].architectural_style;
            js::sort::sort_by(&mut minority_entries, |a, b| {
                let a_diff = if style_of(a.0) != arch.primary_style { 1.0 } else { 0.0 };
                let b_diff = if style_of(b.0) != arch.primary_style { 1.0 } else { 0.0 };
                if b_diff != a_diff {
                    return b_diff - a_diff;
                }
                let d = b.1 - a.1;
                if js::truthy(d) {
                    d
                } else {
                    a.0 - b.0
                }
            });
            if let Some(&(min_cid, _)) = minority_entries.first() {
                let min_cult = &state.cultures[rep.culture_by_id[&(min_cid as u32)]];
                let fq_target = if aw.wards[outer_ward].land_use == WardLandUse::Maritime
                    && aw.wards[outer_ward].culture_tag.is_none()
                {
                    Some(outer_ward)
                } else if aw.wards[market_ward].culture_tag.is_none() {
                    Some(market_ward)
                } else if aw.wards[outer_ward].culture_tag.is_none() {
                    Some(outer_ward)
                } else {
                    None
                };
                if let Some(t) = fq_target {
                    aw.wards[t].culture_tag = Some(WardCultureTag::ForeignQuarter);
                    aw.wards[t].culture_id = Some(min_cid as u32);
                    aw.wards[t].name = format!("{} Quarter", min_cult.name);
                }
            }
        }
    }
    // 6. Economic sector weights informed by 2-ring hinterland commodity production
    let biome = wt.biome;
    let biome_str = biome.as_str();
    let mut raw_sectors: JsObject<f64> = JsObject::new();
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
        js::max(0.12, g_score * 0.65 + if commodity.is_some_and(|c| c.is_polity_top_grain) { 0.22 } else { 0.0 }),
    );
    if commodity.map_or(0.0, |c| c.livestock_score) >= 0.45 || biome == Biome::Savanna || biome == Biome::MediterraneanScrub {
        raw_sectors.insert("livestock", js::max(0.28, commodity.map_or(0.5, |c| c.livestock_score) * 0.48));
    }
    if commodity.map_or(0.0, |c| c.timber_score) >= 0.32 || biome_str.contains("forest") {
        raw_sectors.insert(
            "forestry",
            js::max(
                0.3,
                commodity.map_or(0.5, |c| c.timber_score) * 0.62
                    + if commodity.is_some_and(|c| c.is_polity_top_timber) { 0.22 } else { 0.0 },
            ),
        );
    }
    if commodity.map_or(0.0, |c| c.mining_score) >= 0.36 || wt.elev > 700.0 {
        raw_sectors.insert(
            "mining",
            js::max(
                0.32,
                commodity.map_or(0.55, |c| c.mining_score) * 0.65
                    + if commodity.is_some_and(|c| c.is_polity_top_mining) { 0.22 } else { 0.0 },
            ),
        );
        raw_sectors.insert("metallurgy", js::max(0.22, commodity.map_or(0.5, |c| c.mining_score) * 0.42));
    }
    if harbor {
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
    let total = raw_sectors.values().fold(0.0, |a, &b| a + b);
    let sector_total = if js::truthy(total) { total } else { 1.0 };
    let mut normalized_sectors: JsObject<f64> = JsObject::new();
    for (k, &v) in raw_sectors.iter() {
        normalized_sectors.insert(&k, js::num::string_to_number(&js::num::to_fixed(v / sector_total, 4)));
    }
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
