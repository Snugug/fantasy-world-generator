//! `WorldState` ordered struct and mutators.

use super::create_default_generation_params::{MeshGraph, RailService, Waterbody, WorldCells, WorldMeta};
use crate::core::ontology::{
    ArchitecturalSphere, Culture, Language, Municipality, Namebase, Polity, Province, Religion, River, Route, Settlement, Waterfall,
};
use crate::core::rural_economy::RuralSite;
use crate::core::tectonics::{TectonicBoundary, TectonicPlate, Volcano};
use fmg_js::js_ordered_struct;

js_ordered_struct! {
    /// The generated world.
    #[derive(Clone, Debug, PartialEq)]
    pub struct WorldState keys WorldStateKey {
        "meta" req meta: WorldMeta,
        "mesh" req mesh: MeshGraph,
        "cells" req cells: WorldCells,
        "waterbodies" req waterbodies: Vec<Waterbody>,
        "landmassPolygons" req landmass_polygons: Vec<Vec<[f64; 2]>>,
        "rivers" req rivers: Vec<River>,
        "waterfalls" opt waterfalls: Vec<Waterfall>,
        "architecturalSpheres" opt architectural_spheres: Vec<ArchitecturalSphere>,
        "tectonicPlates" req tectonic_plates: Vec<TectonicPlate>,
        "tectonicBoundaries" req tectonic_boundaries: Vec<TectonicBoundary>,
        "volcanoes" req volcanoes: Vec<Volcano>,
        "cultures" req cultures: Vec<Culture>,
        "languages" req languages: Vec<Language>,
        "religions" req religions: Vec<Religion>,
        "namebases" req namebases: Vec<Namebase>,
        "polities" req polities: Vec<Polity>,
        "provinces" req provinces: Vec<Province>,
        "municipalities" req municipalities: Vec<Municipality>,
        "settlements" req settlements: Vec<Settlement>,
        "routes" req routes: Vec<Route>,
        "ruralSites" opt rural_sites: Vec<RuralSite>,
        "ruralRoutes" opt rural_routes: Vec<Route>,
        "railServices" opt rail_services: Vec<RailService>,
    }
}

impl WorldState {
    /// `state.waterfalls = v`.
    pub fn set_waterfalls(&mut self, v: Vec<Waterfall>) {
        let added = self.waterfalls.is_none();
        self.waterfalls = Some(v);
        if added {
            self.note_added(WorldStateKey::waterfalls);
        }
    }

    /// `state.ruralRoutes = v` (a new key goes last, as in JS).
    pub fn set_rural_routes(&mut self, v: Vec<Route>) {
        let added = self.rural_routes.is_none();
        self.rural_routes = Some(v);
        if added {
            self.note_added(WorldStateKey::rural_routes);
        }
    }

    /// `state.railServices = v` (a new key goes last, as in JS).
    pub fn set_rail_services(&mut self, v: Vec<RailService>) {
        let added = self.rail_services.is_none();
        self.rail_services = Some(v);
        if added {
            self.note_added(WorldStateKey::rail_services);
        }
    }
}
