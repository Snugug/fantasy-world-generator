//! A deterministic countryside agricultural, extractive, or rural craft/processing complex.

use crate::core::city_geometry::{
    CityBuildingFootprint, CityGroundArea, CityMicroLabel, CityStreetSegment, CityWallSegment, CityWaterArea, CityWaterLine,
};
use crate::core::ontology::{ArchitecturalStyle, TradeGood};
use crate::string_enum;
use serde::{Deserialize, Serialize};

string_enum! {
    /// `RURAL_LAND_USE_KINDS`: macro countryside land-use categories stored per cell in
    /// `WorldCells.ruralLandUse` (the index is `RURAL_LAND_USE_CODE`).
    pub enum RuralLandUseKind {
        None = "none",
        ArableStrips = "arable-strips",
        ArablePaddy = "arable-paddy",
        ArableTerrace = "arable-terrace",
        ArableIrrigated = "arable-irrigated",
        Orchard = "orchard",
        Pasture = "pasture",
        Forestry = "forestry",
        MiningQuarry = "mining-quarry",
    }
}

impl RuralLandUseKind {
}

string_enum! {
    /// `AGRARIAN_REGIMES`.
    pub enum AgrarianRegime {
        OpenFieldStrips = "open-field-strips",
        CenturiatedGrid = "centuriated-grid",
        BocagePaddocks = "bocage-paddocks",
        RicePaddy = "rice-paddy",
        HillsideTerrace = "hillside-terrace",
        ChinampaBeds = "chinampa-beds",
        IrrigatedBasin = "irrigated-basin",
        AgroforestryMilpa = "agroforestry-milpa",
        PastoralSteppe = "pastoral-steppe",
    }
}

string_enum! {
    /// `RURAL_SITE_KINDS`.
    pub enum RuralSiteKind {
        Farmstead = "farmstead",
        OrchardEstate = "orchard-estate",
        PastoralRanch = "pastoral-ranch",
        Mine = "mine",
        Quarry = "quarry",
        Saltworks = "saltworks",
        LoggingCamp = "logging-camp",
        Watermill = "watermill",
        Windmill = "windmill",
        Smelter = "smelter",
        KilnWorks = "kiln-works",
        BreweryWinery = "brewery-winery",
        TanneryDyeworks = "tannery-dyeworks",
    }
}

string_enum! {
    /// `RURAL_SITE_CATEGORIES`.
    pub enum RuralSiteCategory {
        Agriculture = "agriculture",
        Orchard = "orchard",
        Livestock = "livestock",
        Mining = "mining",
        Industry = "industry",
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct RuralSiteContext {
    pub on_river: bool,
    pub on_coast: bool,
    pub near_road: bool,
    pub slope_grade: f64,
    pub elevation_meters: f64,
}

/// A deterministic countryside agricultural, extractive, or rural craft/processing complex.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct RuralSite {
    pub id: u32,
    pub name: String,
    pub kind: RuralSiteKind,
    pub category: RuralSiteCategory,
    /// Primary regional crop, animal, mineral, or craft output (e.g. 'Wheat', 'Olive Oil', 'Iron Ore').
    pub specialty: String,
    /// Historically grounded regional technique (e.g. 'Open-field ox-plough strips', 'Overshot watermill').
    pub technique: String,
    pub regime: AgrarianRegime,
    pub cell_id: u32,
    pub lon: f64,
    pub lat: f64,
    pub polity_id: u32,
    pub culture_id: u32,
    pub style: ArchitecturalStyle,
    pub nearest_settlement_id: u32,
    /// Local primary axis in radians (aligned to river flow, contour, or road).
    pub orientation_rad: f64,
    /// Realized complex footprint radius in meters (typically 120..520 m).
    pub radius_meters: f64,
    /// Deterministic sub-seed for lazy high-zoom geometry synthesis.
    pub site_seed: u32,
    pub goods: Vec<TradeGood>,
    pub site_context: RuralSiteContext,
    pub pinned: bool,
}

/// Lazily synthesized street/parcel-level vector geometry for a countryside `RuralSite`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct RealizedRuralSiteGeometry {
    /// Always `1`.
    pub version: u32,
    pub site_id: u32,
    pub style: ArchitecturalStyle,
    pub style_index: u32,
    /// Tight local-meter bounding box `[minX, minY, maxX, maxY]`.
    pub bounds_meters: [f64; 4],
    pub ground_areas: Vec<CityGroundArea>,
    pub water_areas: Vec<CityWaterArea>,
    pub water_lines: Vec<CityWaterLine>,
    pub streets: Vec<CityStreetSegment>,
    pub walls: Vec<CityWallSegment>,
    pub buildings: Vec<CityBuildingFootprint>,
    pub labels: Vec<CityMicroLabel>,
}

