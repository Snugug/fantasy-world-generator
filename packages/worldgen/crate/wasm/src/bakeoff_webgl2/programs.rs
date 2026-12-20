//! Strongly-typed WebGL2 shader program registry (`ProgramId`, `ProgramSet`) binding
//! `FrameBlock` -> binding 0, `TileDrawBlock` -> binding 1, and static texture sampler units once
//! at startup (zero string lookups or per-frame uniform location queries).

use web_sys::{WebGl2RenderingContext as GL, WebGlProgram, WebGlShader};

use crate::bakeoff_runtime::{PostProcessKind, ShaderFamily};

use super::glsl_city_line::{CITY_LINE_FS, CITY_LINE_VS};
use super::glsl_city_poly::{CITY_POLY_FS, CITY_POLY_VS};
use super::glsl_common::{GLSL_CITY_PALETTE, GLSL_HEADER, GLSL_LINE_HELPERS, GLSL_UBO_BLOCKS};
use super::glsl_line::{LINE_FS, LINE_VS};
use super::glsl_post::{
    post_coastal_shelf_fs, post_parchment_grain_fs, POST_VS, SYMBOL_FS, SYMBOL_VS,
};
use super::glsl_terrain::{terrain_hillshade_fs, terrain_parchment_fs, TERRAIN_VS};
use super::glsl_vector::{POLYGON_FS, POLYGON_VS, RIVER_BAR_FS, RIVER_VS, RIVER_WATER_FS};

pub const FRAME_UBO_BINDING: u32 = 0;
pub const TILE_UBO_BINDING: u32 = 1;
pub const PROGRAM_COUNT: usize = 11;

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

/// Composes `(vertex_glsl, fragment_glsl)` for `id` with shared `std140` UBO blocks and helpers.
pub fn shader_sources_for(id: ProgramId, manual_bilinear: bool) -> (String, String) {
    let base = format!("{GLSL_HEADER}{GLSL_UBO_BLOCKS}");
    match id {
        ProgramId::TerrainHillshade => (
            format!("{base}{TERRAIN_VS}"),
            format!("{base}{}", terrain_hillshade_fs(manual_bilinear)),
        ),
        ProgramId::TerrainParchment => (
            format!("{base}{TERRAIN_VS}"),
            format!("{base}{}", terrain_parchment_fs(manual_bilinear)),
        ),
        ProgramId::Polygon => (format!("{base}{POLYGON_VS}"), format!("{base}{POLYGON_FS}")),
        ProgramId::RiverWater => (
            format!("{base}{RIVER_VS}"),
            format!("{base}{GLSL_LINE_HELPERS}{RIVER_WATER_FS}"),
        ),
        ProgramId::RiverBar => (
            format!("{base}{RIVER_VS}"),
            format!("{base}{GLSL_LINE_HELPERS}{RIVER_BAR_FS}"),
        ),
        ProgramId::Line => (
            format!("{base}{GLSL_LINE_HELPERS}{LINE_VS}"),
            format!("{base}{GLSL_LINE_HELPERS}{LINE_FS}"),
        ),
        ProgramId::CityPolygon => (
            format!("{base}{CITY_POLY_VS}"),
            format!("{base}{GLSL_LINE_HELPERS}{GLSL_CITY_PALETTE}{CITY_POLY_FS}"),
        ),
        ProgramId::CityLine => (
            format!("{base}{CITY_LINE_VS}"),
            format!("{base}{GLSL_LINE_HELPERS}{GLSL_CITY_PALETTE}{CITY_LINE_FS}"),
        ),
        ProgramId::Symbol => (format!("{base}{SYMBOL_VS}"), format!("{base}{SYMBOL_FS}")),
        ProgramId::CoastalShelf => (
            format!("{base}{POST_VS}"),
            format!("{base}{}", post_coastal_shelf_fs()),
        ),
        ProgramId::ParchmentGrain => (
            format!("{base}{POST_VS}"),
            format!("{base}{}", post_parchment_grain_fs()),
        ),
    }
}

