//! Typed shader identifiers (`VertexShaderId`, `ProgramId`) and minimal trimmed GLSL 300 es
//! prelude composition (omitting unused `TileDrawBlock` and line helpers per stage, and sharing
//! identical vertex shaders across terrain, river, and post-process programs).

use crate::bakeoff_runtime::{PostProcessKind, ShaderFamily};

use super::glsl_city_line::{CITY_LINE_FS, CITY_LINE_VS};
use super::glsl_city_poly::{CITY_POLY_FS, CITY_POLY_VS};
use super::glsl_common::{
    GLSL_CITY_PALETTE, GLSL_FRAME_BLOCK, GLSL_HEADER, GLSL_MACRO_LINE_HELPERS, GLSL_RAIL_CONSTS,
    GLSL_RAIL_DETAIL_HELPER, GLSL_TILE_BLOCK, GLSL_TWO_PI_4096, GLSL_WATER_TARGET_HELPER,
};
use super::glsl_line::{LINE_FS, LINE_VS};
use super::glsl_post::{
    post_coastal_shelf_fs, post_parchment_grain_fs, POST_VS, SYMBOL_FS, SYMBOL_VS,
};
use super::glsl_terrain::{terrain_hillshade_fs, terrain_parchment_fs, TERRAIN_VS};
use super::glsl_vector::{POLYGON_FS, POLYGON_VS, RIVER_BAR_FS, RIVER_VS, RIVER_WATER_FS};

pub const FRAME_UBO_BINDING: u32 = 0;
pub const TILE_UBO_BINDING: u32 = 1;
pub const PROGRAM_COUNT: usize = 11;
pub const VERTEX_SHADER_COUNT: usize = 8;

#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum VertexShaderId {
    Terrain = 0,
    Polygon = 1,
    River = 2,
    Line = 3,
    CityPolygon = 4,
    CityLine = 5,
    Symbol = 6,
    Post = 7,
}

impl VertexShaderId {
    pub const ALL: [VertexShaderId; VERTEX_SHADER_COUNT] = [
        Self::Terrain,
        Self::Polygon,
        Self::River,
        Self::Line,
        Self::CityPolygon,
        Self::CityLine,
        Self::Symbol,
        Self::Post,
    ];

    #[inline]
    pub const fn index(self) -> usize {
        self as usize
    }

    pub const fn name(self) -> &'static str {
        match self {
            Self::Terrain => "terrain-vs",
            Self::Polygon => "polygon-vs",
            Self::River => "river-vs",
            Self::Line => "line-vs",
            Self::CityPolygon => "city-polygon-vs",
            Self::CityLine => "city-line-vs",
            Self::Symbol => "symbol-vs",
            Self::Post => "post-vs",
        }
    }
}

#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ProgramId {
    TerrainHillshade = 0,
    TerrainParchment = 1,
    Polygon = 2,
    RiverWater = 3,
    RiverBar = 4,
    Line = 5,
    CityPolygon = 6,
    CityLine = 7,
    Symbol = 8,
    CoastalShelf = 9,
    ParchmentGrain = 10,
}

impl ProgramId {
    pub const ALL: [ProgramId; PROGRAM_COUNT] = [
        Self::TerrainHillshade,
        Self::TerrainParchment,
        Self::Polygon,
        Self::RiverWater,
        Self::RiverBar,
        Self::Line,
        Self::CityPolygon,
        Self::CityLine,
        Self::Symbol,
        Self::CoastalShelf,
        Self::ParchmentGrain,
    ];

    #[inline]
    pub const fn index(self) -> usize {
        self as usize
    }

    #[inline]
    pub const fn vertex_shader_id(self) -> VertexShaderId {
        match self {
            Self::TerrainHillshade | Self::TerrainParchment => VertexShaderId::Terrain,
            Self::Polygon => VertexShaderId::Polygon,
            Self::RiverWater | Self::RiverBar => VertexShaderId::River,
            Self::Line => VertexShaderId::Line,
            Self::CityPolygon => VertexShaderId::CityPolygon,
            Self::CityLine => VertexShaderId::CityLine,
            Self::Symbol => VertexShaderId::Symbol,
            Self::CoastalShelf | Self::ParchmentGrain => VertexShaderId::Post,
        }
    }

