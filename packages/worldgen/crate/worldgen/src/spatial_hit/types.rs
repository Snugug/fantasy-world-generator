//! Hit-test result types matching `packages/tiles/src/spatial-index/get-building-bboxes.ts`
//! for lossless JSB encoding across the WASM boundary.

use crate::core::{
    compute_river_width_meters, Biome, CityBuildingKind, CityGroundKind, Culture, InstitutionKind, InstitutionScale,
    Language, Municipality, Polity, Province, RailServiceKind, RailServicePattern, Religion, River, RiverMouthKind,
    Route, RuralLandUseKind, RuralSite, SeismicHazardLevel, Settlement, TradeGood, UrbanDensity, Volcano,
    WardCultureTag, WardLandUse, WaterbodyKind, Waterfall, WealthStratum,
};
use crate::string_enum;
use serde::Serialize;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct HitWardDetails {
    pub id: String,
    pub name: String,
    pub land_use: WardLandUse,
    pub wealth: WealthStratum,
    pub density: UrbanDensity,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub culture_tag: Option<WardCultureTag>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub culture_id: Option<u32>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct HitLandmarkDetails {
    pub institution_id: String,
    pub kind: InstitutionKind,
    pub localized_label: String,
    pub scale: InstitutionScale,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub ruined: Option<bool>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct HitBuildingDetails {
    pub id: u32,
    pub kind: CityBuildingKind,
    pub ward_id: String,
    #[cfg_attr(feature = "ts-export", ts(type = "1 | 2 | 3"))]
    pub height_class: u8,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct HitRailServiceSummary {
    pub id: u32,
    pub kind: RailServiceKind,
    pub pattern: RailServicePattern,
    pub color_hex: String,
    pub trains_per_day: f64,
    pub station_ids: Vec<u32>,
    pub station_names: Vec<String>,
    pub total_distance_km: f64,
}

string_enum! {
    pub enum HitRiverMouthKind {
        Ocean = "ocean",
        FreshwaterLake = "freshwater-lake",
        SaltwaterLake = "saltwater-lake",
        Confluence = "confluence",
    }
}

impl From<WaterbodyKind> for HitRiverMouthKind {
    fn from(kind: WaterbodyKind) -> Self {
        match kind {
            WaterbodyKind::Ocean => Self::Ocean,
            WaterbodyKind::FreshwaterLake => Self::FreshwaterLake,
            WaterbodyKind::SaltwaterLake => Self::SaltwaterLake,
        }
    }
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct HitRiverMeta {
    pub length_km: f64,
    pub approx_width_m: f64,
    pub mouth_kind: HitRiverMouthKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub mouth_form: Option<RiverMouthKind>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub confluence_river_name: Option<String>,
    pub tributary_count: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub channel_count: Option<usize>,
    pub settlement_ids: Vec<u32>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct HitCultureShare<'a> {
    pub culture: &'a Culture,
    pub share: f64,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct HitSubstrateCulture<'a> {
    pub culture: &'a Culture,
    pub strength: f64,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct HitReligionShare<'a> {
    pub religion: &'a Religion,
    pub share: f64,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct HitLanguageShare<'a> {
    pub language: &'a Language,
    pub share: f64,
}

/// Complete hit-test result matching TypeScript `HitTestResult`.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct HitTestResult<'a> {
    pub lon: f64,
    pub lat: f64,
    pub cell_id: u32,
    pub elevation_meters: f64,
    pub temp_mean_c: f64,
    pub precip_mm: f64,
    pub biome: Biome,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub waterbody_kind: Option<WaterbodyKind>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub waterbody_id: Option<u32>,
    pub polity: Option<&'a Polity>,
    pub province: Option<&'a Province>,
    pub municipality: Option<&'a Municipality>,
    pub culture: Option<&'a Culture>,
    pub cultures: Vec<HitCultureShare<'a>>,
    pub substrate_culture: Option<HitSubstrateCulture<'a>>,
    pub religion: Option<&'a Religion>,
    pub secondary_religion: Option<HitReligionShare<'a>>,
    pub religions: Vec<HitReligionShare<'a>>,
    pub languages: Vec<HitLanguageShare<'a>>,
    pub settlement: Option<&'a Settlement>,
    pub ward: Option<HitWardDetails>,
    pub landmark: Option<HitLandmarkDetails>,
    pub building: Option<HitBuildingDetails>,
    pub river: Option<&'a River>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub river_meta: Option<&'a HitRiverMeta>,
    pub waterfall: Option<&'a Waterfall>,
    pub route: Option<&'a Route>,
    pub volcano: Option<&'a Volcano>,
    pub rural_land_use: RuralLandUseKind,
    pub rural_site: Option<&'a RuralSite>,
    pub peri_urban_kind: Option<CityGroundKind>,
    pub peri_urban_label: Option<String>,
    pub peri_urban_form: Option<String>,
    pub peri_urban_good: Option<TradeGood>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub peri_urban_produces: Option<String>,
    pub seismic_hazard: u8,
    pub seismic_hazard_level: SeismicHazardLevel,
    pub tectonic_plate_name: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub route_service_kinds: Option<Vec<RailServiceKind>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub route_has_express: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub rail_services: Option<Vec<HitRailServiceSummary>>,
}

/// `classifySeismicHazard(hazard0to255)` matching `packages/core/src/tectonics.ts`.
#[inline]
pub fn classify_seismic_hazard(hazard_0_to_255: u8) -> SeismicHazardLevel {
    if hazard_0_to_255 >= 190 {
        SeismicHazardLevel::Severe
    } else if hazard_0_to_255 >= 125 {
        SeismicHazardLevel::High
    } else if hazard_0_to_255 >= 65 {
        SeismicHazardLevel::Moderate
    } else {
        SeismicHazardLevel::Minimal
    }
}

/// `getRiverPeakWidthMeters(river, { mapWidthKm })` matching `packages/core/src/river-width.ts`.
pub fn get_river_peak_width_meters(river: &River, map_width_km: f64) -> f64 {
    if let Some(ref w_arr) = river.width_meters_at_vertex {
        if !w_arr.is_empty() {
            let mut peak = 0.0_f64;
            for &w in w_arr.as_slice() {
                let wf = w as f64;
                if wf.is_finite() && wf > peak {
                    peak = wf;
                }
            }
            if peak > 0.0 {
                return peak;
            }
        }
    }
    let mut max_q = 0.05_f64;
    for &q in river.discharge_at_vertex.as_slice() {
        let qf = q as f64;
        if qf.is_finite() && qf > max_q {
            max_q = qf;
        }
    }
    compute_river_width_meters(max_q, map_width_km)
}
