//! Strongly-typed WebGL2 program bank (`ProgramId`, `ProgramBank`) with two-phase parallel
//! GLSL 300 es compilation (`KHR_parallel_shader_compile`):
//! - Phase 1 (`begin_parallel_compile`, called during `bootMs`): creates, compiles, attaches,
//!   and calls `link_program` for all 13 programs WITHOUT querying `LINK_STATUS` so Chrome/ANGLE
//!   compiles & links all shaders on background threads while worldgen runs on Rayon!
//! - Phase 2 (`finish_links`, called during `attach_world`): validates `LINK_STATUS`, deletes
//!   temporary shader handles, and binds UBO block indices, static sampler units, and `LinePull`
//!   override uniform locations once.

use web_sys::{WebGl2RenderingContext as GL, WebGlProgram, WebGlShader, WebGlUniformLocation};

use crate::bakeoff_runtime::{PostProcessKind, ShaderFamily};
use super::glsl_terrain_and_river::{
    hypsometric_tint_fs, terrain_hillshade_fs, terrain_parchment_fs, terrain_vs, RIVER_BAR_FS,
    RIVER_WATER_FS,
};

use super::glsl_city_line_pull::{CITY_LINE_PULL_FS, CITY_LINE_PULL_VS};
use super::glsl_city_poly::{
    CITY_POLY_FS, CITY_POLY_SHADOW_FS, CITY_POLY_SHADOW_VS, CITY_POLY_VS,
};
use super::glsl_common::{
    GLSL_CITY_PALETTE, GLSL_HEADER, GLSL_LINE_HELPERS, GLSL_LINE_PULL_HELPERS, GLSL_UBO_BLOCKS,
};
use super::glsl_line_pull::LINE_PULL_VS;
use super::glsl_line_pull_fs::LINE_PULL_FS;
use super::glsl_line_pull_modes::GLSL_LINE_PULL_MODES;
use super::glsl_polygon::{POLYGON_FS, POLYGON_VS};
use super::glsl_scene::{
    post_coastal_shelf_fs, post_parchment_grain_fs, POST_VS, RIVER_VS, SYMBOL_FS, SYMBOL_VS,
};
use super::glsl_terrain_rtt::{terrain_rtt_fs, TERRAIN_RTT_VS};

pub const FRAME_UBO_BINDING: u32 = 0;
pub const TILE_UBO_BINDING: u32 = 1;
pub const TERRAIN_RTT_UBO_BINDING: u32 = 2;
pub const PROGRAM_COUNT: usize = 14;

#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ProgramId {
    TerrainRtt = 0,
    TerrainHillshade = 1,
    TerrainParchment = 2,
    HypsometricTint = 3,
    Polygon = 4,
    RiverWater = 5,
    RiverBar = 6,
    LinePull = 7,
    CityPolygon = 8,
    CityPolygonShadow = 9,
    CityLinePull = 10,
    Symbol = 11,
    CoastalShelf = 12,
    ParchmentGrain = 13,
}

