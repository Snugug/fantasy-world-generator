//! Theme definitions (`CleanAtlas`, `FantasyParchment`) and ordered representative-slice draw
//! plans matching `packages/renderer/src/themes/` and `bakeoff_wgsl/README.md`.

use std::sync::OnceLock;

use fmg_worldgen::bakeoff_tiles::SliceLayerId;

use super::camera::CameraState;
use super::uniforms::{
    FrameUniforms, PassSource, PostProcessKind, ShaderFamily, StencilMode, ThemeGlobals, ThemeId,
};

/// One ordered draw pass in the representative bake-off slice (expanding multi-pass roads,
/// synchronized rail Z-passes, and 2-pass ocean/land symbols into a flat deterministic schedule).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LayerPassSpec {
    pub id: &'static str,
    pub source: PassSource,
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

impl LayerPassSpec {
    #[inline]
    pub fn visible_at_zoom(&self, zoom: f64) -> bool {
        let z = zoom as f32;
        z >= self.min_zoom && z <= self.max_zoom
    }
}

struct ThemePalette {
    globals: ThemeGlobals,
    landmass: [f32; 4],
    polities_opacity: f32,
    terrain_opacity: f32,
    river_color: [f32; 4],
    river_opacity: f32,
    gravel_bar: [f32; 4],
    border_stroke: [f32; 4],
    border_accent: [f32; 4],
    border_opacity: f32,
    route_stroke: [f32; 4],
    route_sea_stroke: [f32; 4],
    route_opacity: f32,
    coast_width: f32,
    coast_opacity: f32,
    coast_stroke: [f32; 4],
    coast_salt_stroke: [f32; 4],
    frame_stroke: [f32; 4],
    label_text: [f32; 4],
    label_halo: [f32; 4],
}

const CLEAN_ATLAS_PALETTE: ThemePalette = ThemePalette {
    globals: ThemeGlobals {
        background_color: [0.082, 0.098, 0.125, 1.0],
        sun_dir: [-0.62, -0.58],
        grain_strength: 0.0,
        vignette_strength: 0.0,
        ocean_bg_color: [0.33, 0.47, 0.66, 1.0],
        ocean_color: [0.33, 0.47, 0.66, 1.0],
        lake_color: [0.36, 0.53, 0.74, 1.0],
        salt_lake_color: [0.50, 0.72, 0.71, 1.0],
        shallow_tint: [0.46, 0.68, 0.80, 1.0],
    },
    landmass: [0.965, 0.953, 0.922, 1.0],
    polities_opacity: 0.44,
    terrain_opacity: 0.92,
    river_color: [0.24, 0.45, 0.68, 1.0],
    river_opacity: 0.94,
    gravel_bar: [0.77, 0.74, 0.66, 1.0],
    border_stroke: [0.28, 0.16, 0.22, 0.94],
    border_accent: [0.97, 0.96, 0.93, 0.42],
    border_opacity: 0.92,
    route_stroke: [0.62, 0.36, 0.16, 0.9],
    route_sea_stroke: [0.88, 0.94, 1.0, 0.62],
    route_opacity: 0.82,
    coast_width: 1.25,
    coast_opacity: 0.95,
    coast_stroke: [0.18, 0.27, 0.38, 1.0],
    coast_salt_stroke: [0.20, 0.35, 0.37, 1.0],
    frame_stroke: [0.24, 0.3, 0.38, 1.0],
    label_text: [0.08, 0.1, 0.14, 1.0],
    label_halo: [0.99, 0.99, 0.97, 0.98],
};

