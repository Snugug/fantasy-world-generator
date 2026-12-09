//! Port of packages/core/src/ontology/historical-architectural-styles.ts.

use fmg_js::js_string_enum;
use fmg_js::JsObject;
use serde::{Deserialize, Serialize};

js_string_enum! {
    /// `ARCHITECTURAL_STYLES`: the historical styles, then the fantasy ones.
    pub enum ArchitecturalStyle {
        GrecoRoman = "greco-roman",
        MedievalEuropean = "medieval-european",
        NorseScandinavian = "norse-scandinavian",
        EasternSlavic = "eastern-slavic",
        IslamicPersianate = "islamic-persianate",
        EgyptianMesopotamian = "egyptian-mesopotamian",
        SouthAsian = "south-asian",
        SoutheastAsian = "southeast-asian",
        EastAsian = "east-asian",
        Nomadic = "nomadic",
        WestAfrican = "west-african",
        EastSouthernAfrican = "east-southern-african",
        Mississippian = "mississippian",
        Puebloan = "puebloan",
        CentralMexican = "central-mexican",
        Maya = "maya",
        Andean = "andean",
        Polynesian = "polynesian",
        SubterraneanHold = "subterranean-hold",
        HillsideBurrow = "hillside-burrow",
        SylvanCanopy = "sylvan-canopy",
        XianxiaCelestial = "xianxia-celestial",
        NagaAmphibious = "naga-amphibious",
        CyclopeanPrimordial = "cyclopean-primordial",
        InsectoidHive = "insectoid-hive",
        LivingFlora = "living-flora",
        ClockworkAutomaton = "clockwork-automaton",
    }
}

/// `HISTORICAL_ARCHITECTURAL_STYLES`.
pub const HISTORICAL_ARCHITECTURAL_STYLES: &[ArchitecturalStyle] = &ArchitecturalStyle::ALL_HISTORICAL;
/// `FANTASY_ARCHITECTURAL_STYLES`.
pub const FANTASY_ARCHITECTURAL_STYLES: &[ArchitecturalStyle] = &ArchitecturalStyle::ALL_FANTASY;
/// `ARCHITECTURAL_STYLES`.
pub const ARCHITECTURAL_STYLES: &[ArchitecturalStyle] = ArchitecturalStyle::ALL;

impl ArchitecturalStyle {
    const ALL_HISTORICAL: [ArchitecturalStyle; 18] = {
        let mut out = [ArchitecturalStyle::GrecoRoman; 18];
        let mut i = 0;
        while i < 18 {
            out[i] = ArchitecturalStyle::ALL[i];
            i += 1;
        }
        out
    };
    const ALL_FANTASY: [ArchitecturalStyle; 9] = {
        let mut out = [ArchitecturalStyle::GrecoRoman; 9];
        let mut i = 0;
        while i < 9 {
            out[i] = ArchitecturalStyle::ALL[18 + i];
            i += 1;
        }
        out
    };
}

js_string_enum! {
    pub enum WorldTone {
        Historical = "historical",
        LowFantasy = "low-fantasy",
        HighFantasy = "high-fantasy",
    }
}

pub const DEFAULT_WORLD_TONE: WorldTone = WorldTone::HighFantasy;

pub const LOW_FANTASY_EXTRA_STYLES: &[ArchitecturalStyle] = &[
    ArchitecturalStyle::SubterraneanHold,
    ArchitecturalStyle::HillsideBurrow,
    ArchitecturalStyle::SylvanCanopy,
    ArchitecturalStyle::XianxiaCelestial,
    ArchitecturalStyle::CyclopeanPrimordial,
];

