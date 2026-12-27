//! Emits TypeScript interfaces/types for Rust wire structs via `ts_rs::TS::decl()`.

use crate::{export_decl, HEADER};
use fmg_worldgen::core::city_geometry::{
    CityBuildingFootprint, CityFortNode, CityGroundArea, CityLandmarkFeature, CityLandmarkPart, CityMicroLabel,
    CityPeriUrbanBelt, CityRailApproach, CityRailServiceEndBands, CityRailServicePath, CityStreetSegment,
    CityTransitHubs, CityTransitRailApproaches, CityTransitRailServices, CityWallSegment, CityWardPolygon,
    CityWaterArea, CityWaterLine, RailThroatEnds, RealizedSettlementGeometry,
};
use fmg_worldgen::core::geo::GeoBounds;
use fmg_worldgen::core::ontology::{
    ArchitecturalSphere, Culture, Deity, Institution, Language, Municipality, Namebase, Polity, Province, Religion,
    River, RiverChannel, RiverWaterPolygon, Route, RouteTraffic, Settlement, SettlementArchitecture, SettlementEconomy,
    SettlementPhysicalForm, StateSuffixRule, Ward, Waterfall, WealthShares,
};
use fmg_worldgen::core::rural_economy::{RealizedRuralSiteGeometry, RuralSite, RuralSiteContext};
use fmg_worldgen::core::tectonics::{TectonicBoundary, TectonicPlate, Volcano};
use fmg_worldgen::core::world_state::{
    MeshGraph, RailService, RailShortWorking, RailThroughPortion, SettlementCountParam, TransportTechOverrides,
    TransportTechParams, Waterbody, WorldCells, WorldGenerationOverrides, WorldEdit, WorldGenerationParams, WorldMeta, WorldState,
};
use fmg_worldgen::spatial_hit::{
    HitBuildingDetails, HitCultureShare, HitLandmarkDetails, HitLanguageShare, HitRailServiceSummary, HitReligionShare,
    HitRiverMeta, HitSubstrateCulture, HitTestResult, HitWardDetails,
};
use fmg_worldgen::summaries::city_a11y::{CityA11y, CityA11yLandmark, CityA11yWard};
use fmg_worldgen::summaries::polity_geo::PolityGeo;
use fmg_worldgen::summaries::territory::{BiomeShare, IdShare, TerritoryGeography};
use ts_rs::{Config, TS};

fn push<T: TS>(out: &mut String, cfg: &Config) {
    out.push_str(&export_decl::<T>(cfg));
    out.push_str("\n\n");
}

pub(crate) fn build_ontology_world(cfg: &Config) -> String {
    let mut out = String::from(HEADER);
    out.push_str(
        "import type {\n\
         \x20 ArchitecturalStyle, CultureStatus, CultureType, DeityRank, LanguageKind, LanguageStatus,\n\
         \x20 PolityRegime, PolitySovereignty, ReligionExclusivity, ReligionForm, ReligionOriginKind,\n\
         \x20 ReligionOutreach, SacredFigureKind,\n\
         } from './enums-ontology.js';\n\
         import type {\n\
         \x20 RiverChannelKind, RiverIslandKind, RiverMouthKind, TectonicBoundaryKind, TectonicCrustKind,\n\
         \x20 VolcanoActivity, VolcanoKind, VolcanoTectonicSetting, WaterfallKind,\n\
         } from './enums-world.js';\n\n",
    );
    push::<GeoBounds>(&mut out, cfg);
    push::<TectonicPlate>(&mut out, cfg);
    push::<TectonicBoundary>(&mut out, cfg);
    push::<Volcano>(&mut out, cfg);
    push::<RiverChannel>(&mut out, cfg);
    push::<RiverWaterPolygon>(&mut out, cfg);
    push::<River>(&mut out, cfg);
    push::<Waterfall>(&mut out, cfg);
    push::<Deity>(&mut out, cfg);
    push::<Religion>(&mut out, cfg);
    push::<Polity>(&mut out, cfg);
    push::<Province>(&mut out, cfg);
    push::<Municipality>(&mut out, cfg);
    push::<Language>(&mut out, cfg);
    push::<ArchitecturalSphere>(&mut out, cfg);
    push::<Culture>(&mut out, cfg);
    push::<StateSuffixRule>(&mut out, cfg);
    push::<Namebase>(&mut out, cfg);
    out
}