const PARCHMENT_PALETTE: ThemePalette = ThemePalette {
    globals: ThemeGlobals {
        background_color: [0.133, 0.11, 0.086, 1.0],
        sun_dir: [-0.65, -0.55],
        grain_strength: 0.022,
        vignette_strength: 0.26,
        ocean_bg_color: [0.835, 0.78, 0.639, 1.0],
        ocean_color: [0.835, 0.78, 0.639, 1.0],
        lake_color: [0.604, 0.69, 0.678, 1.0],
        salt_lake_color: [0.735, 0.775, 0.695, 1.0],
        shallow_tint: [0.58, 0.66, 0.62, 1.0],
    },
    landmass: [0.945, 0.898, 0.776, 1.0],
    polities_opacity: 0.30,
    terrain_opacity: 0.94,
    river_color: [0.36, 0.50, 0.54, 1.0],
    river_opacity: 0.92,
    gravel_bar: [0.84, 0.77, 0.63, 1.0],
    border_stroke: [0.32, 0.16, 0.13, 0.92],
    border_accent: [0.95, 0.9, 0.78, 0.44],
    border_opacity: 0.90,
    route_stroke: [0.48, 0.27, 0.14, 0.88],
    route_sea_stroke: [0.34, 0.25, 0.17, 0.56],
    route_opacity: 0.85,
    coast_width: 1.45,
    coast_opacity: 0.94,
    coast_stroke: [0.227, 0.165, 0.102, 1.0],
    coast_salt_stroke: [0.28, 0.24, 0.16, 1.0],
    frame_stroke: [0.3, 0.22, 0.14, 1.0],
    label_text: [0.11, 0.07, 0.03, 1.0],
    label_halo: [0.97, 0.94, 0.85, 0.98],
};

fn palette(theme: ThemeId) -> &'static ThemePalette {
    match theme {
        ThemeId::CleanAtlas => &CLEAN_ATLAS_PALETTE,
        ThemeId::FantasyParchment => &PARCHMENT_PALETTE,
    }
}

/// Returns global theme colors and post-process constants for `theme`.
pub const fn theme_globals(theme: ThemeId) -> ThemeGlobals {
    match theme {
        ThemeId::CleanAtlas => CLEAN_ATLAS_PALETTE.globals,
        ThemeId::FantasyParchment => PARCHMENT_PALETTE.globals,
    }
}

/// Returns the post-process shader kind for `theme`.
pub const fn post_process_for_theme(theme: ThemeId) -> PostProcessKind {
    match theme {
        ThemeId::CleanAtlas => PostProcessKind::CoastalShelf,
        ThemeId::FantasyParchment => PostProcessKind::ParchmentGrain,
    }
}

/// Builds a 128-byte `FrameUniforms` ready for `@group(0)` / WebGL2 Frame UBO upload.
pub fn build_frame_uniforms(theme: ThemeId, cam: &CameraState, time_sec: f32) -> FrameUniforms {
    let g = theme_globals(theme);
    FrameUniforms {
        viewport_size: [cam.width_px as f32, cam.height_px as f32],
        zoom: cam.zoom as f32,
        pixel_ratio: cam.dpr.max(1.0) as f32,
        sun_dir: g.sun_dir,
        px_per_meter: cam.px_per_meter(),
        time: time_sec,
        theme_mode: theme.as_u32(),
        _pad0: 0,
        grain_strength: g.grain_strength,
        vignette_strength: g.vignette_strength,
        ocean_bg_color: g.ocean_bg_color,
        ocean_color: g.ocean_color,
        lake_color: g.lake_color,
        salt_lake_color: g.salt_lake_color,
        shallow_tint: g.shallow_tint,
    }
}

const fn base_pass(
    id: &'static str,
    source: PassSource,
    shader: ShaderFamily,
    stencil: StencilMode,
    min_zoom: f32,
    opacity: f32,
) -> LayerPassSpec {
    LayerPassSpec {
        id,
        source,
        shader,
        stencil,
        min_zoom,
        max_zoom: 99.0,
        opacity,
        road_pass: 0.0,
        symbol_ocean_pass: None,
        params0: [0.0; 4],
        params1: [0.0; 4],
        color_a: [1.0; 4],
        color_b: [0.0; 4],
        color_c: [0.0; 4],
        extra: [0.0; 4],
    }
}

