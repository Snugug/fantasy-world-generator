//! Emits string-union enums, runtime const arrays, and `TRADE_GOOD_SPECS` directly from Rust.

use crate::{export_decl, format_const_list, HEADER};
use fmg_worldgen::core::city_geometry::{
    CityBuildingKind, CityFortNodeKind, CityGroundKind, CityLandmarkPartRole, CityMicroLabelKind, CityRailCrossing,
    CityStreetTier, CityWaterKind, RailThroatEnd,
};
use fmg_worldgen::core::ontology::{
    AdministrativeTier, ArchitecturalStyle, ArchitectureLayeringMode, Biome, CultureStatus, CultureType, DeityRank,
    EconomicSector, InstitutionDistribution, InstitutionDomain, InstitutionKind, InstitutionScale, LandRouteSurface,
    LanguageKind, LanguageStatus, ManmadeWaterFeature, PolityRegime, PolitySovereignty, ReligionExclusivity,
    ReligionForm, ReligionOriginKind, ReligionOutreach, RiverChannelKind, RiverIslandKind, RiverMouthKind, RouteMedium,
    SacredFigureKind, SettlementScaleBand, SettlementTechLevel, SettlementTerrainFeature, TradeGood, TradeGoodCategory,
    UrbanDensity, ValueToWeight, WallMaterial, WallTopology, WardCultureTag, WardLandUse, WaterfallKind, WealthStratum,
    WorldTone, ARCHITECTURAL_STYLES, BIOMES, HISTORICAL_ARCHITECTURAL_STYLES, TRADE_GOOD_SPECS,
};
use fmg_worldgen::core::rail_stations::RailServiceKind;
use fmg_worldgen::core::rural_economy::{AgrarianRegime, RuralLandUseKind, RuralSiteCategory, RuralSiteKind};
use fmg_worldgen::core::tectonics::{
    SeismicHazardLevel, TectonicBoundaryKind, TectonicCrustKind, VolcanoActivity, VolcanoKind, VolcanoTectonicSetting,
};
use fmg_worldgen::core::world_state::{
    ClimateBandId, LandmassTemplate, MapAspectId, MapFormatId, MapOrientation, RailServicePattern, TravelMode,
    WaterbodyKind,
};
use fmg_worldgen::spatial_hit::HitRiverMouthKind;
use ts_rs::{Config, TS};

fn push_decl<T: TS>(out: &mut String, cfg: &Config) {
    out.push_str(&export_decl::<T>(cfg));
    out.push('\n');
}