    #[inline]
    pub const fn name(self) -> &'static str {
        match self {
            Self::TerrainHillshade => "terrain-hillshade",
            Self::TerrainParchment => "terrain-parchment",
            Self::Polygon => "polygon",
            Self::RiverWater => "river-water",
            Self::RiverBar => "river-bar",
            Self::Line => "line",
            Self::CityPolygon => "city-polygon",
            Self::CityLine => "city-line",
            Self::Symbol => "symbol",
            Self::CoastalShelf => "coastal-shelf",
            Self::ParchmentGrain => "parchment-grain",
        }
    }

    #[inline]
    pub const fn from_shader_family(family: ShaderFamily) -> Self {
        match family {
            ShaderFamily::TerrainHillshade => Self::TerrainHillshade,
            ShaderFamily::TerrainParchment => Self::TerrainParchment,
            ShaderFamily::Polygon => Self::Polygon,
            ShaderFamily::RiverWater => Self::RiverWater,
            ShaderFamily::RiverBar => Self::RiverBar,
            ShaderFamily::Line => Self::Line,
            ShaderFamily::CityPolygon => Self::CityPolygon,
            ShaderFamily::CityLine => Self::CityLine,
            ShaderFamily::Symbol => Self::Symbol,
        }
    }

    #[inline]
    pub const fn from_post_process(kind: PostProcessKind) -> Self {
        match kind {
            PostProcessKind::CoastalShelf => Self::CoastalShelf,
            PostProcessKind::ParchmentGrain => Self::ParchmentGrain,
        }
    }
}

/// Composes the minimal trimmed vertex shader source for `id`.
pub fn vertex_shader_source_for(id: VertexShaderId) -> String {
    match id {
        VertexShaderId::Terrain => format!("{GLSL_HEADER}{GLSL_TILE_BLOCK}{TERRAIN_VS}"),
        VertexShaderId::Polygon => format!("{GLSL_HEADER}{GLSL_TILE_BLOCK}{POLYGON_VS}"),
        VertexShaderId::River => format!("{GLSL_HEADER}{GLSL_TILE_BLOCK}{RIVER_VS}"),
        VertexShaderId::Line => {
            format!("{GLSL_HEADER}{GLSL_FRAME_BLOCK}{GLSL_TILE_BLOCK}{GLSL_RAIL_CONSTS}{LINE_VS}")
        }
        VertexShaderId::CityPolygon => format!("{GLSL_HEADER}{GLSL_TILE_BLOCK}{CITY_POLY_VS}"),
        VertexShaderId::CityLine => {
            format!("{GLSL_HEADER}{GLSL_FRAME_BLOCK}{GLSL_TILE_BLOCK}{CITY_LINE_VS}")
        }
        VertexShaderId::Symbol => {
            format!("{GLSL_HEADER}{GLSL_FRAME_BLOCK}{GLSL_TILE_BLOCK}{SYMBOL_VS}")
        }
        VertexShaderId::Post => format!("{GLSL_HEADER}{POST_VS}"),
    }
}

/// Composes the minimal trimmed fragment shader source for `id`.
pub fn fragment_shader_source_for(id: ProgramId, manual_bilinear: bool) -> String {
    let both = format!("{GLSL_HEADER}{GLSL_FRAME_BLOCK}{GLSL_TILE_BLOCK}");
    match id {
        ProgramId::TerrainHillshade => format!("{both}{}", terrain_hillshade_fs(manual_bilinear)),
        ProgramId::TerrainParchment => format!("{both}{}", terrain_parchment_fs(manual_bilinear)),
        ProgramId::Polygon => format!("{both}{POLYGON_FS}"),
        ProgramId::RiverWater => {
            format!("{both}{GLSL_TWO_PI_4096}{GLSL_WATER_TARGET_HELPER}{RIVER_WATER_FS}")
        }
        ProgramId::RiverBar => format!("{both}{GLSL_TWO_PI_4096}{RIVER_BAR_FS}"),
        ProgramId::Line => format!(
            "{both}{GLSL_WATER_TARGET_HELPER}{GLSL_RAIL_CONSTS}{GLSL_RAIL_DETAIL_HELPER}{GLSL_MACRO_LINE_HELPERS}{LINE_FS}"
        ),
        ProgramId::CityPolygon => {
            format!("{both}{GLSL_TWO_PI_4096}{GLSL_CITY_PALETTE}{CITY_POLY_FS}")
        }
        ProgramId::CityLine => {
            format!("{both}{GLSL_RAIL_DETAIL_HELPER}{GLSL_CITY_PALETTE}{CITY_LINE_FS}")
        }
        ProgramId::Symbol => format!("{GLSL_HEADER}{GLSL_TILE_BLOCK}{SYMBOL_FS}"),
        ProgramId::CoastalShelf => {
            format!("{GLSL_HEADER}{GLSL_FRAME_BLOCK}{}", post_coastal_shelf_fs())
        }
        ProgramId::ParchmentGrain => {
            format!("{GLSL_HEADER}{GLSL_FRAME_BLOCK}{}", post_parchment_grain_fs())
        }
    }
}

/// Composes `(vertex_glsl, fragment_glsl)` for `id` with minimal trimmed preludes.
pub fn shader_sources_for(id: ProgramId, manual_bilinear: bool) -> (String, String) {
    (
        vertex_shader_source_for(id.vertex_shader_id()),
        fragment_shader_source_for(id, manual_bilinear),
    )
}
