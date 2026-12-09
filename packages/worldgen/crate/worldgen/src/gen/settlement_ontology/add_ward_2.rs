//! Port of packages/generator/src/settlement-ontology/add-ward-2.ts.
//!
//! Part of `settlementOntologiesAddWard`: `craftRng`, `hasRiverWater`, `grainAvail`, `livestockAvail`,
//! `miningAvail`, `timberAvail` and what goes with them, ending with the `addWard` helper.

use super::is_scholarly_hub::SettlementOntologiesAddWardIsScholarlyHub;
use super::wall_topology::{institution, tag, SettlementOntologiesAddWardWallTopology};
use crate::core::{
    create_prng, derive_seed, AdministrativeTier, Biome, InstitutionDistribution, InstitutionDomain, InstitutionKind,
    InstitutionScale, RouteMedium, Settlement, SettlementTerrainFeature, UrbanDensity, WallTopology, Ward, WardLandUse,
    WealthStratum,
};
use fmg_js::JsObject;

/// The wards list and the `addWard` helper (returns the index of the new ward in `wards`).
pub struct SettlementOntologiesAddWardAddWard {
    pub wards: Vec<Ward>,
    ward_seq: u32,
    settlement_id: u32,
}

impl SettlementOntologiesAddWardAddWard {
    pub fn add_ward(
        &mut self,
        name: &str,
        land_use: WardLandUse,
        wealth: WealthStratum,
        density: UrbanDensity,
        enclosure_rank: u32,
    ) -> usize {
        let w = Ward {
            id: format!("s{}-ward-{}", self.settlement_id, self.ward_seq),
            name: name.to_string(),
            land_use,
            wealth,
            density,
            enclosure_rank,
            institution_ids: Vec::new(),
            pinned: false,
            culture_tag: None,
            culture_id: None,
        };
        self.ward_seq += 1;
        self.wards.push(w);
        self.wards.len() - 1
    }
}

fn get(o: &JsObject<f64>, k: &str) -> f64 {
    o.get(k).copied().unwrap_or(0.0)
}

