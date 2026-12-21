//! Lock-free `RayonOnceCell` lazy overlay storage for `WorldGpuCache`.
//!
//! Cold world startup pays 0 ms for all 15 on-demand world overlays (`biomes`, `provinces`,
//! `municipalities`, `religions`, `languages`, `cultures`, `land-use`, `seismic-zones`,
//! `province-borders`, `municipality-borders`, `fault-lines`, `rail-services`, `airships`,
//! `teleportation`, `cells`).

use super::overlay_lines::{
    build_airships_overlay, build_cells_overlay, build_fault_lines_overlay, build_teleportation_overlay,
};
use super::overlay_polys::{
    build_biomes_overlay, build_land_use_overlay, build_municipalities_overlay, build_provinces_overlay,
    build_seismic_zones_overlay,
};
use super::overlay_rail_services::build_rail_services_overlay;
use super::overlay_shares::{build_cultures_overlay, build_languages_overlay, build_religions_overlay};
use super::overlay_voronoi::OverlayVoronoi;
use super::studio_layers::StudioLayerId;
use super::world_scene::{ChunkedLineLayer, ChunkedPolyLayer};
use crate::bakeoff_tiles::rayon_once::RayonOnceCell;
use crate::loaded_world::LoadedWorld;
use std::sync::Arc;

struct SubdivisionPair {
    polys: Arc<ChunkedPolyLayer>,
    borders: Arc<ChunkedLineLayer>,
}

/// Lock-free lazy overlay slots owned by `WorldGpuCache`.
pub(super) struct WorldOverlaySlots {
    voronoi: RayonOnceCell<Arc<OverlayVoronoi>>,
    biomes: RayonOnceCell<Arc<ChunkedPolyLayer>>,
    provinces: RayonOnceCell<SubdivisionPair>,
    municipalities: RayonOnceCell<SubdivisionPair>,
    religions: RayonOnceCell<Arc<ChunkedPolyLayer>>,
    languages: RayonOnceCell<Arc<ChunkedPolyLayer>>,
    cultures: RayonOnceCell<Arc<ChunkedPolyLayer>>,
    land_use: RayonOnceCell<Arc<ChunkedPolyLayer>>,
    seismic_zones: RayonOnceCell<Arc<ChunkedPolyLayer>>,
    fault_lines: RayonOnceCell<Arc<ChunkedLineLayer>>,
    rail_services: RayonOnceCell<Arc<ChunkedLineLayer>>,
    airships: RayonOnceCell<Arc<ChunkedLineLayer>>,
    teleportation: RayonOnceCell<Arc<ChunkedLineLayer>>,
    cells: RayonOnceCell<Arc<ChunkedLineLayer>>,
}

impl WorldOverlaySlots {
    pub(super) fn new() -> Self {
        Self {
            voronoi: RayonOnceCell::new(),
            biomes: RayonOnceCell::new(),
            provinces: RayonOnceCell::new(),
            municipalities: RayonOnceCell::new(),
            religions: RayonOnceCell::new(),
            languages: RayonOnceCell::new(),
            cultures: RayonOnceCell::new(),
            land_use: RayonOnceCell::new(),
            seismic_zones: RayonOnceCell::new(),
            fault_lines: RayonOnceCell::new(),
            rail_services: RayonOnceCell::new(),
            airships: RayonOnceCell::new(),
            teleportation: RayonOnceCell::new(),
            cells: RayonOnceCell::new(),
        }
    }

    fn voronoi(&self, world: &LoadedWorld) -> &OverlayVoronoi {
        self.voronoi.get_or_init(|| Arc::new(OverlayVoronoi::build(&world.state)))
    }

    fn provinces(&self, world: &LoadedWorld, wb: [f64; 4]) -> &SubdivisionPair {
        self.provinces.get_or_init(|| {
            let (p, l) = build_provinces_overlay(&world.state, self.voronoi(world), wb);
            SubdivisionPair { polys: Arc::new(p), borders: Arc::new(l) }
        })
    }