impl ProgramId {
    pub const ALL: [ProgramId; PROGRAM_COUNT] = [
        Self::TerrainRtt,
        Self::TerrainHillshade,
        Self::TerrainParchment,
        Self::HypsometricTint,
        Self::Polygon,
        Self::RiverWater,
        Self::RiverBar,
        Self::LinePull,
        Self::CityPolygon,
        Self::CityPolygonShadow,
        Self::CityLinePull,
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
            Self::TerrainRtt => "terrain-rtt",
            Self::TerrainHillshade => "terrain-hillshade",
            Self::TerrainParchment => "terrain-parchment",
            Self::HypsometricTint => "hypsometric-tint",
            Self::Polygon => "polygon",
            Self::RiverWater => "river-water",
            Self::RiverBar => "river-bar",
            Self::LinePull => "line-pull",
            Self::CityPolygon => "city-polygon",
            Self::CityPolygonShadow => "city-polygon-shadow",
            Self::CityLinePull => "city-line-pull",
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
            ShaderFamily::HypsometricTint => Self::HypsometricTint,
            ShaderFamily::Polygon => Self::Polygon,
            ShaderFamily::RiverWater => Self::RiverWater,
            ShaderFamily::RiverBar => Self::RiverBar,
            ShaderFamily::Line => Self::LinePull,
            ShaderFamily::CityPolygon => Self::CityPolygon,
            ShaderFamily::CityLine => Self::CityLinePull,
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

/// Composes `(vertex_glsl, fragment_glsl)` for `id` with shared `std140` UBOs and helpers.
pub fn shader_sources_for(id: ProgramId, manual_bilinear: bool) -> (String, String) {
    let base = format!("{GLSL_HEADER}{GLSL_UBO_BLOCKS}");
    match id {
        ProgramId::TerrainRtt => (
            format!("{GLSL_HEADER}{TERRAIN_RTT_VS}"),
            format!("{GLSL_HEADER}{}", terrain_rtt_fs()),
        ),
        ProgramId::TerrainHillshade => (
            format!("{base}{}", terrain_vs("vec2(-0.62, -0.58)")),
            format!("{base}{}", terrain_hillshade_fs(manual_bilinear)),
        ),
        ProgramId::TerrainParchment => (
            format!("{base}{}", terrain_vs("vec2(-0.65, -0.55)")),
            format!("{base}{}", terrain_parchment_fs(manual_bilinear)),
        ),
        ProgramId::HypsometricTint => (
            format!("{base}{}", terrain_vs("vec2(-0.62, -0.58)")),
            format!("{base}{}", hypsometric_tint_fs(manual_bilinear)),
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
        ProgramId::LinePull => (
            format!("{base}{GLSL_LINE_HELPERS}{GLSL_LINE_PULL_HELPERS}{LINE_PULL_VS}"),
            format!("{base}{GLSL_LINE_HELPERS}{GLSL_LINE_PULL_MODES}{LINE_PULL_FS}"),
        ),
        ProgramId::CityPolygon => (
            format!("{base}{CITY_POLY_VS}"),
            format!("{base}{GLSL_LINE_HELPERS}{GLSL_CITY_PALETTE}{CITY_POLY_FS}"),
        ),
        ProgramId::CityPolygonShadow => (
            format!("{base}{CITY_POLY_SHADOW_VS}"),
            format!("{base}{GLSL_CITY_PALETTE}{CITY_POLY_SHADOW_FS}"),
        ),
        ProgramId::CityLinePull => (
            format!("{base}{GLSL_LINE_PULL_HELPERS}{CITY_LINE_PULL_VS}"),
            format!("{base}{GLSL_LINE_HELPERS}{GLSL_CITY_PALETTE}{CITY_LINE_PULL_FS}"),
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

struct PendingProgram {
    program: WebGlProgram,
    vs: WebGlShader,
    fs: WebGlShader,
}

fn kick_program_link(
    gl: &GL,
    id: ProgramId,
    manual_bilinear: bool,
) -> Result<PendingProgram, String> {
    let (vs_src, fs_src) = shader_sources_for(id, manual_bilinear);
    let vs = gl.create_shader(GL::VERTEX_SHADER).ok_or("create_shader VS failed")?;
    let fs = gl.create_shader(GL::FRAGMENT_SHADER).ok_or("create_shader FS failed")?;
    let program = gl.create_program().ok_or("create_program failed")?;
    gl.shader_source(&vs, &vs_src);
    gl.compile_shader(&vs);
    gl.shader_source(&fs, &fs_src);
    gl.compile_shader(&fs);
    gl.attach_shader(&program, &vs);
    gl.attach_shader(&program, &fs);
    gl.link_program(&program);
    Ok(PendingProgram { program, vs, fs })
}

fn bind_static_uniforms(gl: &GL, prog: &WebGlProgram, id: ProgramId) {
    for (block, binding) in [
        ("FrameBlock", FRAME_UBO_BINDING),
        ("TileDrawBlock", TILE_UBO_BINDING),
        ("TerrainRttBlock", TERRAIN_RTT_UBO_BINDING),
    ] {
        let idx = gl.get_uniform_block_index(prog, block);
        if idx != GL::INVALID_INDEX {
            gl.uniform_block_binding(prog, idx, binding);
        }
    }
    gl.use_program(Some(prog));
    let samplers: &[(&str, i32)] = match id {
        ProgramId::TerrainRtt => &[
            ("u_cellPosElev", 0),
            ("u_cellGround", 1),
            ("u_candIds", 2),
            ("u_gridData", 3),
            ("u_relief", 4),
        ],
        ProgramId::TerrainHillshade
        | ProgramId::TerrainParchment
        | ProgramId::HypsometricTint => &[("u_terrainTex", 0)],
        ProgramId::Symbol => &[("u_glyphAtlasTex", 0)],
        ProgramId::CoastalShelf | ProgramId::ParchmentGrain => {
            &[("u_sceneColorTex", 0), ("u_sceneAuxTex", 1)]
        }
        _ => &[],
    };
    for &(name, unit) in samplers {
        if let Some(loc) = gl.get_uniform_location(prog, name) {
            gl.uniform1i(Some(&loc), unit);
        }
    }
}

/// Manages all 13 WebGL2 programs with overlapped parallel compile/link.
pub struct ProgramBank {
    pending: [Option<PendingProgram>; PROGRAM_COUNT],
    programs: [Option<WebGlProgram>; PROGRAM_COUNT],
    finalized: bool,
    pub line_override_count_loc: Option<WebGlUniformLocation>,
    pub line_override_boxes_loc: Option<WebGlUniformLocation>,
}

impl ProgramBank {
    /// Phase 1 (`bootMs`): kicks off all 13 shader compiles & links in parallel without stalling.
    pub fn begin_parallel_compile(gl: &GL, manual_bilinear: bool) -> Result<Self, String> {
        let mut bank = Self {
            pending: std::array::from_fn(|_| None),
            programs: std::array::from_fn(|_| None),
            finalized: false,
            line_override_count_loc: None,
            line_override_boxes_loc: None,
        };
        for id in ProgramId::ALL {
            match kick_program_link(gl, id, manual_bilinear) {
                Ok(p) => bank.pending[id.index()] = Some(p),
                Err(e) => {
                    bank.dispose(gl);
                    return Err(e);
                }
            }
        }
        Ok(bank)
    }

    /// Phase 2 (`attach_world`): verifies link status, binds static UBOs/samplers, frees shaders.
    pub fn finish_links(&mut self, gl: &GL) -> Result<(), String> {
        if self.finalized {
            return Ok(());
        }
        for id in ProgramId::ALL {
            let Some(p) = self.pending[id.index()].take() else { continue };
            let ok = gl.get_program_parameter(&p.program, GL::LINK_STATUS).as_bool().unwrap_or(false);
            if !ok {
                let p_log = gl.get_program_info_log(&p.program).unwrap_or_default();
                let v_log = gl.get_shader_info_log(&p.vs).unwrap_or_default();
                let f_log = gl.get_shader_info_log(&p.fs).unwrap_or_default();
                gl.delete_shader(Some(&p.vs));
                gl.delete_shader(Some(&p.fs));
                gl.delete_program(Some(&p.program));
                return Err(format!("GLSL link failed ({}): prog={p_log} vs={v_log} fs={f_log}", id.name()));
            }
            gl.detach_shader(&p.program, &p.vs);
            gl.detach_shader(&p.program, &p.fs);
            gl.delete_shader(Some(&p.vs));
            gl.delete_shader(Some(&p.fs));
            bind_static_uniforms(gl, &p.program, id);
            if id == ProgramId::LinePull {
                self.line_override_count_loc = gl.get_uniform_location(&p.program, "u_overrideCount");
                self.line_override_boxes_loc = gl.get_uniform_location(&p.program, "u_overrideBoxes");
                if let Some(ref loc) = self.line_override_count_loc {
                    gl.uniform1i(Some(loc), 0);
                }
            }
            self.programs[id.index()] = Some(p.program);
        }
        gl.use_program(None);
        self.finalized = true;
        Ok(())
    }

    #[inline]
    pub fn get(&self, id: ProgramId) -> Option<&WebGlProgram> {
        self.programs[id.index()].as_ref()
    }

    pub fn dispose(&mut self, gl: &GL) {
        for slot in &mut self.pending {
            if let Some(p) = slot.take() {
                gl.delete_shader(Some(&p.vs));
                gl.delete_shader(Some(&p.fs));
                gl.delete_program(Some(&p.program));
            }
        }
        for slot in &mut self.programs {
            if let Some(prog) = slot.take() {
                gl.delete_program(Some(&prog));
            }
        }
        self.line_override_count_loc = None;
        self.line_override_boxes_loc = None;
        self.finalized = false;
    }
}