/// `ruralSiteCategoryOf(kind)`.
pub fn rural_site_category_of(kind: RuralSiteKind) -> RuralSiteCategory {
    match kind {
        RuralSiteKind::Farmstead => RuralSiteCategory::Agriculture,
        RuralSiteKind::OrchardEstate => RuralSiteCategory::Orchard,
        RuralSiteKind::PastoralRanch => RuralSiteCategory::Livestock,
        RuralSiteKind::Mine | RuralSiteKind::Quarry | RuralSiteKind::Saltworks => RuralSiteCategory::Mining,
        RuralSiteKind::LoggingCamp
        | RuralSiteKind::Watermill
        | RuralSiteKind::Windmill
        | RuralSiteKind::Smelter
        | RuralSiteKind::KilnWorks
        | RuralSiteKind::BreweryWinery
        | RuralSiteKind::TanneryDyeworks => RuralSiteCategory::Industry,
    }
}

fn orchard_type_label(sp: &str) -> &'static str {
    if sp.contains("wine") || sp.contains("grape") {
        "Vineyard"
    } else if sp.contains("olive") {
        "Olive Grove"
    } else if sp.contains("tea") {
        "Tea Estate"
    } else if sp.contains("silk") || sp.contains("mulberry") {
        "Silk Grove"
    } else if sp.contains("pepper") || sp.contains("cacao") {
        "Spice Plantation"
    } else if sp.contains("date") || sp.contains("pomegranate") {
        "Oasis Grove"
    } else {
        "Orchard"
    }
}

fn pastoral_type_label(sp: &str) -> &'static str {
    if sp.contains("horse") {
        "Horse Ranch"
    } else if sp.contains("alpaca") {
        "Alpaca Ranch"
    } else if sp.contains("sheep") || sp.contains("wool") || sp.contains("mutton") {
        "Sheep Farm"
    } else if sp.contains("dairy") || sp.contains("milk") || sp.contains("cheese") {
        "Dairy Farm"
    } else if sp.contains("reindeer") || sp.contains("venison") {
        "Reindeer Camp"
    } else {
        "Cattle Ranch"
    }
}

fn watermill_type_label(sp: &str) -> &'static str {
    if sp.contains("silk") {
        "Silk Mill"
    } else if sp.contains("wool") || sp.contains("cloth") {
        "Cloth Mill"
    } else if sp.contains("paper") {
        "Paper Mill"
    } else if sp.contains("lumber") || sp.contains("timber") {
        "Sawmill"
    } else {
        "Watermill"
    }
}

fn brewery_type_label(sp: &str) -> &'static str {
    if sp.contains("wine") {
        "Winery"
    } else if sp.contains("cider") {
        "Cider Mill"
    } else if sp.contains("mead") {
        "Meadery"
    } else if sp.contains("sake") {
        "Sake Brewery"
    } else {
        "Brewery"
    }
}

/// `ruralSiteTypeLabel(site)`: a single-purpose, human-readable site type label matching the
/// site's actual specialty.
pub fn rural_site_type_label(site: &RuralSite) -> &'static str {
    let sp = site.specialty.to_lowercase();
    match site.kind {
        RuralSiteKind::Farmstead => "Farmstead",
        RuralSiteKind::OrchardEstate => orchard_type_label(&sp),
        RuralSiteKind::PastoralRanch => pastoral_type_label(&sp),
        RuralSiteKind::Mine if site.goods.contains(&TradeGood::Gems) => "Gem Mine",
        RuralSiteKind::Mine if sp.contains("coal") => "Coal Mine",
        RuralSiteKind::Mine => "Ore Mine",
        RuralSiteKind::Quarry => "Stone Quarry",
        RuralSiteKind::Saltworks => "Saltworks",
        RuralSiteKind::LoggingCamp if sp.contains("charcoal") => "Charcoal Works",
        RuralSiteKind::LoggingCamp => "Logging Camp",
        RuralSiteKind::Watermill => watermill_type_label(&sp),
        RuralSiteKind::Windmill => "Windmill",
        RuralSiteKind::Smelter => "Smelter",
        RuralSiteKind::KilnWorks if sp.contains("glass") => "Glassworks",
        RuralSiteKind::KilnWorks if sp.contains("brick") => "Brickworks",
        RuralSiteKind::KilnWorks => "Pottery Kilns",
        RuralSiteKind::BreweryWinery => brewery_type_label(&sp),
        RuralSiteKind::TanneryDyeworks if sp.contains("dye") || sp.contains("cloth") => "Dyeworks",
        RuralSiteKind::TanneryDyeworks => "Tannery",
    }
}