/// `LOW_FANTASY_ARCHITECTURAL_STYLES` = `[...HISTORICAL_ARCHITECTURAL_STYLES, ...LOW_FANTASY_EXTRA_STYLES]`.
const LOW_FANTASY_ARCHITECTURAL_STYLES: [ArchitecturalStyle; 23] = {
    let mut out = [ArchitecturalStyle::GrecoRoman; 23];
    let mut i = 0;
    while i < 18 {
        out[i] = HISTORICAL_ARCHITECTURAL_STYLES[i];
        i += 1;
    }
    let mut j = 0;
    while j < 5 {
        out[18 + j] = LOW_FANTASY_EXTRA_STYLES[j];
        j += 1;
    }
    out
};

/// `getStylesForTone`.
pub fn get_styles_for_tone(tone: WorldTone) -> &'static [ArchitecturalStyle] {
    match tone {
        WorldTone::Historical => HISTORICAL_ARCHITECTURAL_STYLES,
        WorldTone::LowFantasy => &LOW_FANTASY_ARCHITECTURAL_STYLES,
        _ => ARCHITECTURAL_STYLES,
    }
}

/// `CULTURE_TYPES`.
pub const CULTURE_TYPES: &[CultureType] = CultureType::ALL;

/// `LANGUAGE_PALETTE`.
pub const LANGUAGE_PALETTE: [&str; 16] = [
    "#3b7ea1", "#c96846", "#4e9368", "#b98b2f", "#7b5db8", "#2d9699", "#b8557f", "#6e8f3d", "#9e6b43", "#4f62b5",
    "#c25656", "#3d8572", "#c49a45", "#8c5a9c", "#557d9e", "#7d7a47",
];

/// `CULTURE_PALETTE`.
pub const CULTURE_PALETTE: [&str; 16] = [
    "#c95b4e", "#3f82a8", "#4e9b68", "#cf8d34", "#805ec4", "#be6091", "#2ea198", "#8f6f5e", "#5d6ec2", "#88b04b",
    "#d46a84", "#4a8c7b", "#b5923e", "#6a7fb8", "#a65e46", "#3e9cb5",
];

/// `isLivingCulture`: `(c.status ?? 'living') === 'living'`.
#[inline]
pub fn is_living_culture(c: &Culture) -> bool {
    c.status.unwrap_or(CultureStatus::Living) == CultureStatus::Living
}

js_string_enum! {
    /// `CULTURE_TYPES`.
    pub enum CultureType {
        Naval = "naval",
        Highland = "highland",
        River = "river",
        Lake = "lake",
        Nomadic = "nomadic",
        Hunting = "hunting",
        Generic = "generic",
    }
}

js_string_enum! {
    /// `LANGUAGE_KINDS`.
    pub enum LanguageKind {
        Language = "language",
        Dialect = "dialect",
    }
}

