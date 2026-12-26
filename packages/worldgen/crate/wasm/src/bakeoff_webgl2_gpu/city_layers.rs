//! Which GPU buffer of a prepared settlement (`GpuCity`) or standalone rural site
//! (`GpuRuralSite`) each polygon layer and line kind draws.

use fmg_worldgen::bakeoff_world_gpu::StudioLayerId;

use super::cities::{GpuCity, GpuRuralSite};
use super::draw_cmd::CityLineKind;
use super::world_gpu::{GpuLineBuf, GpuPolyMesh};

impl GpuCity {
    pub fn poly(&self, layer: StudioLayerId) -> Option<&GpuPolyMesh> {
        match layer {
            StudioLayerId::CityGround => self.city_ground.as_ref(),
            StudioLayerId::CityRailGround => self.city_rail_ground.as_ref(),
            StudioLayerId::CityWater => self.city_water.as_ref(),
            StudioLayerId::CityBuildings => self.city_buildings.as_ref(),
            _ => None,
        }
    }

    pub fn line(&self, kind: CityLineKind) -> Option<&GpuLineBuf> {
        match kind {
            CityLineKind::Streets => self.city_streets.as_ref(),
            CityLineKind::RailTracks => self.city_rail_tracks.as_ref(),
            CityLineKind::Walls => self.city_walls.as_ref(),
            CityLineKind::Details => self.city_details.as_ref(),
            CityLineKind::RailDetails => self.city_rail_details.as_ref(),
            CityLineKind::Routes => self.city_routes.as_ref(),
            CityLineKind::Rails => self.city_rails.as_ref(),
            CityLineKind::RailsThrough => self.city_rails_through.as_ref(),
            CityLineKind::RailServices => self.city_rail_services.as_ref(),
            CityLineKind::Airships => self.city_airships.as_ref(),
            CityLineKind::Teleportation => self.city_teleportation.as_ref(),
        }
    }
}

impl GpuRuralSite {
    pub fn poly(&self, layer: StudioLayerId) -> Option<&GpuPolyMesh> {
        match layer {
            StudioLayerId::CityGround => self.city_ground.as_ref(),
            StudioLayerId::CityWater => self.city_water.as_ref(),
            StudioLayerId::CityBuildings => self.city_buildings.as_ref(),
            _ => None,
        }
    }

    pub fn line(&self, kind: CityLineKind) -> Option<&GpuLineBuf> {
        match kind {
            CityLineKind::Streets => self.city_streets.as_ref(),
            CityLineKind::Walls => self.city_walls.as_ref(),
            CityLineKind::Details => self.city_details.as_ref(),
            _ => None,
        }
    }
}