fn push_base_and_hydrology(out: &mut Vec<LayerPassSpec>, theme: ThemeId, p: &ThemePalette) {
    let terrain_shader = match theme {
        ThemeId::CleanAtlas => ShaderFamily::TerrainHillshade,
        ThemeId::FantasyParchment => ShaderFamily::TerrainParchment,
    };
    let mut push = |spec: LayerPassSpec| out.push(spec);
    push(LayerPassSpec { params1: [0.0, 0.0, 1.0, 0.0], color_a: p.globals.ocean_bg_color, ..base_pass("map-ocean", PassSource::Mesh(SliceLayerId::MapOcean), ShaderFamily::Polygon, StencilMode::None, 0.0, 1.0) });
    push(LayerPassSpec { params1: [0.0, 0.0, 2.0, 0.0], color_a: p.landmass, ..base_pass("landmass", PassSource::Mesh(SliceLayerId::Landmass), ShaderFamily::Polygon, StencilMode::WriteMask, 0.0, 1.0) });
    push(LayerPassSpec { params0: [1.0, 0.0, 0.0, 0.0], ..base_pass("polities", PassSource::Mesh(SliceLayerId::Polities), ShaderFamily::Polygon, StencilMode::TestMask, 0.0, p.polities_opacity) });
    push(LayerPassSpec { extra: [260.0, 260.0, 0.0, 0.0], ..base_pass("terrain", PassSource::Terrain, terrain_shader, StencilMode::TestMask, 0.0, p.terrain_opacity) });
    push(base_pass("city-ground", PassSource::Mesh(SliceLayerId::CityGround), ShaderFamily::CityPolygon, StencilMode::TestMask, 7.0, 1.0));
    push(base_pass("city-rail-ground", PassSource::Mesh(SliceLayerId::CityRailGround), ShaderFamily::CityPolygon, StencilMode::TestMask, 7.0, 1.0));
    push(LayerPassSpec { params0: [2.0, 0.0, 0.0, 0.0], params1: [0.0, 0.0, 3.0, 0.0], color_a: p.globals.lake_color, color_b: p.globals.salt_lake_color, ..base_pass("lakes", PassSource::Mesh(SliceLayerId::Lakes), ShaderFamily::Polygon, StencilMode::ClearMask, 0.0, 1.0) });
    push(LayerPassSpec { params0: [1.15, 0.0, 0.0, 0.0], params1: [1.0, 0.0, 0.0, 0.0], color_a: p.river_color, ..base_pass("rivers", PassSource::Mesh(SliceLayerId::Rivers), ShaderFamily::Line, StencilMode::WriteWaterMask, 0.0, p.river_opacity) });
    push(LayerPassSpec { color_a: p.river_color, ..base_pass("river-water", PassSource::Mesh(SliceLayerId::RiverWater), ShaderFamily::RiverWater, StencilMode::WriteWaterMask, 0.0, 1.0) });
    push(LayerPassSpec { color_a: p.gravel_bar, ..base_pass("river-bars", PassSource::Mesh(SliceLayerId::RiverBars), ShaderFamily::RiverBar, StencilMode::TestMask, 6.2, 0.94) });
    push(base_pass("city-water", PassSource::Mesh(SliceLayerId::CityWater), ShaderFamily::CityPolygon, StencilMode::None, 7.0, 1.0));
}

fn push_borders_and_transport(out: &mut Vec<LayerPassSpec>, p: &ThemePalette) {
    out.push(LayerPassSpec {
        params0: [3.4, 0.0, 0.0, 1.0],
        color_a: p.border_stroke,
        color_c: p.border_accent,
        ..base_pass("borders", PassSource::Mesh(SliceLayerId::Borders), ShaderFamily::Line, StencilMode::TestMask, 0.0, p.border_opacity)
    });
    for road_pass in [1.0_f32, 2.0, 3.0] {
        out.push(LayerPassSpec {
            road_pass,
            params0: [0.0, 0.0, road_pass, 0.0],
            ..base_pass("city-streets", PassSource::Mesh(SliceLayerId::CityStreets), ShaderFamily::CityLine, StencilMode::None, 7.0, 1.0)
        });
    }
    for road_pass in [1.0_f32, 2.0] {
        out.push(LayerPassSpec {
            road_pass,
            params0: [1.0, 1.0, road_pass, 0.0],
            color_a: p.route_stroke,
            color_b: p.route_sea_stroke,
            ..base_pass("routes", PassSource::Mesh(SliceLayerId::Routes), ShaderFamily::Line, StencilMode::None, 0.0, p.route_opacity)
        });
    }
    for road_pass in [4.0_f32, 5.0, 6.0] {
        out.push(LayerPassSpec {
            road_pass,
            params0: [0.0, 0.0, road_pass, 0.0],
            ..base_pass("city-rail-tracks", PassSource::Mesh(SliceLayerId::CityRailTracks), ShaderFamily::CityLine, StencilMode::None, 7.0, 1.0)
        });
        out.push(LayerPassSpec {
            road_pass,
            params0: [3.8, 2.0, road_pass, 0.0],
            params1: [0.0, 10.5, 0.0, 0.0],
            color_a: [0.07, 0.09, 0.12, 0.98],
            color_c: [0.98, 0.99, 1.0, 0.98],
            ..base_pass("rails", PassSource::Mesh(SliceLayerId::Rails), ShaderFamily::Line, StencilMode::None, 0.0, 0.96)
        });
    }
    out.push(LayerPassSpec {
        params0: [p.coast_width, 0.0, 0.0, 0.0],
        params1: [0.0, 0.0, 1.0, 0.0],
        color_a: p.coast_stroke,
        color_b: p.coast_salt_stroke,
        ..base_pass("coastlines", PassSource::Mesh(SliceLayerId::Coastlines), ShaderFamily::Line, StencilMode::None, 0.0, p.coast_opacity)
    });
    out.push(LayerPassSpec {
        params0: [2.2, 0.0, 0.0, 0.0],
        color_a: p.frame_stroke,
        ..base_pass("map-frame", PassSource::Mesh(SliceLayerId::MapFrame), ShaderFamily::Line, StencilMode::None, 0.0, 0.95)
    });
}

