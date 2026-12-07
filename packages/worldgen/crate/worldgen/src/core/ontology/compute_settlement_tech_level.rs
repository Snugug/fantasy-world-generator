//! Port of packages/core/src/ontology/compute-settlement-tech-level.ts.

use super::historical_architectural_styles::{PolityRegime, PolitySovereignty};
use fmg_js::js_string_enum;
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Polity {
    pub id: u32,
    pub name: String,
    pub color_hex: String,
    pub sovereignty: PolitySovereignty,
    pub suzerain_polity_id: Option<u32>,
    pub regime: PolityRegime,
    pub capital_settlement_id: u32,
    pub dominant_culture_id: u32,
    pub official_language_ids: Vec<u32>,
    pub official_religion_ids: Vec<u32>,
    pub state_religion_id: Option<u32>,
    pub pinned: bool,
}

pub const SUBDIVISION_TINT_COUNT: u32 = 6;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Province {
    /// 1-indexed unique province ID (0 = unclaimed / no province).
    pub id: u32,
    /// Parent Polity.id.
    pub polity_id: u32,
    /// Anchor settlement ID (the polity's capital or a provincial seat).
    pub seat_settlement_id: u32,
    /// Short regional name (e.g. "Valenmark").
    pub name: String,
    /// Regime- and context-matched administrative form (e.g. "Duchy", "March", "Diocese", "Crownland").
    pub form: String,
    /// Formal full title (e.g. "Duchy of Valenmark").
    pub full_name: String,
    /// Tonal hex variant matching the exact WebGL subdivision fill color.
    pub color_hex: String,
    /// 0..5 graph-colored tonal variation slot within the parent polity.
    pub tint_index: u32,
    /// True for the province anchored on the polity's national capital.
    pub is_capital_province: bool,
    /// Protects name, form, seat, tintIndex, and colorHex across selective recompute.
    pub pinned: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Municipality {
    /// 1-indexed unique municipality ID (0 = unclaimed / no municipality).
    pub id: u32,
    /// Parent Polity.id.
    pub polity_id: u32,
    /// Parent Province.id (strictly nested).
    pub province_id: u32,
    /// Anchor settlement ID (capital, provincial seat, or municipal seat).
    pub seat_settlement_id: u32,
    /// Local seat-derived name (e.g. "Oakhaven").
    pub name: String,
    /// Regime-matched local administrative form (e.g. "Shire", "Commune", "Parish", "Borough").
    pub form: String,
    /// Formal full title (e.g. "Shire of Oakhaven").
    pub full_name: String,
    /// Tonal hex variant matching the exact WebGL subdivision fill color.
    pub color_hex: String,
    /// 0..5 graph-colored tonal variation slot within the parent province.
    pub tint_index: u32,
    /// Protects name, form, seat, tintIndex, and colorHex across selective recompute.
    pub pinned: bool,
}

js_string_enum! {
    pub enum AdministrativeTier {
        None = "none",
        Municipal = "municipal",
        Provincial = "provincial",
        Capital = "capital",
    }
}

js_string_enum! {
    pub enum InstitutionDomain {
        Civic = "civic",
        Military = "military",
        Religious = "religious",
        Education = "education",
        Commercial = "commercial",
    }
}

js_string_enum! {
    /// `InstitutionKind` = `CivicInstitutionKind | MilitaryInstitutionKind | ReligiousInstitutionKind
    /// | EducationInstitutionKind | CommercialInstitutionKind`, in that order.
    pub enum InstitutionKind {
        // Civic
        Palace = "palace",
        Parliament = "parliament",
        TownHall = "town-hall",
        Chancellery = "chancellery",
        Courthouse = "courthouse",
        Treasury = "treasury",
        Mint = "mint",
        Embassy = "embassy",
        Prison = "prison",
        Granary = "granary",
        Park = "park",
        Garden = "garden",
        Plaza = "plaza",
        Racecourse = "racecourse",
        Arena = "arena",
        Theater = "theater",
        Bathhouse = "bathhouse",
        Waterworks = "waterworks",
        // Military
        Guardhouse = "guardhouse",
        Barracks = "barracks",
        Armory = "armory",
        NavalYard = "naval-yard",
        Citadel = "citadel",
        // Religious
        Shrine = "shrine",
        Temple = "temple",
        Monastery = "monastery",
        Necropolis = "necropolis",
        // Education
        School = "school",
        Scriptorium = "scriptorium",
        Library = "library",
        Archive = "archive",
        Academy = "academy",
        University = "university",
        Observatory = "observatory",
        ArcaneSpire = "arcane-spire",
        // Commercial
        Market = "market",
        Guildhall = "guildhall",
        Bank = "bank",
        CustomsHouse = "customs-house",
        Warehouse = "warehouse",
        Caravanserai = "caravanserai",
        Harbor = "harbor",
        Tavern = "tavern",
        Inn = "inn",
        Manufactory = "manufactory",
        Mill = "mill",
        Bakery = "bakery",
        Brewery = "brewery",
        Distillery = "distillery",
        Smithy = "smithy",
        Tannery = "tannery",
        Kiln = "kiln",
        Carpenter = "carpenter",
        Tailor = "tailor",
        Jeweler = "jeweler",
        GeneralStore = "general-store",
        Glassworks = "glassworks",
        Stonemason = "stonemason",
        PaperMill = "paper-mill",
        RailStation = "rail-station",
        Skyport = "skyport",
        TeleportationCircle = "teleportation-circle",
    }
}

js_string_enum! {
    /// `SETTLEMENT_TECH_LEVELS`.
    pub enum SettlementTechLevel {
        Agrarian = "agrarian",
        CraftGuild = "craft-guild",
        Scholarly = "scholarly",
        Arcane = "arcane",
        Industrial = "industrial",
        Aeronautical = "aeronautical",
        ArcaneNexus = "arcane-nexus",
    }
}

js_string_enum! {
    pub enum InstitutionScale {
        Minor = "minor",
        Standard = "standard",
        Major = "major",
        Monumental = "monumental",
    }
}

js_string_enum! {
    pub enum InstitutionDistribution {
        Landmark = "landmark",
        Compound = "compound",
        Clustered = "clustered",
        Dispersed = "dispersed",
        Portal = "portal",
        Hierarchical = "hierarchical",
    }
}

/// Field order is the generator's: `tag` comes before `pinned`, and `anchoredWardId` is added last.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Institution {
    pub id: String,
    pub domain: InstitutionDomain,
    pub kind: InstitutionKind,
    pub scale: InstitutionScale,
    pub distribution: InstitutionDistribution,
    pub fortified: bool,
    /// Absent (`None`), present but `undefined` (`Some(None)`), or a tag.
    #[serde(default, skip_serializing_if = "Option::is_none", with = "fmg_js::jsb::field::absent_or_undef")]
    pub tag: Option<Option<String>>,
    pub pinned: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anchored_ward_id: Option<String>,
}

js_string_enum! {
    pub enum WardLandUse {
        Residential = "residential",
        Commercial = "commercial",
        Artisanal = "artisanal",
        Industrial = "industrial",
        Maritime = "maritime",
        Civic = "civic",
        Sacred = "sacred",
        Academic = "academic",
        Military = "military",
        Parkland = "parkland",
        Agrarian = "agrarian",
    }
}

js_string_enum! {
    pub enum WealthStratum {
        Destitute = "destitute",
        Poor = "poor",
        Modest = "modest",
        Affluent = "affluent",
        Elite = "elite",
    }
}

js_string_enum! {
    pub enum UrbanDensity {
        Sparse = "sparse",
        Moderate = "moderate",
        Dense = "dense",
    }
}

js_string_enum! {
    /// `ARCHITECTURE_LAYERING_MODES`.
    pub enum ArchitectureLayeringMode {
        Native = "native",
        ConquestOverlay = "conquest-overlay",
        DualCity = "dual-city",
        ReoccupiedRuin = "reoccupied-ruin",
        Syncretic = "syncretic",
    }
}