fn enum_strs<T: Copy>(items: &[T], as_str: fn(T) -> &'static str) -> Vec<&'static str> {
    items.iter().copied().map(as_str).collect()
}

pub(crate) fn build_enums_world(cfg: &Config) -> String {
    let mut out = String::from(HEADER);
    out.push_str(&format_const_list("BIOMES", &enum_strs(BIOMES, Biome::as_str)));
    push_decl::<Biome>(&mut out, cfg);
    let templates = enum_strs(LandmassTemplate::ALL, LandmassTemplate::as_str);
    out.push_str(&format_const_list("CANONICAL_LANDMASS_TEMPLATES", &templates[..14]));
    out.push_str(&format_const_list("LANDMASS_TEMPLATES", &templates));
    push_decl::<LandmassTemplate>(&mut out, cfg);
    out.push_str(&format_const_list("MAP_FORMAT_IDS", &enum_strs(MapFormatId::ALL, MapFormatId::as_str)));
    push_decl::<MapFormatId>(&mut out, cfg);
    out.push_str(&format_const_list("MAP_ORIENTATIONS", &enum_strs(MapOrientation::ALL, MapOrientation::as_str)));
    push_decl::<MapOrientation>(&mut out, cfg);
    out.push_str(&format_const_list("MAP_ASPECT_IDS", &enum_strs(MapAspectId::ALL, MapAspectId::as_str)));
    push_decl::<MapAspectId>(&mut out, cfg);
    out.push_str(&format_const_list("CLIMATE_BAND_IDS", &enum_strs(ClimateBandId::ALL, ClimateBandId::as_str)));
    push_decl::<ClimateBandId>(&mut out, cfg);
    out.push_str(&format_const_list("TRAVEL_MODES", &enum_strs(TravelMode::ALL, TravelMode::as_str)));
    push_decl::<TravelMode>(&mut out, cfg);
    push_decl::<WaterbodyKind>(&mut out, cfg);
    push_decl::<TectonicCrustKind>(&mut out, cfg);
    push_decl::<TectonicBoundaryKind>(&mut out, cfg);
    push_decl::<VolcanoKind>(&mut out, cfg);
    push_decl::<VolcanoActivity>(&mut out, cfg);
    push_decl::<VolcanoTectonicSetting>(&mut out, cfg);
    push_decl::<SeismicHazardLevel>(&mut out, cfg);
    push_decl::<RiverMouthKind>(&mut out, cfg);
    push_decl::<RiverChannelKind>(&mut out, cfg);
    push_decl::<RiverIslandKind>(&mut out, cfg);
    push_decl::<WaterfallKind>(&mut out, cfg);
    push_decl::<HitRiverMouthKind>(&mut out, cfg);
    push_decl::<RouteMedium>(&mut out, cfg);
    push_decl::<LandRouteSurface>(&mut out, cfg);
    push_decl::<RailServiceKind>(&mut out, cfg);
    push_decl::<RailServicePattern>(&mut out, cfg);
    push_decl::<RailThroatEnd>(&mut out, cfg);
    out
}

fn push_culture_and_religion_enums(out: &mut String, cfg: &Config) {
    let hist = enum_strs(HISTORICAL_ARCHITECTURAL_STYLES, ArchitecturalStyle::as_str);
    let all = enum_strs(ARCHITECTURAL_STYLES, ArchitecturalStyle::as_str);
    out.push_str(&format_const_list("HISTORICAL_ARCHITECTURAL_STYLES", &hist));
    out.push_str(&format_const_list("FANTASY_ARCHITECTURAL_STYLES", &all[hist.len()..]));
    out.push_str(&format_const_list("ARCHITECTURAL_STYLES", &all));
    push_decl::<ArchitecturalStyle>(out, cfg);
    out.push_str(&format_const_list("WORLD_TONES", &enum_strs(WorldTone::ALL, WorldTone::as_str)));
    push_decl::<WorldTone>(out, cfg);
    out.push_str(&format_const_list("CULTURE_TYPES", &enum_strs(CultureType::ALL, CultureType::as_str)));
    push_decl::<CultureType>(out, cfg);
    out.push_str(&format_const_list("LANGUAGE_KINDS", &enum_strs(LanguageKind::ALL, LanguageKind::as_str)));
    push_decl::<LanguageKind>(out, cfg);
    out.push_str(&format_const_list("LANGUAGE_STATUSES", &enum_strs(LanguageStatus::ALL, LanguageStatus::as_str)));
    push_decl::<LanguageStatus>(out, cfg);
    out.push_str(&format_const_list("CULTURE_STATUSES", &enum_strs(CultureStatus::ALL, CultureStatus::as_str)));
    push_decl::<CultureStatus>(out, cfg);
    out.push_str(&format_const_list("RELIGION_FORMS", &enum_strs(ReligionForm::ALL, ReligionForm::as_str)));
    push_decl::<ReligionForm>(out, cfg);
    out.push_str(&format_const_list(
        "RELIGION_EXCLUSIVITIES",
        &enum_strs(ReligionExclusivity::ALL, ReligionExclusivity::as_str),
    ));
    push_decl::<ReligionExclusivity>(out, cfg);
    out.push_str(&format_const_list("RELIGION_OUTREACHES", &enum_strs(ReligionOutreach::ALL, ReligionOutreach::as_str)));
    push_decl::<ReligionOutreach>(out, cfg);
    out.push_str(&format_const_list(
        "RELIGION_ORIGIN_KINDS",
        &enum_strs(ReligionOriginKind::ALL, ReligionOriginKind::as_str),
    ));
    push_decl::<ReligionOriginKind>(out, cfg);
    out.push_str(&format_const_list(
        "SACRED_FIGURE_KINDS",
        &enum_strs(SacredFigureKind::ALL, SacredFigureKind::as_str),
    ));
    push_decl::<SacredFigureKind>(out, cfg);
    push_decl::<DeityRank>(out, cfg);
    push_decl::<PolitySovereignty>(out, cfg);
    push_decl::<PolityRegime>(out, cfg);
}

fn push_rural_and_city_enums(out: &mut String, cfg: &Config) {
    out.push_str(&format_const_list("RURAL_LAND_USE_KINDS", &enum_strs(RuralLandUseKind::ALL, RuralLandUseKind::as_str)));
    push_decl::<RuralLandUseKind>(out, cfg);
    out.push_str("export const RURAL_LAND_USE_CODE: Readonly<Record<RuralLandUseKind, number>> = {\n");
    for (idx, kind) in RuralLandUseKind::ALL.iter().enumerate() {
        out.push_str(&format!("  '{}': {idx},\n", kind.as_str()));
    }
    out.push_str("};\n");
    out.push_str(&format_const_list("AGRARIAN_REGIMES", &enum_strs(AgrarianRegime::ALL, AgrarianRegime::as_str)));
    push_decl::<AgrarianRegime>(out, cfg);
    out.push_str(&format_const_list("RURAL_SITE_KINDS", &enum_strs(RuralSiteKind::ALL, RuralSiteKind::as_str)));
    push_decl::<RuralSiteKind>(out, cfg);
    out.push_str(&format_const_list(
        "RURAL_SITE_CATEGORIES",
        &enum_strs(RuralSiteCategory::ALL, RuralSiteCategory::as_str),
    ));
    push_decl::<RuralSiteCategory>(out, cfg);
    push_decl::<CityGroundKind>(out, cfg);
    push_decl::<CityWaterKind>(out, cfg);
    push_decl::<CityStreetTier>(out, cfg);
    push_decl::<CityRailCrossing>(out, cfg);
    push_decl::<CityBuildingKind>(out, cfg);
    push_decl::<CityLandmarkPartRole>(out, cfg);
    push_decl::<CityFortNodeKind>(out, cfg);
    push_decl::<CityMicroLabelKind>(out, cfg);
}

pub(crate) fn build_enums_ontology(cfg: &Config) -> String {
    let mut out = String::from(HEADER);
    push_culture_and_religion_enums(&mut out, cfg);
    push_decl::<AdministrativeTier>(&mut out, cfg);
    push_decl::<InstitutionDomain>(&mut out, cfg);
    push_decl::<InstitutionKind>(&mut out, cfg);
    out.push_str(&format_const_list(
        "SETTLEMENT_TECH_LEVELS",
        &enum_strs(SettlementTechLevel::ALL, SettlementTechLevel::as_str),
    ));
    push_decl::<SettlementTechLevel>(&mut out, cfg);
    push_decl::<InstitutionScale>(&mut out, cfg);
    push_decl::<InstitutionDistribution>(&mut out, cfg);
    push_decl::<WardLandUse>(&mut out, cfg);
    push_decl::<WealthStratum>(&mut out, cfg);
    push_decl::<UrbanDensity>(&mut out, cfg);
    out.push_str(&format_const_list(
        "ARCHITECTURE_LAYERING_MODES",
        &enum_strs(ArchitectureLayeringMode::ALL, ArchitectureLayeringMode::as_str),
    ));
    push_decl::<ArchitectureLayeringMode>(&mut out, cfg);
    out.push_str(&format_const_list("WARD_CULTURE_TAGS", &enum_strs(WardCultureTag::ALL, WardCultureTag::as_str)));
    push_decl::<WardCultureTag>(&mut out, cfg);
    push_decl::<WallTopology>(&mut out, cfg);
    out.push_str(&format_const_list(
        "SETTLEMENT_SCALE_BANDS",
        &enum_strs(SettlementScaleBand::ALL, SettlementScaleBand::as_str),
    ));
    push_decl::<SettlementScaleBand>(&mut out, cfg);
    push_decl::<WallMaterial>(&mut out, cfg);
    push_decl::<SettlementTerrainFeature>(&mut out, cfg);
    push_decl::<ManmadeWaterFeature>(&mut out, cfg);
    push_decl::<EconomicSector>(&mut out, cfg);
    push_decl::<TradeGoodCategory>(&mut out, cfg);
    push_rural_and_city_enums(&mut out, cfg);
    out
}

pub(crate) fn build_trade_goods(cfg: &Config) -> String {
    let mut out = String::from(HEADER);
    out.push_str("import type { EconomicSector, TradeGoodCategory } from './enums-ontology.js';\n\n");
    let raw: Vec<&str> = TRADE_GOOD_SPECS
        .iter()
        .filter(|s| s.category == TradeGoodCategory::Raw)
        .map(|s| s.id.as_str())
        .collect();
    let mfg: Vec<&str> = TRADE_GOOD_SPECS
        .iter()
        .filter(|s| s.category == TradeGoodCategory::Manufactured)
        .map(|s| s.id.as_str())
        .collect();
    out.push_str(&format_const_list("RAW_TRADE_GOODS", &raw));
    out.push_str("export type RawTradeGood = (typeof RAW_TRADE_GOODS)[number];\n\n");
    out.push_str(&format_const_list("MANUFACTURED_TRADE_GOODS", &mfg));
    out.push_str("export type ManufacturedTradeGood = (typeof MANUFACTURED_TRADE_GOODS)[number];\n\n");
    out.push_str("export const TRADE_GOODS = [...RAW_TRADE_GOODS, ...MANUFACTURED_TRADE_GOODS] as const;\n");
    push_decl::<TradeGood>(&mut out, cfg);
    out.push_str(
        "\nexport interface TradeGoodSpec {\n\
         \x20 id: TradeGood;\n\
         \x20 category: TradeGoodCategory;\n\
         \x20 inputs: readonly TradeGood[];\n\
         \x20 primarySector: EconomicSector;\n\
         \x20 valueToWeight: 'bulk' | 'medium' | 'high';\n\
         }\n\n\
         export const TRADE_GOOD_SPECS: Readonly<Record<TradeGood, TradeGoodSpec>> = {\n",
    );
    for spec in &TRADE_GOOD_SPECS {
        let vw = match spec.value_to_weight {
            ValueToWeight::Bulk => "bulk",
            ValueToWeight::Medium => "medium",
            ValueToWeight::High => "high",
        };
        let inputs: Vec<String> = spec.inputs.iter().map(|g| format!("'{}'", g.as_str())).collect();
        out.push_str(&format!(
            "  '{}': {{ id: '{}', category: '{}', inputs: [{}], primarySector: '{}', valueToWeight: '{}' }},\n",
            spec.id.as_str(),
            spec.id.as_str(),
            spec.category.as_str(),
            inputs.join(", "),
            spec.primary_sector.as_str(),
            vw,
        ));
    }
    out.push_str("};\n");
    out
}
