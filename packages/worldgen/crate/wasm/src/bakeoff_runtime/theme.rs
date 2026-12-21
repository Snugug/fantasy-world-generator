//! Theme draw-plan wrappers and `FrameUniforms` builder (`slice_draw_plan_ref` for backward
//! compatibility with the 23-layer bake-off slice, plus re-exports of the full 49-layer × 4-theme
//! Studio draw plan and visibility masks).

use std::sync::OnceLock;

use fmg_worldgen::bakeoff_tiles::SliceLayerId;

use super::camera::CameraState;
use super::studio_palettes::{studio_palette, StudioThemePalette};
use super::uniforms::{FrameUniforms, PassSource, ShaderFamily, StencilMode, ThemeId};

pub use super::studio_plan::studio_draw_plan_ref;
pub use super::studio_visibility::{default_visibility_mask, post_process_for_theme, theme_globals};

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

fn push_base_and_hydrology(out: &mut Vec<LayerPassSpec>, theme: ThemeId, p: &StudioThemePalette) {
    let terrain_shader = match theme {
        ThemeId::FantasyParchment => ShaderFamily::TerrainParchment,
        _ => ShaderFamily::TerrainHillshade,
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

fn push_borders_and_transport(out: &mut Vec<LayerPassSpec>, p: &StudioThemePalette) {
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

fn push_structures_and_symbols(out: &mut Vec<LayerPassSpec>, p: &StudioThemePalette) {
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
                color_a: p.city_text,
                color_b: p.city_halo,
                ..base_pass(id, PassSource::Mesh(layer), ShaderFamily::Symbol, StencilMode::None, min_zoom, 1.0)
            });
        }
    }
}

fn build_slice_draw_plan(theme: ThemeId) -> Box<[LayerPassSpec]> {
    let p = studio_palette(theme);
    let mut out = Vec::with_capacity(34);
    push_base_and_hydrology(&mut out, theme, p);
    push_borders_and_transport(&mut out, p);
    push_structures_and_symbols(&mut out, p);
    out.into_boxed_slice()
}

/// Returns a static zero-allocation slice of the ordered representative-slice draw passes.
pub fn slice_draw_plan_ref(theme: ThemeId) -> &'static [LayerPassSpec] {
    static CLEAN_ATLAS_PLAN: OnceLock<Box<[LayerPassSpec]>> = OnceLock::new();
    static PARCHMENT_PLAN: OnceLock<Box<[LayerPassSpec]>> = OnceLock::new();
    static HYPSOMETRIC_PLAN: OnceLock<Box<[LayerPassSpec]>> = OnceLock::new();
    static BIOMES_PLAN: OnceLock<Box<[LayerPassSpec]>> = OnceLock::new();
    match theme {
        ThemeId::CleanAtlas => CLEAN_ATLAS_PLAN.get_or_init(|| build_slice_draw_plan(theme)),
        ThemeId::FantasyParchment => PARCHMENT_PLAN.get_or_init(|| build_slice_draw_plan(theme)),
        ThemeId::HypsometricRelief => HYPSOMETRIC_PLAN.get_or_init(|| build_slice_draw_plan(theme)),
        ThemeId::BiomesClimate => BIOMES_PLAN.get_or_init(|| build_slice_draw_plan(theme)),
    }
}

/// Compatibility wrapper returning an owned `Vec<LayerPassSpec>`.
pub fn slice_draw_plan(theme: ThemeId) -> Vec<LayerPassSpec> {
    slice_draw_plan_ref(theme).to_vec()
}
