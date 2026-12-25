//! Implements `add_craft_institutions` for settlement ontology.

use super::settlement_site::{institution, tag, SettlementSite};
use crate::core::{
    create_prng, derive_seed, AdministrativeTier, Biome, EconomicSector as Sec, InstitutionDistribution as D,
    InstitutionDomain as Dom, InstitutionKind as K, InstitutionScale as Sc, Prng, Settlement, SettlementTerrainFeature,
    TradeGood as G, WallTopology,
};
use crate::gen::rail::SettlementCommodityProfile;

/// What the settlement and its hinterland supply to more than one craft.
struct CraftSupplies {
    pop: f64,
    capital: bool,
    has_river_water: bool,
    grain_avail: bool,
    livestock_avail: bool,
    mining_avail: bool,
    timber_avail: bool,
}

/// Local & Peri-Urban Craft / Processing Industries (separate derived PRNG so upstream draws stay invariant)
pub(super) fn add_craft_institutions(
    s: &Settlement,
    wt: &mut SettlementSite,
    commodity: Option<&SettlementCommodityProfile>,
    is_scholarly_hub: bool,
) {
    let mut craft_rng = create_prng(derive_seed(s.city_seed as f64, "craft-institutions:v1"));
    let production = &s.economy.production;
    let supplies = CraftSupplies {
        pop: s.population,
        capital: s.administrative_tier == AdministrativeTier::Capital,
        has_river_water: wt.features.contains(&SettlementTerrainFeature::RiverCrossing) || wt.flux >= 6.0,
        grain_avail: commodity.map_or(0.0, |c| c.grain_score) >= 0.18 || production.get_or0(G::Grain) > 0.0,
        livestock_avail: commodity.map_or(0.0, |c| c.livestock_score) >= 0.25 || production.get_or0(G::Livestock) > 0.0,
        mining_avail: commodity.map_or(0.0, |c| c.mining_score) >= 0.22 || production.get_or0(G::Ore) > 0.0,
        timber_avail: commodity.map_or(0.0, |c| c.timber_score) >= 0.20 || production.get_or0(G::Timber) > 10.0,
    };
    add_mill_and_smithy(wt, &mut craft_rng, &supplies);
    add_food_and_hide_crafts(s, wt, &mut craft_rng, &supplies);
    // Expanded raw-material & urban trade craft institutions (distinct from brewery/smithy/kiln)
    add_everyday_trade_crafts(s, wt, &mut craft_rng, &supplies);
    add_distillery_and_stonemason(s, wt, &mut craft_rng, &supplies);
    add_jeweler_and_glassworks(s, wt, &mut craft_rng, &supplies);
    add_paper_mill_and_granary(s, wt, &supplies, is_scholarly_hub);
}

