//! Exact `#[repr(C)]` uniform buffer structs matching `bakeoff_wgsl/common.wgsl` and
//! `bakeoff_wgsl/README.md` (`FrameUniforms` = 128 B, `TileDrawUniforms` = 192 B), plus typed
//! `ThemeId` and `StencilMode` enums shared by Candidates B & C.

use fmg_worldgen::bakeoff_world_gpu::StudioLayerId;

use super::camera::TileKey;
use super::theme::LayerPassSpec;

/// Active cartographic theme for the Studio WebGL2 engine (4 built-in themes).
#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ThemeId {
    CleanAtlas = 0,
    FantasyParchment = 1,
    HypsometricRelief = 2,
    BiomesClimate = 3,
}

impl ThemeId {
    pub const ALL: [ThemeId; 4] = [
        Self::CleanAtlas,
        Self::FantasyParchment,
        Self::HypsometricRelief,
        Self::BiomesClimate,
    ];

    #[inline]
    pub fn from_style_str(style_id: &str) -> Self {
        match style_id {
            "fantasy-parchment" => Self::FantasyParchment,
            "hypsometric-relief" => Self::HypsometricRelief,
            "biomes-climate" => Self::BiomesClimate,
            _ => Self::CleanAtlas,
        }
    }

    #[inline]
    pub const fn as_u32(self) -> u32 {
        self as u32
    }

    #[inline]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::CleanAtlas => "clean-atlas",
            Self::FantasyParchment => "fantasy-parchment",
            Self::HypsometricRelief => "hypsometric-relief",
            Self::BiomesClimate => "biomes-climate",
        }
    }
}

/// All 6 2-bit stencil mask modes matching Spec §5.1.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum StencilMode {
    None,
    WriteMask,
    ClearMask,
    TestMask,
    WriteWaterMask,
    TestWaterMask,
}

/// Shader family backing each draw pass (maps directly to GLSL 300 es programs).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ShaderFamily {
    TerrainHillshade,
    TerrainParchment,
    HypsometricTint,
    Polygon,
    RiverWater,
    RiverBar,
    Line,
    CityPolygon,
    CityLine,
    Symbol,
}

/// One ordered draw pass in the full 49-layer Studio draw plan.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct StudioPassSpec {
    pub layer: StudioLayerId,
    pub shader: ShaderFamily,
    pub stencil: StencilMode,
    pub min_zoom: f32,
    pub max_zoom: f32,
    pub opacity: f32,
    pub road_pass: f32,
    /// `None` for non-symbols; `Some(true)` for Ocean/Lake pass (`stencil == 0`, aux writes on,
    /// `clear_ocean_aux = 1.0`); `Some(false)` for Land pass (`stencil == 1`, aux writeMask = 0).
    pub symbol_ocean_pass: Option<bool>,
    pub params0: [f32; 4],
    pub params1: [f32; 4],
    pub color_a: [f32; 4],
    pub color_b: [f32; 4],
    pub color_c: [f32; 4],
    pub extra: [f32; 4],
}

impl StudioPassSpec {
    #[inline]
    pub fn visible_at_zoom(&self, zoom: f64) -> bool {
        let z = zoom as f32;
        z >= self.min_zoom && z <= self.max_zoom
    }
}

/// Theme post-process pass executed over resolved scene color + semantic aux targets.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum PostProcessKind {
    CoastalShelf,
    ParchmentGrain,
}

/// Geometry/texture source for a `LayerPassSpec`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum PassSource {
    Terrain,
    Mesh(fmg_worldgen::bakeoff_tiles::SliceLayerId),
}

/// Per-theme global colors and post-process constants used to populate `FrameUniforms`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ThemeGlobals {
    pub background_color: [f32; 4],
    pub sun_dir: [f32; 2],
    pub grain_strength: f32,
    pub vignette_strength: f32,
    pub ocean_bg_color: [f32; 4],
    pub ocean_color: [f32; 4],
    pub lake_color: [f32; 4],
    pub salt_lake_color: [f32; 4],
    pub shallow_tint: [f32; 4],
}

/// `@group(0) @binding(0)` per-frame uniform buffer (exact 128-byte WGSL / std140 layout).
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FrameUniforms {
    /// Viewport width, height in CSS pixels (offset 0, 8 B).
    pub viewport_size: [f32; 2],
    /// Current camera zoom level (offset 8, 4 B).
    pub zoom: f32,
    /// Device pixel ratio >= 1.0 (offset 12, 4 B).
    pub pixel_ratio: f32,
    /// Sun direction XY (offset 16, 8 B).
    pub sun_dir: [f32; 2],
    /// CSS pixels per physical meter at viewport center latitude (offset 24, 4 B).
    pub px_per_meter: f32,
    /// Animation time in seconds (`nowMs * 0.001`) (offset 28, 4 B).
    pub time: f32,
    /// Theme mode (`0u` = Clean Atlas, `1u` = Fantasy Parchment) (offset 32, 4 B).
    pub theme_mode: u32,
    /// Alignment padding (`0u`) (offset 36, 4 B).
    pub _pad0: u32,
    /// Parchment grain strength (`0.022` parchment, `0.0` clean atlas) (offset 40, 4 B).
    pub grain_strength: f32,
    /// Parchment vignette strength (`0.26` parchment, `0.0` clean atlas) (offset 44, 4 B).
    pub vignette_strength: f32,
    /// Open-ocean background RGBA (offset 48, 16 B).
    pub ocean_bg_color: [f32; 4],
    /// River-mouth ocean blend target RGBA (offset 64, 16 B).
    pub ocean_color: [f32; 4],
    /// River-mouth freshwater lake blend target RGBA (offset 80, 16 B).
    pub lake_color: [f32; 4],
    /// Saltwater lake fill / river-mouth target RGBA (offset 96, 16 B).
    pub salt_lake_color: [f32; 4],
    /// Shallow water tint RGBA (offset 112, 16 B).
    pub shallow_tint: [f32; 4],
}