    fn municipalities(&self, world: &LoadedWorld, wb: [f64; 4]) -> &SubdivisionPair {
        self.municipalities.get_or_init(|| {
            let (p, l) = build_municipalities_overlay(&world.state, self.voronoi(world), wb);
            SubdivisionPair { polys: Arc::new(p), borders: Arc::new(l) }
        })
    }

    pub(super) fn resolve_poly(
        &self,
        world: &LoadedWorld,
        wb: [f64; 4],
        layer: StudioLayerId,
    ) -> Option<Arc<ChunkedPolyLayer>> {
        let arc = match layer {
            StudioLayerId::Biomes => {
                self.biomes.get_or_init(|| Arc::new(build_biomes_overlay(&world.state, self.voronoi(world), wb)))
            }
            StudioLayerId::Provinces => &self.provinces(world, wb).polys,
            StudioLayerId::Municipalities => &self.municipalities(world, wb).polys,
            StudioLayerId::Religions => {
                self.religions.get_or_init(|| Arc::new(build_religions_overlay(&world.state, self.voronoi(world), wb)))
            }
            StudioLayerId::Languages => {
                self.languages.get_or_init(|| Arc::new(build_languages_overlay(&world.state, self.voronoi(world), wb)))
            }
            StudioLayerId::Cultures => {
                self.cultures.get_or_init(|| Arc::new(build_cultures_overlay(&world.state, self.voronoi(world), wb)))
            }
            StudioLayerId::LandUse => {
                self.land_use.get_or_init(|| Arc::new(build_land_use_overlay(&world.state, self.voronoi(world), wb)))
            }
            StudioLayerId::SeismicZones => self
                .seismic_zones
                .get_or_init(|| Arc::new(build_seismic_zones_overlay(&world.state, self.voronoi(world), wb))),
            _ => return None,
        };
        Some(Arc::clone(arc))
    }

    pub(super) fn resolve_line(
        &self,
        world: &LoadedWorld,
        wb: [f64; 4],
        layer: StudioLayerId,
    ) -> Option<Arc<ChunkedLineLayer>> {
        let arc = match layer {
            StudioLayerId::ProvinceBorders => &self.provinces(world, wb).borders,
            StudioLayerId::MunicipalityBorders => &self.municipalities(world, wb).borders,
            StudioLayerId::FaultLines => {
                self.fault_lines.get_or_init(|| Arc::new(build_fault_lines_overlay(&world.state, wb)))
            }
            StudioLayerId::RailServices => {
                self.rail_services.get_or_init(|| Arc::new(build_rail_services_overlay(&world.state, wb)))
            }
            StudioLayerId::Airships => {
                self.airships.get_or_init(|| Arc::new(build_airships_overlay(&world.state, wb)))
            }
            StudioLayerId::Teleportation => {
                self.teleportation.get_or_init(|| Arc::new(build_teleportation_overlay(&world.state, wb)))
            }
            StudioLayerId::Cells => self.cells.get_or_init(|| Arc::new(build_cells_overlay(&world.state, wb))),
            _ => return None,
        };
        Some(Arc::clone(arc))
    }

    pub(super) fn is_compiled(&self, layer: StudioLayerId) -> bool {
        match layer {
            StudioLayerId::Biomes => self.biomes.get().is_some(),
            StudioLayerId::Provinces | StudioLayerId::ProvinceBorders => self.provinces.get().is_some(),
            StudioLayerId::Municipalities | StudioLayerId::MunicipalityBorders => self.municipalities.get().is_some(),
            StudioLayerId::Religions => self.religions.get().is_some(),
            StudioLayerId::Languages => self.languages.get().is_some(),
            StudioLayerId::Cultures => self.cultures.get().is_some(),
            StudioLayerId::LandUse => self.land_use.get().is_some(),
            StudioLayerId::SeismicZones => self.seismic_zones.get().is_some(),
            StudioLayerId::FaultLines => self.fault_lines.get().is_some(),
            StudioLayerId::RailServices => self.rail_services.get().is_some(),
            StudioLayerId::Airships => self.airships.get().is_some(),
            StudioLayerId::Teleportation => self.teleportation.get().is_some(),
            StudioLayerId::Cells => self.cells.get().is_some(),
            _ => false,
        }
    }
}
