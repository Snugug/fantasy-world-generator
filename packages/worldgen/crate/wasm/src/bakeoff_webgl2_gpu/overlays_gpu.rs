//! Lazy on-demand GPU buffer slots for all 15 optional world overlays (`biomes`, `provinces`,
//! `municipalities`, `religions`, `languages`, `cultures`, `land-use`, `seismic-zones`,
//! `province-borders`, `municipality-borders`, `fault-lines`, `rail-services`, `airships`,
//! `teleportation`, `cells`).
//!
//! Hidden overlays pay 0 ms CPU and 0 bytes GPU until their bit is set in `visibility_mask`,
//! at which point they are compiled once via `WorldGpuCache::resolve_{poly,line}_overlay` and
//! uploaded once to WebGL2.

use fmg_worldgen::bakeoff_world_gpu::{StudioLayerId, WorldGpuCache};
use fmg_worldgen::loaded_world::LoadedWorld;
use web_sys::WebGl2RenderingContext as GL;

use super::world_gpu::{GpuChunkedLines, GpuChunkedPolys};

const LAZY_POLY_LAYERS: [StudioLayerId; 8] = [
    StudioLayerId::Biomes,
    StudioLayerId::Provinces,
    StudioLayerId::Municipalities,
    StudioLayerId::Religions,
    StudioLayerId::Languages,
    StudioLayerId::Cultures,
    StudioLayerId::LandUse,
    StudioLayerId::SeismicZones,
];

const LAZY_LINE_LAYERS: [StudioLayerId; 7] = [
    StudioLayerId::ProvinceBorders,
    StudioLayerId::MunicipalityBorders,
    StudioLayerId::FaultLines,
    StudioLayerId::RailServices,
    StudioLayerId::Airships,
    StudioLayerId::Teleportation,
    StudioLayerId::Cells,
];

/// On-demand WebGL2 buffer storage for all 15 lazy world overlays.
#[derive(Default)]
pub struct GpuLazyOverlays {
    pub biomes: Option<GpuChunkedPolys>,
    pub provinces: Option<GpuChunkedPolys>,
    pub municipalities: Option<GpuChunkedPolys>,
    pub religions: Option<GpuChunkedPolys>,
    pub languages: Option<GpuChunkedPolys>,
    pub cultures: Option<GpuChunkedPolys>,
    pub land_use: Option<GpuChunkedPolys>,
    pub seismic_zones: Option<GpuChunkedPolys>,
    pub province_borders: Option<GpuChunkedLines>,
    pub municipality_borders: Option<GpuChunkedLines>,
    pub fault_lines: Option<GpuChunkedLines>,
    pub rail_services: Option<GpuChunkedLines>,
    pub airships: Option<GpuChunkedLines>,
    pub teleportation: Option<GpuChunkedLines>,
    pub cells: Option<GpuChunkedLines>,
    pub total_gpu_bytes: u64,
}

impl GpuLazyOverlays {
    fn poly_slot_mut(&mut self, layer: StudioLayerId) -> Option<&mut Option<GpuChunkedPolys>> {
        Some(match layer {
            StudioLayerId::Biomes => &mut self.biomes,
            StudioLayerId::Provinces => &mut self.provinces,
            StudioLayerId::Municipalities => &mut self.municipalities,
            StudioLayerId::Religions => &mut self.religions,
            StudioLayerId::Languages => &mut self.languages,
            StudioLayerId::Cultures => &mut self.cultures,
            StudioLayerId::LandUse => &mut self.land_use,
            StudioLayerId::SeismicZones => &mut self.seismic_zones,
            _ => return None,
        })
    }