fn compile_shader(gl: &GL, kind: u32, src: &str, label: &str) -> Result<WebGlShader, String> {
    let shader = gl
        .create_shader(kind)
        .ok_or_else(|| format!("create_shader failed for {label}"))?;
    gl.shader_source(&shader, src);
    gl.compile_shader(&shader);
    let ok = gl.get_shader_parameter(&shader, GL::COMPILE_STATUS).as_bool().unwrap_or(false);
    if !ok {
        let log = gl.get_shader_info_log(&shader).unwrap_or_default();
        gl.delete_shader(Some(&shader));
        return Err(format!("GLSL compile failed ({label}): {log}"));
    }
    Ok(shader)
}

fn bind_static_program_state(gl: &GL, prog: &WebGlProgram, id: ProgramId) {
    let frame_idx = gl.get_uniform_block_index(prog, "FrameBlock");
    if frame_idx != GL::INVALID_INDEX {
        gl.uniform_block_binding(prog, frame_idx, FRAME_UBO_BINDING);
    }
    let tile_idx = gl.get_uniform_block_index(prog, "TileDrawBlock");
    if tile_idx != GL::INVALID_INDEX {
        gl.uniform_block_binding(prog, tile_idx, TILE_UBO_BINDING);
    }
    gl.use_program(Some(prog));
    match id {
        ProgramId::TerrainHillshade | ProgramId::TerrainParchment => {
            if let Some(loc) = gl.get_uniform_location(prog, "u_terrainTex") {
                gl.uniform1i(Some(&loc), 0);
            }
        }
        ProgramId::Symbol => {
            if let Some(loc) = gl.get_uniform_location(prog, "u_glyphAtlasTex") {
                gl.uniform1i(Some(&loc), 0);
            }
        }
        ProgramId::CoastalShelf | ProgramId::ParchmentGrain => {
            if let Some(loc) = gl.get_uniform_location(prog, "u_sceneColorTex") {
                gl.uniform1i(Some(&loc), 0);
            }
            if let Some(loc) = gl.get_uniform_location(prog, "u_sceneAuxTex") {
                gl.uniform1i(Some(&loc), 1);
            }
        }
        _ => {}
    }
}

fn compile_program(gl: &GL, id: ProgramId, manual_bilinear: bool) -> Result<WebGlProgram, String> {
    let (vs_src, fs_src) = shader_sources_for(id, manual_bilinear);
    let vs = compile_shader(gl, GL::VERTEX_SHADER, &vs_src, id.name())?;
    let fs = match compile_shader(gl, GL::FRAGMENT_SHADER, &fs_src, id.name()) {
        Ok(s) => s,
        Err(e) => {
            gl.delete_shader(Some(&vs));
            return Err(e);
        }
    };
    let prog = gl
        .create_program()
        .ok_or_else(|| format!("create_program failed for {}", id.name()))?;
    gl.attach_shader(&prog, &vs);
    gl.attach_shader(&prog, &fs);
    gl.link_program(&prog);
    gl.delete_shader(Some(&vs));
    gl.delete_shader(Some(&fs));
    let ok = gl.get_program_parameter(&prog, GL::LINK_STATUS).as_bool().unwrap_or(false);
    if !ok {
        let log = gl.get_program_info_log(&prog).unwrap_or_default();
        gl.delete_program(Some(&prog));
        return Err(format!("GLSL link failed ({}): {log}", id.name()));
    }
    bind_static_program_state(gl, &prog, id);
    Ok(prog)
}

/// Fixed-size array of all compiled WebGL2 programs indexed directly by `ProgramId`.
pub struct ProgramSet {
    programs: [Option<WebGlProgram>; PROGRAM_COUNT],
}

impl ProgramSet {
    pub fn compile_all(gl: &GL, manual_bilinear: bool) -> Result<Self, String> {
        let mut set = Self { programs: std::array::from_fn(|_| None) };
        for id in ProgramId::ALL {
            match compile_program(gl, id, manual_bilinear) {
                Ok(prog) => set.programs[id.index()] = Some(prog),
                Err(e) => {
                    set.dispose(gl);
                    return Err(e);
                }
            }
        }
        gl.use_program(None);
        Ok(set)
    }

    #[inline]
    pub fn get(&self, id: ProgramId) -> Option<&WebGlProgram> {
        self.programs[id.index()].as_ref()
    }

    pub fn dispose(&mut self, gl: &GL) {
        for slot in &mut self.programs {
            if let Some(prog) = slot.take() {
                gl.delete_program(Some(&prog));
            }
        }
    }
}