const _: () = assert!(std::mem::size_of::<FrameUniforms>() == 128);
const _: () = assert!(std::mem::align_of::<FrameUniforms>() == 4);

impl FrameUniforms {
    /// Zero-copy raw byte view (`len() == 128`) for `queue.writeBuffer` / `gl.bufferSubData`.
    #[inline]
    pub fn as_bytes(&self) -> &[u8] {
        // SAFETY: `FrameUniforms` is `#[repr(C)]` containing only `f32`/`u32` fields with no
        // implicit padding bytes (`size_of == 128`, all fields 4-byte aligned and contiguous).
        unsafe {
            std::slice::from_raw_parts(
                (self as *const Self).cast::<u8>(),
                std::mem::size_of::<Self>(),
            )
        }
    }
}

/// `@group(1) @binding(0)` per-tile/layer draw uniform buffer (exact 192-byte WGSL / std140 layout).
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TileDrawUniforms {
    /// Column-major 4×4 mapping tile `[0..4096]` → NDC (offset 0, 64 B).
    pub tile_matrix: [f32; 16],
    /// `(x, y, z, layer_opacity)` — note `.z` is tile zoom `z` (offset 64, 16 B).
    pub tile_coord: [f32; 4],
    /// Per-shader numeric parameters (offset 80, 16 B).
    pub params0: [f32; 4],
    /// Per-shader flags/parameters (offset 96, 16 B).
    pub params1: [f32; 4],
    /// Primary RGBA (`fillColor` / `strokeColor` / `textColor` / `waterColor`) (offset 112, 16 B).
    pub color_a: [f32; 4],
    /// Secondary RGBA (`seaStrokeColor` / `haloColor` / `saltCoastColor` / `saltLakeColor`) (offset 128, 16 B).
    pub color_b: [f32; 4],
    /// Accent RGBA (`accentColor` for borders & rail ballast) (offset 144, 16 B).
    pub color_c: [f32; 4],
    /// Extra per-shader vector (terrain: `[260.0, 260.0, 0.0, 0.0]`) (offset 160, 16 B).
    pub extra: [f32; 4],
    /// Reserved alignment padding (`[0.0; 4]`) (offset 176, 16 B).
    pub _pad1: [f32; 4],
}

const _: () = assert!(std::mem::size_of::<TileDrawUniforms>() == 192);
const _: () = assert!(std::mem::align_of::<TileDrawUniforms>() == 4);

impl TileDrawUniforms {
    /// Populates a `TileDrawUniforms` block from a tile matrix, tile coordinate, and `LayerPassSpec`.
    #[inline]
    pub fn from_pass(tile_matrix: [f32; 16], coord: TileKey, pass: &LayerPassSpec) -> Self {
        Self {
            tile_matrix,
            tile_coord: [coord.x as f32, coord.y as f32, coord.z as f32, pass.opacity],
            params0: pass.params0,
            params1: pass.params1,
            color_a: pass.color_a,
            color_b: pass.color_b,
            color_c: pass.color_c,
            extra: pass.extra,
            _pad1: [0.0; 4],
        }
    }

    /// Populates a `TileDrawUniforms` block from a tile matrix, tile coordinate, and `StudioPassSpec`.
    #[inline]
    pub fn from_studio_pass(tile_matrix: [f32; 16], coord: TileKey, pass: &StudioPassSpec) -> Self {
        Self {
            tile_matrix,
            tile_coord: [coord.x as f32, coord.y as f32, coord.z as f32, pass.opacity],
            params0: pass.params0,
            params1: pass.params1,
            color_a: pass.color_a,
            color_b: pass.color_b,
            color_c: pass.color_c,
            extra: pass.extra,
            _pad1: [0.0; 4],
        }
    }

    /// Zero-copy raw byte view (`len() == 192`) for `queue.writeBuffer` / dynamic uniform ring.
    #[inline]
    pub fn as_bytes(&self) -> &[u8] {
        // SAFETY: `TileDrawUniforms` is `#[repr(C)]` containing only `f32` fields with no padding.
        unsafe {
            std::slice::from_raw_parts(
                (self as *const Self).cast::<u8>(),
                std::mem::size_of::<Self>(),
            )
        }
    }
}