pub(crate) fn build_ontology_settlements(cfg: &Config) -> String {
    let mut out = String::from(HEADER);
    out.push_str(
        "import type {\n\
         \x20 CityBuildingFootprint, CityGroundArea, CityMicroLabel, CityStreetSegment, CityWallSegment,\n\
         \x20 CityWaterArea, CityWaterLine, RealizedSettlementGeometry,\n\
         } from './city-geometry.js';\n\
         import type {\n\
         \x20 AdministrativeTier, AgrarianRegime, ArchitecturalStyle, ArchitectureLayeringMode, EconomicSector,\n\
         \x20 InstitutionDistribution, InstitutionDomain, InstitutionKind, InstitutionScale, ManmadeWaterFeature,\n\
         \x20 RuralSiteCategory, RuralSiteKind, SettlementTerrainFeature, UrbanDensity, WallTopology,\n\
         \x20 WardCultureTag, WardLandUse, WealthStratum,\n\
         } from './enums-ontology.js';\n\
         import type { LandRouteSurface, RouteMedium } from './enums-world.js';\n\
         import type { TradeGood } from './trade-goods.js';\n\n",
    );
    push::<WealthShares>(&mut out, cfg);
    push::<SettlementEconomy>(&mut out, cfg);
    push::<SettlementPhysicalForm>(&mut out, cfg);
    push::<Institution>(&mut out, cfg);
    push::<SettlementArchitecture>(&mut out, cfg);
    push::<Ward>(&mut out, cfg);
    push::<Settlement>(&mut out, cfg);
    push::<RouteTraffic>(&mut out, cfg);
    push::<Route>(&mut out, cfg);
    push::<RuralSiteContext>(&mut out, cfg);
    push::<RuralSite>(&mut out, cfg);
    push::<RealizedRuralSiteGeometry>(&mut out, cfg);
    out
}

pub(crate) fn build_city_geometry(cfg: &Config) -> String {
    let mut out = String::from(HEADER);
    out.push_str(
        "import type {\n\
         \x20 AgrarianRegime, ArchitecturalStyle, CityBuildingKind, CityFortNodeKind, CityGroundKind,\n\
         \x20 CityLandmarkPartRole, CityMicroLabelKind, CityRailCrossing, CityStreetTier, CityWaterKind,\n\
         \x20 InstitutionKind, InstitutionScale, SettlementScaleBand, UrbanDensity, WallMaterial,\n\
         \x20 WardLandUse, WealthStratum,\n\
         } from './enums-ontology.js';\n\
         import type { RailThroatEnd } from './enums-world.js';\n\
         import type { TradeGood } from './trade-goods.js';\n\n",
    );
    push::<CityWardPolygon>(&mut out, cfg);
    push::<CityGroundArea>(&mut out, cfg);
    push::<CityWaterArea>(&mut out, cfg);
    push::<CityWaterLine>(&mut out, cfg);
    push::<CityStreetSegment>(&mut out, cfg);
    push::<CityWallSegment>(&mut out, cfg);
    push::<CityFortNode>(&mut out, cfg);
    push::<CityBuildingFootprint>(&mut out, cfg);
    push::<CityLandmarkPart>(&mut out, cfg);
    push::<CityLandmarkFeature>(&mut out, cfg);
    push::<CityMicroLabel>(&mut out, cfg);
    push::<CityPeriUrbanBelt>(&mut out, cfg);
    push::<CityRailServiceEndBands>(&mut out, cfg);
    push::<CityRailServicePath>(&mut out, cfg);
    push::<RailThroatEnds>(&mut out, cfg);
    push::<CityTransitRailServices>(&mut out, cfg);
    push::<CityRailApproach>(&mut out, cfg);
    push::<CityTransitRailApproaches>(&mut out, cfg);
    push::<CityTransitHubs>(&mut out, cfg);
    push::<RealizedSettlementGeometry>(&mut out, cfg);
    out
}