/// The mill (on river water or grain) and the smithy.
fn add_mill_and_smithy(wt: &mut SettlementSite, craft_rng: &mut Prng, supplies: &CraftSupplies) {
    let &CraftSupplies { pop, has_river_water, grain_avail, mining_avail, .. } = supplies;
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
    if pop >= 700.0 || (pop >= 350.0 && craft_rng.next_unit() < 0.65) {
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
}

/// The bakery, brewery (or winery or cider press), tannery and kiln.
fn add_food_and_hide_crafts(s: &Settlement, wt: &mut SettlementSite, craft_rng: &mut Prng, supplies: &CraftSupplies) {
    let &CraftSupplies { pop, has_river_water, grain_avail, livestock_avail, .. } = supplies;
    let production = &s.economy.production;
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
        && (grain_avail || wt.biome == Biome::MediterraneanScrub || pop >= 2_500.0 || craft_rng.next_unit() < 0.6)
    {
        let brew_tag = if production.get_or0(G::Wine) > 1.0 {
            Some("Winery".to_string())
        } else if production.get_or0(G::Cider) > 1.0 {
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
    if pop >= 2_500.0 && (pop >= 5_000.0 || craft_rng.next_unit() < 0.72) {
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
}

/// The general store, carpenter and tailor.
fn add_everyday_trade_crafts(s: &Settlement, wt: &mut SettlementSite, craft_rng: &mut Prng, supplies: &CraftSupplies) {
    let &CraftSupplies { pop, timber_avail, .. } = supplies;
    let production = &s.economy.production;
    let sectors = &s.economy.sectors;
    let wool_or_textiles_avail = production.get_or0(G::Wool) > 1.0
        || production.get_or0(G::Textiles) > 0.5
        || production.get_or0(G::RawSilk) > 0.1
        || production.get_or0(G::SilkTextiles) > 0.05
        || sectors.get_or0(Sec::Textiles) >= 0.05;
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
    if pop >= 1_200.0 && (timber_avail || pop >= 3_500.0 || craft_rng.next_unit() < 0.6) {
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
}

/// The distillery and the stonemason's yard.
fn add_distillery_and_stonemason(s: &Settlement, wt: &mut SettlementSite, craft_rng: &mut Prng, supplies: &CraftSupplies) {
    let &CraftSupplies { pop, grain_avail, .. } = supplies;
    let production = &s.economy.production;
    let sectors = &s.economy.sectors;
    let stone_avail = production.get_or0(G::Stone) > 10.0
        || sectors.get_or0(Sec::Quarrying) >= 0.06
        || sectors.get_or0(Sec::Masonry) >= 0.06
        || wt.wall_topology != WallTopology::Unwalled;
    let spirits_avail = production.get_or0(G::Spirits) > 1.0 || production.get_or0(G::Fruit) > 5.0 || grain_avail;
    // Distillery (spirits / liquor — distinct from brewery)
    if pop >= 3_400.0 && spirits_avail && (pop >= 10_000.0 || craft_rng.next_unit() < 0.58) {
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
    if pop >= 3_200.0 && stone_avail && (pop >= 9_000.0 || craft_rng.next_unit() < 0.52) {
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
}

/// The jeweler and the glassworks.
fn add_jeweler_and_glassworks(s: &Settlement, wt: &mut SettlementSite, craft_rng: &mut Prng, supplies: &CraftSupplies) {
    let &CraftSupplies { pop, capital, .. } = supplies;
    let production = &s.economy.production;
    let surplus = &s.economy.surplus_deficit;
    let gems_or_high_wealth = production.get_or0(G::Gems) > 0.05
        || surplus.get_or0(G::Gems) > 0.02
        || capital
        || (pop >= 8_000.0 && s.economy.prosperity >= 0.62);
    let glass_avail = production.get_or0(G::Glassware) > 0.2;
    // Jeweler / goldsmith / lapidary (gem-mining towns, capitals, and prosperous cities)
    if gems_or_high_wealth && (pop >= 3_000.0 || production.get_or0(G::Gems) > 0.05) {
        let id = wt.next_inst_id();
        wt.institutions.push(institution(
            id,
            Dom::Commercial,
            K::Jeweler,
            if capital || production.get_or0(G::Gems) > 0.2 { Sc::Major } else { Sc::Standard },
            D::Clustered,
            false,
            None,
        ));
    }
    // Glassworks (cities manufacturing glassware or large craft centers)
    if pop >= 6_500.0 && (glass_avail || (pop >= 18_000.0 && craft_rng.next_unit() < 0.48)) {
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
}

/// The paper mill, and a granary for a grain-milling town that has none.
fn add_paper_mill_and_granary(s: &Settlement, wt: &mut SettlementSite, supplies: &CraftSupplies, is_scholarly_hub: bool) {
    let &CraftSupplies { pop, grain_avail, timber_avail, .. } = supplies;
    let production = &s.economy.production;
    let surplus = &s.economy.surplus_deficit;
    // Paper mill (towns producing/selling paper or scholarly timber hubs)
    let paper_avail = production.get_or0(G::Paper) > 0.04
        || surplus.get_or0(G::Paper) > 0.04
        || (is_scholarly_hub && timber_avail && pop >= 4_500.0);
    if paper_avail && pop >= 2_500.0 {
        let id = wt.next_inst_id();
        wt.institutions.push(institution(
            id,
            Dom::Commercial,
            K::PaperMill,
            if production.get_or0(G::Paper) > 1.5 || pop >= 18_000.0 { Sc::Major } else { Sc::Standard },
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
}