fn push_structures_and_symbols(out: &mut Vec<LayerPassSpec>, p: &ThemePalette) {
    out.push(base_pass("city-walls", PassSource::Mesh(SliceLayerId::CityWalls), ShaderFamily::CityLine, StencilMode::None, 7.0, 1.0));
    out.push(base_pass("city-buildings", PassSource::Mesh(SliceLayerId::CityBuildings), ShaderFamily::CityPolygon, StencilMode::None, 9.0, 1.0));
    let symbol_layers = [
        ("country-labels", SliceLayerId::CountryLabels, 0.0_f32),
        ("city-labels", SliceLayerId::CityLabels, 0.0_f32),
        ("city-micro-labels", SliceLayerId::CityMicroLabels, 14.0_f32),
    ];
    for (id, layer, min_zoom) in symbol_layers {
        for (is_ocean, clear_aux) in [(true, 1.0_f32), (false, 0.0_f32)] {
            out.push(LayerPassSpec {
                symbol_ocean_pass: Some(is_ocean),
                params1: [0.0, 0.0, 0.0, clear_aux],
                color_a: p.label_text,
                color_b: p.label_halo,
                ..base_pass(id, PassSource::Mesh(layer), ShaderFamily::Symbol, StencilMode::None, min_zoom, 1.0)
            });
        }
    }
}

fn build_slice_draw_plan(theme: ThemeId) -> Box<[LayerPassSpec]> {
    let p = palette(theme);
    let mut out = Vec::with_capacity(34);
    push_base_and_hydrology(&mut out, theme, p);
    push_borders_and_transport(&mut out, p);
    push_structures_and_symbols(&mut out, p);
    out.into_boxed_slice()
}

/// Returns a static zero-allocation slice of the exact ordered representative-slice draw passes
/// for `theme` (all 22 vector/symbol layers + terrain, with multi-pass roads, synchronized rail
/// Z-passes, and 2-pass ocean/land symbols).
pub fn slice_draw_plan_ref(theme: ThemeId) -> &'static [LayerPassSpec] {
    static CLEAN_ATLAS_PLAN: OnceLock<Box<[LayerPassSpec]>> = OnceLock::new();
    static PARCHMENT_PLAN: OnceLock<Box<[LayerPassSpec]>> = OnceLock::new();
    match theme {
        ThemeId::CleanAtlas => CLEAN_ATLAS_PLAN.get_or_init(|| build_slice_draw_plan(theme)),
        ThemeId::FantasyParchment => PARCHMENT_PLAN.get_or_init(|| build_slice_draw_plan(theme)),
    }
}

/// Compatibility wrapper returning an owned `Vec<LayerPassSpec>`; prefer `slice_draw_plan_ref`
/// on hot per-frame paths to avoid heap allocations.
pub fn slice_draw_plan(theme: ThemeId) -> Vec<LayerPassSpec> {
    slice_draw_plan_ref(theme).to_vec()
}
