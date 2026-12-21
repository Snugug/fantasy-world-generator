//! Tectonics types (`TectonicPlate`, `TectonicBoundary`, `Volcano`) for core.

use crate::string_enum;
use crate::jsb::Float32Array;
use serde::{Deserialize, Serialize};

string_enum! {
    pub enum TectonicCrustKind {
        Continental = "continental",
        Oceanic = "oceanic",
    }
}

string_enum! {
    pub enum TectonicBoundaryKind {
        ConvergentCollision = "convergent-collision",
        ConvergentSubduction = "convergent-subduction",
        DivergentRidge = "divergent-ridge",
        DivergentRift = "divergent-rift",
        Transform = "transform",
    }
}

string_enum! {
    pub enum VolcanoKind {
        Stratovolcano = "stratovolcano",
        Shield = "shield",
        Caldera = "caldera",
        RiftFissure = "rift-fissure",
    }
}

string_enum! {
    pub enum VolcanoActivity {
        Active = "active",
        Dormant = "dormant",
    }
}

string_enum! {
    pub enum VolcanoTectonicSetting {
        SubductionArc = "subduction-arc",
        IslandArc = "island-arc",
        Rift = "rift",
        Hotspot = "hotspot",
    }
}

string_enum! {
    pub enum SeismicHazardLevel {
        Minimal = "minimal",
        Moderate = "moderate",
        High = "high",
        Severe = "severe",
    }
}

/// Lean plate metadata stored on tectonic worlds (engine state driving continents,
/// boundaries, volcanoes, and seismic hazard — no map fill color or label overlay).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct TectonicPlate {
    pub id: u32,
    pub name: String,
    pub crust_kind: TectonicCrustKind,
    /// Canonical unit-scale drift vector in sheet coordinates.
    pub velocity_x: f64,
    pub velocity_y: f64,
    /// Share of visible mesh cells belonging to this plate (0..1).
    pub cell_fraction: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct TectonicBoundary {
    pub id: u32,
    pub plate_a_id: u32,
    pub plate_b_id: u32,
    pub kind: TectonicBoundaryKind,
    /// Normalized tectonic interaction intensity (0..1).
    pub intensity: f64,
    /// For subduction boundaries, the overriding plate ID; otherwise null.
    pub overriding_plate_id: Option<u32>,
    /// Smoothed polyline in interleaved [lon0, lat0, lon1, lat1, ...].
    pub coordinates: Float32Array,
}

/// Field order is the generator's creation order (`id, name, cellId, lon, lat, kind, ...`), not the
/// interface's.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct Volcano {
    pub id: u32,
    pub name: String,
    pub cell_id: u32,
    pub lon: f64,
    pub lat: f64,
    pub kind: VolcanoKind,
    pub activity: VolcanoActivity,
    pub tectonic_setting: VolcanoTectonicSetting,
    pub elevation_meters: f64,
    pub plate_id: u32,
}