pub fn settlement_ontologies_add_ward_add_ward(
    s: &Settlement,
    wt: &mut SettlementOntologiesAddWardWallTopology,
    hub: &SettlementOntologiesAddWardIsScholarlyHub,
) -> SettlementOntologiesAddWardAddWard {
    use InstitutionDistribution as D;
    use InstitutionDomain as Dom;
    use InstitutionKind as K;
    use InstitutionScale as Sc;
    let pop = s.population;
    let capital = s.administrative_tier == AdministrativeTier::Capital;
    let commodity = hub.commodity.as_ref();
    let is_scholarly_hub = hub.is_scholarly_hub;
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
    // Local & Peri-Urban Craft / Processing Industries (separate derived PRNG so upstream draws stay invariant)
    let mut craft_rng = create_prng(derive_seed(s.city_seed as f64, "craft-institutions:v1"));
    let has_river_water = wt.features.contains(&SettlementTerrainFeature::RiverCrossing) || wt.flux >= 6.0;
    let production = &s.economy.production;
    let sectors = &s.economy.sectors;
    let surplus = &s.economy.surplus_deficit;
    let grain_avail = commodity.map_or(0.0, |c| c.grain_score) >= 0.18 || get(production, "grain") > 0.0;
    let livestock_avail = commodity.map_or(0.0, |c| c.livestock_score) >= 0.25 || get(production, "livestock") > 0.0;
    let mining_avail = commodity.map_or(0.0, |c| c.mining_score) >= 0.22 || get(production, "ore") > 0.0;
    if pop >= 450.0 && (grain_avail || has_river_water) {
        let id = wt.next_inst_id();
        wt.institutions.push(institution(
            id,
            Dom::Commercial,
            K::Mill,
            if pop >= 18_000.0 {
                Sc::Major
            } else if pop >= 3_500.0 {
                Sc::Standard
            } else {
                Sc::Minor
            },
            D::Portal,
            false,
            tag(if has_river_water { "Watermill" } else { "Windmill" }),
        ));
    }
    if pop >= 700.0 || (pop >= 350.0 && craft_rng.next() < 0.65) {
        let id = wt.next_inst_id();
        wt.institutions.push(institution(
            id,
            Dom::Commercial,
            K::Smithy,
            if mining_avail && pop >= 8_000.0 {
                Sc::Major
            } else if pop >= 3_000.0 {
                Sc::Standard
            } else {
                Sc::Minor
            },
            D::Dispersed,
            false,
            Some(if mining_avail { Some("Ironworks".to_string()) } else { None }),
        ));
    }
    if pop >= 1_400.0 {
        let id = wt.next_inst_id();
        wt.institutions.push(institution(
            id,
            Dom::Commercial,
            K::Bakery,
            if pop >= 14_000.0 { Sc::Standard } else { Sc::Minor },
            D::Dispersed,
            false,
            None,
        ));
    }
    if pop >= 2_200.0
        && (grain_avail || wt.biome == Biome::MediterraneanScrub || pop >= 2_500.0 || craft_rng.next() < 0.6)
    {
        let brew_tag = if get(production, "wine") > 1.0 {
            Some("Winery".to_string())
        } else if get(production, "cider") > 1.0 {
            Some("Cider Press".to_string())
        } else {
            None
        };
        let id = wt.next_inst_id();
        wt.institutions.push(institution(
            id,
            Dom::Commercial,
            K::Brewery,
            if pop >= 16_000.0 { Sc::Major } else { Sc::Standard },
            D::Dispersed,
            false,
            Some(brew_tag),
        ));
    }
    if pop >= 2_800.0 && (livestock_avail || has_river_water || pop >= 8_000.0) {
        let id = wt.next_inst_id();
        wt.institutions.push(institution(
            id,
            Dom::Commercial,
            K::Tannery,
            if pop >= 18_000.0 { Sc::Major } else { Sc::Standard },
            D::Portal,
            false,
            None,
        ));
    }
    if pop >= 2_500.0 && (pop >= 5_000.0 || craft_rng.next() < 0.72) {
        let id = wt.next_inst_id();
        wt.institutions.push(institution(
            id,
            Dom::Commercial,
            K::Kiln,
            if pop >= 20_000.0 { Sc::Major } else { Sc::Standard },
            D::Dispersed,
            false,
            None,
        ));
    }
    // Expanded raw-material & urban trade craft institutions (distinct from brewery/smithy/kiln)
    let timber_avail = commodity.map_or(0.0, |c| c.timber_score) >= 0.20 || get(production, "timber") > 10.0;
    let wool_or_textiles_avail =
        get(production, "wool") > 1.0 || get(production, "textiles") > 0.5 || get(sectors, "textiles") >= 0.05;
    let stone_avail = get(production, "stone") > 10.0
        || get(sectors, "quarrying") >= 0.06
        || get(sectors, "masonry") >= 0.06
        || wt.wall_topology != WallTopology::Unwalled;
    let gems_or_high_wealth = get(production, "gems") > 0.05
        || get(surplus, "gems") > 0.02
        || capital
        || (pop >= 8_000.0 && s.economy.prosperity >= 0.62);
    let spirits_avail = get(production, "spirits") > 1.0 || get(production, "fruit") > 5.0 || grain_avail;
    let glass_avail = get(production, "glassware") > 0.2;
    // General goods / provisioner shop in nearly every town and city
    if pop >= 650.0 {
        let id = wt.next_inst_id();
        wt.institutions.push(institution(
            id,
            Dom::Commercial,
            K::GeneralStore,
            if pop >= 16_000.0 { Sc::Standard } else { Sc::Minor },
            D::Clustered,
            false,
            None,
        ));
    }
    // Carpenter / joiner / furniture woodworker (timber-backed or any substantial town)
    if pop >= 1_200.0 && (timber_avail || pop >= 3_500.0 || craft_rng.next() < 0.6) {
        let id = wt.next_inst_id();
        wt.institutions.push(institution(
            id,
            Dom::Commercial,
            K::Carpenter,
            if timber_avail && pop >= 12_000.0 {
                Sc::Major
            } else if pop >= 4_000.0 {
                Sc::Standard
            } else {
                Sc::Minor
            },
            D::Dispersed,
            false,
            None,
        ));
    }
    // Tailor / weaver / clothier (wool & textiles)
    if pop >= 1_800.0 && (wool_or_textiles_avail || pop >= 4_500.0) {
        let id = wt.next_inst_id();
        wt.institutions.push(institution(
            id,
            Dom::Commercial,
            K::Tailor,
            if wool_or_textiles_avail && pop >= 14_000.0 {
                Sc::Major
            } else if pop >= 5_000.0 {
                Sc::Standard
            } else {
                Sc::Minor
            },
            D::Dispersed,
            false,
            None,
        ));
    }
    // Distillery (spirits / liquor — distinct from brewery)
    if pop >= 3_400.0 && spirits_avail && (pop >= 10_000.0 || craft_rng.next() < 0.58) {
        let id = wt.next_inst_id();
        wt.institutions.push(institution(
            id,
            Dom::Commercial,
            K::Distillery,
            if pop >= 20_000.0 { Sc::Major } else { Sc::Standard },
            D::Dispersed,
            false,
            None,
        ));
    }
    // Stonemason yard (stone/quarrying/fortified towns)
    if pop >= 3_200.0 && stone_avail && (pop >= 9_000.0 || craft_rng.next() < 0.52) {
        let id = wt.next_inst_id();
        wt.institutions.push(institution(
            id,
            Dom::Commercial,
            K::Stonemason,
            if pop >= 18_000.0 { Sc::Major } else { Sc::Standard },
            D::Dispersed,
            false,
            None,
        ));
    }
    // Jeweler / goldsmith / lapidary (gem-mining towns, capitals, and prosperous cities)
    if gems_or_high_wealth && (pop >= 3_000.0 || get(production, "gems") > 0.05) {
        let id = wt.next_inst_id();
        wt.institutions.push(institution(
            id,
            Dom::Commercial,
            K::Jeweler,
            if capital || get(production, "gems") > 0.2 { Sc::Major } else { Sc::Standard },
            D::Clustered,
            false,
            None,
        ));
    }
    // Glassworks (cities manufacturing glassware or large craft centers)
    if pop >= 6_500.0 && (glass_avail || (pop >= 18_000.0 && craft_rng.next() < 0.48)) {
        let id = wt.next_inst_id();
        wt.institutions.push(institution(
            id,
            Dom::Commercial,
            K::Glassworks,
            if pop >= 22_000.0 { Sc::Major } else { Sc::Standard },
            D::Dispersed,
            false,
            None,
        ));
    }
    // Paper mill (towns producing/selling paper or scholarly timber hubs)
    let paper_avail = get(production, "paper") > 0.04
        || get(surplus, "paper") > 0.04
        || (is_scholarly_hub && timber_avail && pop >= 4_500.0);
    if paper_avail && pop >= 2_500.0 {
        let id = wt.next_inst_id();
        wt.institutions.push(institution(
            id,
            Dom::Commercial,
            K::PaperMill,
            if get(production, "paper") > 1.5 || pop >= 18_000.0 { Sc::Major } else { Sc::Standard },
            D::Dispersed,
            false,
            None,
        ));
    }
    // Ensure grain-milling towns also have a granary to store flour & grain
    if pop >= 1_800.0 && grain_avail && !wt.institutions.iter().any(|i| i.kind == K::Granary) {
        let id = wt.next_inst_id();
        wt.institutions.push(institution(
            id,
            Dom::Civic,
            K::Granary,
            if pop >= 14_000.0 { Sc::Major } else { Sc::Standard },
            D::Portal,
            false,
            None,
        ));
    }
    // 5. Wards partitioned across wealth, land use, and enclosureRank
    SettlementOntologiesAddWardAddWard { wards: Vec::new(), ward_seq: 1, settlement_id: s.id }
}
