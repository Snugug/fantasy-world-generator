//! Faith and polity records: the faith colour palette, deities, religions, and polity sovereignty
//! and regime kinds.

use super::*;
use crate::string_enum;
use serde::{Deserialize, Serialize};

/// `RELIGION_PALETTE`: 16 perceptually distinct cartographic faith colors.
pub const RELIGION_PALETTE: &[&str] = &[
    "#c85a4a", "#3e7db0", "#4e9a62", "#d29433", "#815cc2", "#2c9f94", "#c4598d", "#7d9c44", "#b86d3b", "#4e67b8",
    "#a5485b", "#4a8c7a", "#c2a43a", "#6a55a8", "#5d87a8", "#8f6b54",
];

string_enum! {
    /// `Deity.rank`.
    pub enum DeityRank {
        Supreme = "supreme",
        Lesser = "lesser",
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct Deity {
    pub id: String,
    pub name: String,
    pub kind: SacredFigureKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub epithet: Option<String>,
    pub sphere: String,
    pub rank: DeityRank,
}

/// `liturgicalLanguageId` is added by the languages stage, so it comes last.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct Religion {
    pub id: u32,
    pub name: String,
    pub form: ReligionForm,
    pub exclusivity: ReligionExclusivity,
    pub outreach: ReligionOutreach,
    pub origin_kind: ReligionOriginKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub parent_religion_id: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub secondary_parent_religion_id: Option<u32>,
    pub deities: Vec<Deity>,
    pub tenets: Vec<String>,
    pub center_settlement_id: u32,
    pub holy_site_settlement_ids: Vec<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub origin_culture_id: Option<u32>,
    pub expansionism: f64,
    pub color_hex: String,
    pub is_cult: bool,
    pub pinned: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub liturgical_language_id: Option<u32>,
}

string_enum! {
    pub enum PolitySovereignty {
        Sovereign = "sovereign",
        Vassal = "vassal",
    }
}

string_enum! {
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
