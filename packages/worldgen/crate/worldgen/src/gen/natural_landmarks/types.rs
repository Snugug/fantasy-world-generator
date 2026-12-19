//! The natural landmark records handed to the app (`NaturalLandmarkSummary` in TS).

use crate::core::{GeoBounds, WaterbodyKind};
use fmg_js::js_string_enum;
use serde::Serialize;
use std::collections::BTreeMap;

js_string_enum! {
    /// `NaturalLandmarkKind`.
    pub enum NaturalLandmarkKind {
        Lake = "lake",
        Peak = "peak",
        Forest = "forest",
    }
}

/// One named lake, peak or forest tract.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NaturalLandmark {
    /// `lake:<waterbody id>`, `peak:<cell id>` or `forest:<centre cell id>`.
    pub id: String,
    pub kind: NaturalLandmarkKind,
    pub name: String,
    pub lon: f64,
    pub lat: f64,
    pub cell_id: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub elevation_meters: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub waterbody_id: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub waterbody_kind: Option<WaterbodyKind>,
    /// The first religion to hold it sacred.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sacred_religion_id: Option<u32>,
    /// Every religion that holds it sacred.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub sacred_religion_ids: Vec<u32>,
    pub polity_id: u32,
    /// Every polity holding a meaningful share of an area landmark, largest share first.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub polity_ids: Vec<u32>,
    pub province_id: u32,
    pub municipality_id: u32,
    pub prominence: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub area_km2: Option<f64>,
    /// Closed boundary rings `[lon0, lat0, lon1, lat1, ...]` of an area landmark.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub outlines: Vec<Vec<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bounds: Option<GeoBounds>,
}

impl NaturalLandmark {
    /// A landmark of `kind` at cell `cell_id` with no area, ownership or sacred marks yet.
    pub(crate) fn new(id: String, kind: NaturalLandmarkKind, cell_id: u32, lon: f64, lat: f64) -> Self {
        Self {
            id,
            kind,
            name: String::new(),
            lon,
            lat,
            cell_id,
            elevation_meters: None,
            waterbody_id: None,
            waterbody_kind: None,
            sacred_religion_id: None,
            sacred_religion_ids: Vec::new(),
            polity_id: 0,
            polity_ids: Vec::new(),
            province_id: 0,
            municipality_id: 0,
            prominence: 0.0,
            area_km2: None,
            outlines: Vec::new(),
            bounds: None,
        }
    }
}

/// Everything natural landmark extraction produces for the app.
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct NaturalLandmarks {
    pub natural_landmarks: Vec<NaturalLandmark>,
    /// `Record<waterbodyId, name>` for every lake.
    pub lake_names: BTreeMap<u32, String>,
    /// `Record<waterbodyId, rings>` for every lake with an outline.
    pub lake_outlines: BTreeMap<u32, Vec<Vec<f64>>>,
    /// `Record<volcanoId, religionIds>` for every volcano a religion holds sacred.
    pub volcano_sacred_religion_ids: BTreeMap<u32, Vec<u32>>,
}
