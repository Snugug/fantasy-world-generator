//! `WorldState` root state struct.

use super::create_default_generation_params::{MeshGraph, RailService, Waterbody, WorldCells, WorldMeta};
use crate::core::ontology::{
    ArchitecturalSphere, Culture, Language, Municipality, Namebase, Polity, Province, Religion, River, Route, Settlement, Waterfall,
};
use crate::core::rural_economy::RuralSite;
use crate::core::tectonics::{TectonicBoundary, TectonicPlate, Volcano};
use serde::{Deserialize, Serialize};

/// The generated world.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct WorldState {
    pub meta: WorldMeta,
    pub mesh: MeshGraph,
    pub cells: WorldCells,
    pub waterbodies: Vec<Waterbody>,
    pub landmass_polygons: Vec<Vec<[f64; 2]>>,
    pub rivers: Vec<River>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub waterfalls: Option<Vec<Waterfall>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub architectural_spheres: Option<Vec<ArchitecturalSphere>>,
    pub tectonic_plates: Vec<TectonicPlate>,
    pub tectonic_boundaries: Vec<TectonicBoundary>,
    pub volcanoes: Vec<Volcano>,
    pub cultures: Vec<Culture>,
    pub languages: Vec<Language>,
    pub religions: Vec<Religion>,
    pub namebases: Vec<Namebase>,
    pub polities: Vec<Polity>,
    pub provinces: Vec<Province>,
    pub municipalities: Vec<Municipality>,
    pub settlements: Vec<Settlement>,
    pub routes: Vec<Route>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub rural_sites: Option<Vec<RuralSite>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub rural_routes: Option<Vec<Route>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub rail_services: Option<Vec<RailService>>,
}
