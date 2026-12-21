//! Exact shader numeric codes (`CITY_POLY_ROLE` / `CITY_LINE_KIND`) for city layers, plus
//! re-exports of the ping-pong tile-rectangle polygon accumulator from `city_poly_acc.rs`.

pub use super::city_poly_acc::{project_quantized_into, CityClipScratch, PolyMeshAcc};

use crate::core::city_geometry::{
    CityBuildingKind, CityFortNodeKind, CityGroundKind, CityLandmarkPartRole, CityStreetTier, CityWaterKind,
};
use crate::core::WallMaterial;
use crate::tile_clip::TILE_EXTENT;

pub const CITY_CLIP_MIN: f64 = -128.0;
pub const CITY_CLIP_MAX: f64 = TILE_EXTENT + 128.0;

pub const ROLE_SHADOW: f32 = 20.0;
pub const ROLE_RUIN_MASONRY: f32 = 43.0;
pub const LINE_KIND_WATER: f32 = 8.0;
pub const LINE_KIND_RUINED_WALL: f32 = 19.0;
pub const LINE_KIND_FREIGHT_TRACK: f32 = 25.0;
pub const LINE_KIND_RAIL_BRIDGE_DECK: f32 = 35.0;
pub const LINE_KIND_DIRT_TRACK: f32 = 39.0;

pub fn ground_role_code(kind: CityGroundKind) -> f32 {
    match kind {
        CityGroundKind::UrbanPad => 0.0,
        CityGroundKind::Block => 1.0,
        CityGroundKind::Plaza => 2.0,
        CityGroundKind::Park => 3.0,
        CityGroundKind::Garden => 4.0,
        CityGroundKind::Field => 5.0,
        CityGroundKind::Terrace => 6.0,
        CityGroundKind::CanopyZone => 7.0,
        CityGroundKind::Platform => 8.0,
        CityGroundKind::Pasture => 44.0,
        CityGroundKind::Orchard => 45.0,
        CityGroundKind::Paddy => 46.0,
        CityGroundKind::QuarryPit => 47.0,
        CityGroundKind::SaltPan => 48.0,
        CityGroundKind::IndustrialYard => 49.0,
    }
}

pub fn water_role_code(kind: CityWaterKind) -> f32 {
    match kind {
        CityWaterKind::Canal => 10.0,
        CityWaterKind::Moat => 11.0,
        CityWaterKind::Baray => 12.0,
        CityWaterKind::Pond => 13.0,
        CityWaterKind::TidalPool => 14.0,
        CityWaterKind::Quay => 15.0,
        CityWaterKind::Aqueduct => 16.0,
        CityWaterKind::Stepwell => 17.0,
    }
}

pub fn building_role_code(kind: CityBuildingKind) -> f32 {
    match kind {
        CityBuildingKind::Dock => 22.0,
        CityBuildingKind::Residential
        | CityBuildingKind::Commercial
        | CityBuildingKind::Workshop
        | CityBuildingKind::Warehouse
        | CityBuildingKind::Barn => 21.0,
        _ => 23.0,
    }
}

pub fn landmark_role_code(role: CityLandmarkPartRole) -> f32 {
    match role {
        CityLandmarkPartRole::Plinth | CityLandmarkPartRole::Precinct | CityLandmarkPartRole::Track => 30.0,
        CityLandmarkPartRole::Main | CityLandmarkPartRole::Wing => 31.0,
        CityLandmarkPartRole::Tower | CityLandmarkPartRole::Dome => 32.0,
        CityLandmarkPartRole::Courtyard => 33.0,
        CityLandmarkPartRole::Water => 34.0,
        CityLandmarkPartRole::Subterranean => 35.0,
    }
}

pub fn fort_node_role_code(kind: CityFortNodeKind, ruined: bool) -> f32 {
    if ruined {
        return ROLE_RUIN_MASONRY;
    }
    match kind {
        CityFortNodeKind::Tower => 40.0,
        CityFortNodeKind::Bastion => 41.0,
        CityFortNodeKind::Gatehouse => 42.0,
    }
}

pub fn street_line_kind(tier: CityStreetTier) -> f32 {
    match tier {
        CityStreetTier::Arterial => 0.0,
        CityStreetTier::Secondary => 1.0,
        CityStreetTier::Alley => 2.0,
        CityStreetTier::Bridge => 3.0,
        CityStreetTier::CanopyWalk => 4.0,
        CityStreetTier::Subterranean => 5.0,
        CityStreetTier::Causeway => 6.0,
        CityStreetTier::RailSpur => 7.0,
    }
}

pub fn street_draw_order(kind: f32) -> u8 {
    match kind.round() as i32 {
        8 => 0,
        5 => 1,
        2 => 2,
        1 => 3,
        4 => 4,
        6 => 5,
        0 => 6,
        3 => 7,
        7 => 8,
        _ => 3,
    }
}

pub fn wall_line_kind(mat: WallMaterial, ruined: bool, enclosure_rank: u32) -> f32 {
    if ruined {
        return LINE_KIND_RUINED_WALL;
    }
    if enclosure_rank == 0 {
        return match mat {
            WallMaterial::LivingThorn => 36.0,
            WallMaterial::DryStone | WallMaterial::AshlarMasonry => 37.0,
            _ => 38.0,
        };
    }
    match mat {
        WallMaterial::None | WallMaterial::AshlarMasonry => 10.0,
        WallMaterial::DryStone => 11.0,
        WallMaterial::Mudbrick => 12.0,
        WallMaterial::Earthwork => 13.0,
        WallMaterial::Palisade => 14.0,
        WallMaterial::RoomblockPerimeter => 15.0,
        WallMaterial::ChitinResin => 16.0,
        WallMaterial::LivingThorn => 17.0,
        WallMaterial::BrassLattice => 18.0,
    }
}