pub(crate) fn build_world_state(cfg: &Config) -> String {
    let mut out = String::from(HEADER);
    out.push_str(
        "import type { InstitutionKind, InstitutionScale, WardLandUse, WorldTone } from './enums-ontology.js';\n\
         import type {\n\
         \x20 Biome, ClimateBandId, LandmassTemplate, MapAspectId, MapFormatId, MapOrientation,\n\
         \x20 RailServiceKind, RailServicePattern, WaterbodyKind,\n\
         } from './enums-world.js';\n\
         import type { Route, RuralSite, Settlement } from './ontology-settlements.js';\n\
         import type {\n\
         \x20 ArchitecturalSphere, Culture, GeoBounds, Language, Municipality, Namebase, Polity, Province,\n\
         \x20 Religion, River, TectonicBoundary, TectonicPlate, Volcano, Waterfall,\n\
         } from './ontology-world.js';\n\n",
    );
    push::<SettlementCountParam>(&mut out, cfg);
    push::<TransportTechParams>(&mut out, cfg);
    push::<TransportTechOverrides>(&mut out, cfg);
    push::<WorldGenerationOverrides>(&mut out, cfg);
    push::<WorldGenerationParams>(&mut out, cfg);
    push::<WorldEdit>(&mut out, cfg);
    push::<WorldMeta>(&mut out, cfg);
    push::<MeshGraph>(&mut out, cfg);
    push::<WorldCells>(&mut out, cfg);
    push::<Waterbody>(&mut out, cfg);
    push::<RailShortWorking>(&mut out, cfg);
    push::<RailThroughPortion>(&mut out, cfg);
    push::<RailService>(&mut out, cfg);
    push::<WorldState>(&mut out, cfg);
    push::<CityA11yWard>(&mut out, cfg);
    push::<CityA11yLandmark>(&mut out, cfg);
    push::<CityA11y>(&mut out, cfg);
    push::<PolityGeo>(&mut out, cfg);
    push::<BiomeShare>(&mut out, cfg);
    push::<IdShare>(&mut out, cfg);
    push::<TerritoryGeography>(&mut out, cfg);
    out
}

pub(crate) fn build_hit_test(cfg: &Config) -> String {
    let mut out = String::from(HEADER);
    out.push_str(
        "import type {\n\
         \x20 CityBuildingKind, CityGroundKind, InstitutionKind, InstitutionScale, RuralLandUseKind,\n\
         \x20 UrbanDensity, WardCultureTag, WardLandUse, WealthStratum,\n\
         } from './enums-ontology.js';\n\
         import type {\n\
         \x20 Biome, HitRiverMouthKind, RailServiceKind, RailServicePattern, RiverMouthKind,\n\
         \x20 SeismicHazardLevel, WaterbodyKind,\n\
         } from './enums-world.js';\n\
         import type { Route, RuralSite, Settlement } from './ontology-settlements.js';\n\
         import type {\n\
         \x20 Culture, Language, Municipality, Polity, Province, Religion, River, Volcano, Waterfall,\n\
         } from './ontology-world.js';\n\
         import type { TradeGood } from './trade-goods.js';\n\n",
    );
    push::<HitWardDetails>(&mut out, cfg);
    push::<HitLandmarkDetails>(&mut out, cfg);
    push::<HitBuildingDetails>(&mut out, cfg);
    push::<HitRailServiceSummary>(&mut out, cfg);
    push::<HitRiverMeta>(&mut out, cfg);
    push::<HitCultureShare<'static>>(&mut out, cfg);
    push::<HitSubstrateCulture<'static>>(&mut out, cfg);
    push::<HitReligionShare<'static>>(&mut out, cfg);
    push::<HitLanguageShare<'static>>(&mut out, cfg);
    push::<HitTestResult<'static>>(&mut out, cfg);
    out
}

pub(crate) fn build_barrel() -> String {
    format!(
        "{HEADER}\
         export * from './enums-world.js';\n\
         export * from './enums-ontology.js';\n\
         export * from './trade-goods.js';\n\
         export * from './ontology-world.js';\n\
         export * from './ontology-settlements.js';\n\
         export * from './city-geometry.js';\n\
         export * from './world-state.js';\n\
         export * from './hit-test.js';\n"
    )
}