    fn line_slot_mut(&mut self, layer: StudioLayerId) -> Option<&mut Option<GpuChunkedLines>> {
        Some(match layer {
            StudioLayerId::ProvinceBorders => &mut self.province_borders,
            StudioLayerId::MunicipalityBorders => &mut self.municipality_borders,
            StudioLayerId::FaultLines => &mut self.fault_lines,
            StudioLayerId::RailServices => &mut self.rail_services,
            StudioLayerId::Airships => &mut self.airships,
            StudioLayerId::Teleportation => &mut self.teleportation,
            StudioLayerId::Cells => &mut self.cells,
            _ => return None,
        })
    }

    /// Resolves and uploads any lazy overlay whose bit is set in `visibility_mask` and is not yet
    /// resident on the GPU.
    pub fn ensure_visible(
        &mut self,
        gl: &GL,
        visibility_mask: u64,
        world: &LoadedWorld,
        world_gpu: &WorldGpuCache,
    ) {
        for layer in LAZY_POLY_LAYERS {
            if (visibility_mask & layer.bit()) == 0 {
                continue;
            }
            if self.poly(layer).is_some() {
                continue;
            }
            let uploaded = world_gpu
                .resolve_poly_overlay(world, layer)
                .and_then(|arc| GpuChunkedPolys::upload(gl, &arc).ok())
                .unwrap_or(GpuChunkedPolys { mesh: None, ranges: Vec::new(), gpu_bytes: 0 });
            self.total_gpu_bytes += uploaded.gpu_bytes;
            if let Some(slot) = self.poly_slot_mut(layer) {
                *slot = Some(uploaded);
            }
        }
        for layer in LAZY_LINE_LAYERS {
            if (visibility_mask & layer.bit()) == 0 {
                continue;
            }
            if self.line(layer).is_some() {
                continue;
            }
            let uploaded = world_gpu
                .resolve_line_overlay(world, layer)
                .and_then(|arc| GpuChunkedLines::upload(gl, &arc).ok())
                .unwrap_or(GpuChunkedLines { vbo: None, chunks: Vec::new(), gpu_bytes: 0 });
            self.total_gpu_bytes += uploaded.gpu_bytes;
            if let Some(slot) = self.line_slot_mut(layer) {
                *slot = Some(uploaded);
            }
        }
    }

    pub fn poly(&self, layer: StudioLayerId) -> Option<&GpuChunkedPolys> {
        match layer {
            StudioLayerId::Biomes => self.biomes.as_ref(),
            StudioLayerId::Provinces => self.provinces.as_ref(),
            StudioLayerId::Municipalities => self.municipalities.as_ref(),
            StudioLayerId::Religions => self.religions.as_ref(),
            StudioLayerId::Languages => self.languages.as_ref(),
            StudioLayerId::Cultures => self.cultures.as_ref(),
            StudioLayerId::LandUse => self.land_use.as_ref(),
            StudioLayerId::SeismicZones => self.seismic_zones.as_ref(),
            _ => None,
        }
    }

    pub fn line(&self, layer: StudioLayerId) -> Option<&GpuChunkedLines> {
        match layer {
            StudioLayerId::ProvinceBorders => self.province_borders.as_ref(),
            StudioLayerId::MunicipalityBorders => self.municipality_borders.as_ref(),
            StudioLayerId::FaultLines => self.fault_lines.as_ref(),
            StudioLayerId::RailServices => self.rail_services.as_ref(),
            StudioLayerId::Airships => self.airships.as_ref(),
            StudioLayerId::Teleportation => self.teleportation.as_ref(),
            StudioLayerId::Cells => self.cells.as_ref(),
            _ => None,
        }
    }

    pub fn dispose(self, gl: &GL) {
        for p in [
            self.biomes, self.provinces, self.municipalities, self.religions,
            self.languages, self.cultures, self.land_use, self.seismic_zones,
        ]
        .into_iter()
        .flatten()
        {
            p.dispose(gl);
        }
        for l in [
            self.province_borders, self.municipality_borders, self.fault_lines,
            self.rail_services, self.airships, self.teleportation, self.cells,
        ]
        .into_iter()
        .flatten()
        {
            l.dispose(gl);
        }
    }
}
