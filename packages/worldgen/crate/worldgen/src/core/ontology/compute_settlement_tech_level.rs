//! The `tier` argument of `deriveSubdivisionColorHex`.

use super::religion::{PolityRegime, PolitySovereignty};
use crate::string_enum;
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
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

/// `POLITY_FILL_PALETTE_RGB`.
pub const POLITY_FILL_PALETTE_RGB: [[f64; 3]; 12] = [
    [0.895, 0.620, 0.595],
    [0.585, 0.710, 0.875],
    [0.640, 0.795, 0.605],
    [0.905, 0.805, 0.565],
    [0.745, 0.655, 0.845],
    [0.565, 0.800, 0.765],
    [0.920, 0.705, 0.540],
    [0.625, 0.665, 0.875],
    [0.765, 0.835, 0.565],
    [0.885, 0.630, 0.720],
    [0.575, 0.775, 0.875],
    [0.865, 0.810, 0.615],
];

pub const SUBDIVISION_TINT_COUNT: u32 = 6;

/// `SUBDIVISION_TINT_SHIFTS_RGB`.
pub const SUBDIVISION_TINT_SHIFTS_RGB: [[f64; 3]; 6] = [
    [0.0, 0.0, 0.0],
    [0.14, 0.11, 0.04],
    [-0.15, -0.12, -0.05],
    [0.04, 0.11, 0.15],
    [-0.08, -0.13, -0.15],
    [0.16, 0.16, 0.12],
];

/// The `tier` argument of `deriveSubdivisionColorHex`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SubdivisionTier {
    Province,
    Municipality,
}

/// `deriveSubdivisionColorHex`.
pub fn derive_subdivision_color_hex(polity_id: f64, tint_index: f64, tier: SubdivisionTier) -> String {
    let n = POLITY_FILL_PALETTE_RGB.len() as f64;
    let base_idx = ((polity_id.floor() % n) + n) % n;
    let base = POLITY_FILL_PALETTE_RGB[base_idx as usize];
    let tc = SUBDIVISION_TINT_COUNT as f64;
    let slot = ((tint_index.floor() % tc) + tc) % tc;
    let shift = SUBDIVISION_TINT_SHIFTS_RGB[slot as usize];
    let amp = if tier == SubdivisionTier::Municipality { 0.75 } else { 1.0 };
    let to_byte = |v: f64| -> String {
        let s = format!("{:x}", (crate::math::clamp_nan_hi(v, 0.04, 0.98) * 255.0).round() as u32);
        if s.len() < 2 {
            format!("0{s}")
        } else {
            s
        }
    };
    format!(
        "#{}{}{}",
        to_byte(base[0] + shift[0] * amp),
        to_byte(base[1] + shift[1] * amp),
        to_byte(base[2] + shift[2] * amp)
    )
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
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
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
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

string_enum! {
    pub enum AdministrativeTier {
        None = "none",
        Municipal = "municipal",
        Provincial = "provincial",
        Capital = "capital",
    }
}

string_enum! {
    pub enum InstitutionDomain {
        Civic = "civic",
        Military = "military",
        Religious = "religious",
        Education = "education",
        Commercial = "commercial",
    }
}

string_enum! {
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

string_enum! {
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

string_enum! {
    pub enum InstitutionScale {
        Minor = "minor",
        Standard = "standard",
        Major = "major",
        Monumental = "monumental",
    }
}

string_enum! {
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
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct Institution {
    pub id: String,
    pub domain: InstitutionDomain,
    pub kind: InstitutionKind,
    pub scale: InstitutionScale,
    pub distribution: InstitutionDistribution,
    pub fortified: bool,
    /// Absent (`None`), present but `undefined` (`Some(None)`), or a tag.
    #[serde(default, skip_serializing_if = "Option::is_none", with = "crate::jsb::field::absent_or_undef")]
    #[cfg_attr(feature = "ts-export", ts(optional, type = "string"))]
    pub tag: Option<Option<String>>,
    pub pinned: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub anchored_ward_id: Option<String>,
}

string_enum! {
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

string_enum! {
    pub enum WealthStratum {
        Destitute = "destitute",
        Poor = "poor",
        Modest = "modest",
        Affluent = "affluent",
        Elite = "elite",
    }
}

string_enum! {
    pub enum UrbanDensity {
        Sparse = "sparse",
        Moderate = "moderate",
        Dense = "dense",
    }
}

string_enum! {
    /// `ARCHITECTURE_LAYERING_MODES`.
    pub enum ArchitectureLayeringMode {
        Native = "native",
        ConquestOverlay = "conquest-overlay",
        DualCity = "dual-city",
        ReoccupiedRuin = "reoccupied-ruin",
        Syncretic = "syncretic",
    }
}