js_string_enum! {
    /// `LANGUAGE_STATUSES`.
    pub enum LanguageStatus {
        Living = "living",
        Liturgical = "liturgical",
        Extinct = "extinct",
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Language {
    pub id: u32,
    pub name: String,
    pub kind: LanguageKind,
    pub status: LanguageStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_language_id: Option<u32>,
    pub namebase_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin_culture_id: Option<u32>,
    pub color_hex: String,
    pub pinned: bool,
}

js_string_enum! {
    /// `CULTURE_STATUSES`.
    pub enum CultureStatus {
        Living = "living",
        Subsumed = "subsumed",
        Extinct = "extinct",
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ArchitecturalSphere {
    pub id: u32,
    pub architectural_style: ArchitecturalStyle,
    pub origin_cell_id: u32,
}

/// Field order is the creation order; `subsumedByCultureId` (cultures stage) and
/// `secondaryLanguageIds` (languages stage) are added later, so they come last.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Culture {
    pub id: u32,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<CultureStatus>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sphere_id: Option<u32>,
    pub primary_language_id: u32,
    pub namebase_id: String,
    pub architectural_style: ArchitecturalStyle,
    pub culture_type: CultureType,
    pub expansionism: f64,
    pub color_hex: String,
    pub origin_cell_id: u32,
    pub pinned: bool,
    /// Never set by the generator.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_culture_id: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subsumed_by_culture_id: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secondary_language_ids: Option<Vec<u32>>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StateSuffixRule {
    pub suffix: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weight: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub regimes: Option<Vec<PolityRegime>>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Namebase {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub architectural_style_hint: Option<ArchitecturalStyle>,
    pub words: Vec<String>,
    pub min_length: u32,
    pub max_length: u32,
    pub repeatable_letters: String,
    pub state_suffix_rules: Vec<StateSuffixRule>,
    /// `Partial<Record<PolityRegime, string[]>>`, keyed by `PolityRegime::as_str()`.
    pub regime_titles: JsObject<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pinned: Option<bool>,
}

js_string_enum! {
    /// `RELIGION_FORMS`.
    pub enum ReligionForm {
        Pantheon = "pantheon",
        Sovereign = "sovereign",
        Animism = "animism",
        Veneration = "veneration",
        Patron = "patron",
        Discipline = "discipline",
        Communion = "communion",
        Mystery = "mystery",
    }
}

js_string_enum! {
    /// `RELIGION_EXCLUSIVITIES`.
    pub enum ReligionExclusivity {
        Exclusive = "exclusive",
        Pluralist = "pluralist",
        Syncretic = "syncretic",
    }
}

js_string_enum! {
    /// `RELIGION_OUTREACHES`.
    pub enum ReligionOutreach {
        Missionary = "missionary",
        Communal = "communal",
        Insular = "insular",
    }
}

js_string_enum! {
    /// `RELIGION_ORIGIN_KINDS`.
    pub enum ReligionOriginKind {
        Original = "original",
        Schism = "schism",
        Syncretic = "syncretic",
    }
}

js_string_enum! {
    /// `SACRED_FIGURE_KINDS`.
    pub enum SacredFigureKind {
        Deity = "deity",
        Patron = "patron",
        Spirit = "spirit",
        Ancestor = "ancestor",
        Master = "master",
        Chorus = "chorus",
        Covenant = "covenant",
    }
}

/// `RELIGION_PALETTE`: 16 perceptually distinct cartographic faith colors.
pub const RELIGION_PALETTE: &[&str] = &[
    "#c85a4a", "#3e7db0", "#4e9a62", "#d29433", "#815cc2", "#2c9f94", "#c4598d", "#7d9c44", "#b86d3b", "#4e67b8",
    "#a5485b", "#4a8c7a", "#c2a43a", "#6a55a8", "#5d87a8", "#8f6b54",
];

js_string_enum! {
    /// `Deity.rank`.
    pub enum DeityRank {
        Supreme = "supreme",
        Lesser = "lesser",
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Deity {
    pub id: String,
    pub name: String,
    pub kind: SacredFigureKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub epithet: Option<String>,
    pub sphere: String,
    pub rank: DeityRank,
}

/// `liturgicalLanguageId` is added by the languages stage, so it comes last.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Religion {
    pub id: u32,
    pub name: String,
    pub form: ReligionForm,
    pub exclusivity: ReligionExclusivity,
    pub outreach: ReligionOutreach,
    pub origin_kind: ReligionOriginKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_religion_id: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secondary_parent_religion_id: Option<u32>,
    pub deities: Vec<Deity>,
    pub tenets: Vec<String>,
    pub center_settlement_id: u32,
    pub holy_site_settlement_ids: Vec<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin_culture_id: Option<u32>,
    pub expansionism: f64,
    pub color_hex: String,
    pub is_cult: bool,
    pub pinned: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub liturgical_language_id: Option<u32>,
}

js_string_enum! {
    pub enum PolitySovereignty {
        Sovereign = "sovereign",
        Vassal = "vassal",
    }
}

js_string_enum! {
    pub enum PolityRegime {
        Monarchy = "monarchy",
        Republic = "republic",
        Oligarchy = "oligarchy",
        Theocracy = "theocracy",
        Magocracy = "magocracy",
        Stratocracy = "stratocracy",
        Confederation = "confederation",
    }
}
