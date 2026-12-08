//! Port of packages/core/src/rural-economy.ts.

use crate::core::city_geometry::{
    CityBuildingFootprint, CityGroundArea, CityMicroLabel, CityStreetSegment, CityWallSegment, CityWaterArea, CityWaterLine,
};
use crate::core::ontology::{ArchitecturalStyle, TradeGood};
use fmg_js::js_string_enum;
use serde::{Deserialize, Serialize};

js_string_enum! {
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
    /// `RURAL_LAND_USE_CODE[kind]`.
    pub fn code(self) -> u8 {
        self as u8
    }
}

js_string_enum! {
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

js_string_enum! {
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

js_string_enum! {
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

/// `ruralSiteTypeLabel(site)`: a single-purpose, human-readable site type label matching the
/// site's actual specialty.
pub fn rural_site_type_label(site: &RuralSite) -> &'static str {
    let sp = site.specialty.to_lowercase();
    let has = |s: &str| sp.contains(s);
    match site.kind {
        RuralSiteKind::Farmstead => "Farmstead",
        RuralSiteKind::OrchardEstate => {
            if has("wine") || has("grape") {
                return "Vineyard";
            }
            if has("olive") {
                return "Olive Grove";
            }
            if has("tea") {
                return "Tea Estate";
            }
            if has("silk") || has("mulberry") {
                return "Silk Grove";
            }
            if has("pepper") || has("cacao") {
                return "Spice Plantation";
            }
            if has("date") || has("pomegranate") {
                return "Oasis Grove";
            }
            "Orchard"
        }
        RuralSiteKind::PastoralRanch => {
            if has("horse") {
                return "Horse Ranch";
            }
            if has("alpaca") {
                return "Alpaca Ranch";
            }
            if has("sheep") || has("wool") || has("mutton") {
                return "Sheep Farm";
            }
            if has("dairy") || has("milk") || has("cheese") {
                return "Dairy Farm";
            }
            if has("reindeer") || has("venison") {
                return "Reindeer Camp";
            }
            "Cattle Ranch"
        }
        RuralSiteKind::Mine => {
            if site.goods.contains(&TradeGood::Gems) {
                return "Gem Mine";
            }
            if has("coal") {
                return "Coal Mine";
            }
            "Ore Mine"
        }
        RuralSiteKind::Quarry => "Stone Quarry",
        RuralSiteKind::Saltworks => "Saltworks",
        RuralSiteKind::LoggingCamp => {
            if has("charcoal") {
                "Charcoal Works"
            } else {
                "Logging Camp"
            }
        }
        RuralSiteKind::Watermill => {
            if has("wool") || has("cloth") {
                return "Cloth Mill";
            }
            if has("paper") {
                return "Paper Mill";
            }
            if has("lumber") || has("timber") {
                return "Sawmill";
            }
            "Watermill"
        }
        RuralSiteKind::Windmill => "Windmill",
        RuralSiteKind::Smelter => "Smelter",
        RuralSiteKind::KilnWorks => {
            if has("glass") {
                return "Glassworks";
            }
            if has("brick") {
                return "Brickworks";
            }
            "Pottery Kilns"
        }
        RuralSiteKind::BreweryWinery => {
            if has("wine") {
                return "Winery";
            }
            if has("cider") {
                return "Cider Mill";
            }
            if has("mead") {
                return "Meadery";
            }
            if has("sake") {
                return "Sake Brewery";
            }
            "Brewery"
        }
        RuralSiteKind::TanneryDyeworks => {
            if has("dye") || has("cloth") {
                "Dyeworks"
            } else {
                "Tannery"
            }
        }
    }
}
