//! Static zero-allocation 49-layer Studio draw plans (`studio_draw_plan_ref`) for all 4 built-in
//! themes (`CleanAtlas`, `FantasyParchment`, `HypsometricRelief`, `BiomesClimate`).

use std::sync::OnceLock;

use fmg_worldgen::bakeoff_world_gpu::StudioLayerId;

use super::studio_palettes::{studio_palette, StudioThemePalette};
use super::uniforms::{ShaderFamily, StencilMode, StudioPassSpec, ThemeId};

const fn base_studio_pass(
    layer: StudioLayerId,
    shader: ShaderFamily,
    stencil: StencilMode,
    min_zoom: f32,
    opacity: f32,
) -> StudioPassSpec {
    StudioPassSpec {
        layer,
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

fn push_ground_and_overlays(out: &mut Vec<StudioPassSpec>, p: &StudioThemePalette) {
    out.push(StudioPassSpec { params1: [0.0, 0.0, 1.0, 0.0], color_a: p.globals.ocean_bg_color, ..base_studio_pass(StudioLayerId::MapOcean, ShaderFamily::Polygon, StencilMode::None, 0.0, 1.0) });
    out.push(StudioPassSpec { params1: [0.0, 0.0, 2.0, 0.0], color_a: p.landmass, ..base_studio_pass(StudioLayerId::Landmass, ShaderFamily::Polygon, StencilMode::WriteMask, 0.0, 1.0) });
    out.push(StudioPassSpec { extra: [260.0, 260.0, 0.0, 0.0], ..base_studio_pass(StudioLayerId::HypsometricTint, ShaderFamily::HypsometricTint, StencilMode::TestMask, 0.0, 1.0) });
    out.push(StudioPassSpec { params0: [3.0, 0.0, 0.0, 0.0], ..base_studio_pass(StudioLayerId::Biomes, ShaderFamily::Polygon, StencilMode::TestMask, 0.0, p.biomes_opacity) });
    out.push(StudioPassSpec { params0: [1.0, 0.0, 0.0, 0.0], ..base_studio_pass(StudioLayerId::Polities, ShaderFamily::Polygon, StencilMode::TestMask, 0.0, p.polities_opacity) });
    out.push(StudioPassSpec { params0: [4.0, 0.0, 0.0, 0.0], ..base_studio_pass(StudioLayerId::Provinces, ShaderFamily::Polygon, StencilMode::TestMask, 0.0, p.provinces_opacity) });
    out.push(StudioPassSpec { params0: [5.0, 0.0, 0.0, 0.0], ..base_studio_pass(StudioLayerId::Municipalities, ShaderFamily::Polygon, StencilMode::TestMask, 0.0, p.municipalities_opacity) });
    out.push(StudioPassSpec { params0: [7.0, 0.0, 0.0, 0.0], ..base_studio_pass(StudioLayerId::Religions, ShaderFamily::Polygon, StencilMode::TestMask, 0.0, p.thematic_opacity) });
    out.push(StudioPassSpec { params0: [8.0, 0.0, 0.0, 0.0], ..base_studio_pass(StudioLayerId::Languages, ShaderFamily::Polygon, StencilMode::TestMask, 0.0, p.thematic_opacity) });
    out.push(StudioPassSpec { params0: [9.0, 0.0, 0.0, 0.0], ..base_studio_pass(StudioLayerId::Cultures, ShaderFamily::Polygon, StencilMode::TestMask, 0.0, p.thematic_opacity) });
    out.push(StudioPassSpec { params0: [10.0, 0.0, 0.0, 0.0], max_zoom: 12.5, ..base_studio_pass(StudioLayerId::LandUse, ShaderFamily::Polygon, StencilMode::TestMask, 0.0, p.land_use_opacity) });
    out.push(StudioPassSpec { params0: [6.0, 0.0, 0.0, 0.0], ..base_studio_pass(StudioLayerId::SeismicZones, ShaderFamily::Polygon, StencilMode::None, 0.0, p.seismic_opacity) });
}

fn push_terrain_and_hydrology(out: &mut Vec<StudioPassSpec>, theme: ThemeId, p: &StudioThemePalette) {
    let terrain_shader = match theme {
        ThemeId::FantasyParchment => ShaderFamily::TerrainParchment,
        _ => ShaderFamily::TerrainHillshade,
    };
    out.push(StudioPassSpec { extra: [260.0, 260.0, 0.0, 0.0], ..base_studio_pass(StudioLayerId::Terrain, terrain_shader, StencilMode::TestMask, 0.0, p.terrain_opacity) });
    out.push(base_studio_pass(StudioLayerId::CityGround, ShaderFamily::CityPolygon, StencilMode::TestMask, 7.0, 1.0));
    out.push(base_studio_pass(StudioLayerId::CityRailGround, ShaderFamily::CityPolygon, StencilMode::TestMask, 7.0, 1.0));
    out.push(StudioPassSpec { params0: [2.0, 0.0, 0.0, 0.0], params1: [0.0, 0.0, 3.0, 0.0], color_a: p.globals.lake_color, color_b: p.globals.salt_lake_color, ..base_studio_pass(StudioLayerId::Lakes, ShaderFamily::Polygon, StencilMode::ClearMask, 0.0, 1.0) });
    out.push(StudioPassSpec { params0: [1.15, 0.0, 0.0, 0.0], params1: [1.0, 0.0, 0.0, 0.0], color_a: p.river_color, ..base_studio_pass(StudioLayerId::Rivers, ShaderFamily::Line, StencilMode::WriteWaterMask, 0.0, p.river_opacity) });
    out.push(StudioPassSpec { color_a: p.river_color, ..base_studio_pass(StudioLayerId::RiverWater, ShaderFamily::RiverWater, StencilMode::WriteWaterMask, 0.0, 1.0) });
    out.push(StudioPassSpec { color_a: p.gravel_bar, ..base_studio_pass(StudioLayerId::RiverBars, ShaderFamily::RiverBar, StencilMode::TestMask, 6.2, 0.94) });
    out.push(base_studio_pass(StudioLayerId::CityWater, ShaderFamily::CityPolygon, StencilMode::None, 7.0, 1.0));
    out.push(StudioPassSpec {
        params0: [1.4, 6.0, 0.0, 0.0],
        params1: [1.0, 0.0, 0.0, 0.0],
        color_a: p.waterfall_shadow,
        color_c: p.waterfall_foam,
        ..base_studio_pass(StudioLayerId::Waterfalls, ShaderFamily::Line, StencilMode::TestWaterMask, 5.0, 0.96)
    });
}

fn push_borders_and_roads(out: &mut Vec<StudioPassSpec>, p: &StudioThemePalette) {
    out.push(StudioPassSpec {
        max_zoom: 13.5,
        params0: [2.6, 0.0, 0.0, 3.0],
        color_a: p.muni_border_stroke,
        color_c: p.muni_border_accent,
        ..base_studio_pass(StudioLayerId::MunicipalityBorders, ShaderFamily::Line, StencilMode::TestMask, 4.0, p.muni_border_opacity)
    });
    out.push(StudioPassSpec {
        max_zoom: 13.5,
        params0: [3.2, 0.0, 0.0, 2.0],
        color_a: p.prov_border_stroke,
        color_c: p.prov_border_accent,
        ..base_studio_pass(StudioLayerId::ProvinceBorders, ShaderFamily::Line, StencilMode::TestMask, 0.0, p.prov_border_opacity)
    });
    out.push(StudioPassSpec {
        params0: [3.4, 0.0, 0.0, 1.0],
        color_a: p.border_stroke,
        color_c: p.border_accent,
        ..base_studio_pass(StudioLayerId::Borders, ShaderFamily::Line, StencilMode::TestMask, 0.0, p.border_opacity)
    });
    out.push(StudioPassSpec {
        params0: [1.65, 0.0, 0.0, 0.0],
        params1: [0.0, 12.0, 0.0, 0.0],
        color_a: p.fault_stroke,
        ..base_studio_pass(StudioLayerId::FaultLines, ShaderFamily::Line, StencilMode::None, 0.0, p.fault_opacity)
    });
    for road_pass in [1.0_f32, 2.0, 3.0] {
        out.push(StudioPassSpec {
            road_pass,
            params0: [0.0, 0.0, road_pass, 0.0],
            ..base_studio_pass(StudioLayerId::CityStreets, ShaderFamily::CityLine, StencilMode::None, 7.0, 1.0)
        });
    }
    out.push(StudioPassSpec {
        max_zoom: 6.999,
        params0: [1.0, 1.0, 0.0, 0.0],
        color_a: p.route_stroke,
        color_b: p.route_sea_stroke,
        ..base_studio_pass(StudioLayerId::Routes, ShaderFamily::Line, StencilMode::None, 0.0, p.route_opacity)
    });
    for road_pass in [1.0_f32, 2.0] {
        out.push(StudioPassSpec {
            road_pass,
            params0: [1.0, 1.0, road_pass, 0.0],
            color_a: p.route_stroke,
            color_b: p.route_sea_stroke,
            ..base_studio_pass(StudioLayerId::Routes, ShaderFamily::Line, StencilMode::None, 7.0, p.route_opacity)
        });
    }
}

fn push_transit_and_coast(out: &mut Vec<StudioPassSpec>, p: &StudioThemePalette) {
    out.push(StudioPassSpec {
        max_zoom: 6.999,
        params0: [3.8, 2.0, 0.0, 0.0],
        params1: [0.0, 10.5, 0.0, 0.0],
        color_a: [0.07, 0.09, 0.12, 0.98],
        color_c: [0.98, 0.99, 1.0, 0.98],
        ..base_studio_pass(StudioLayerId::Rails, ShaderFamily::Line, StencilMode::None, 0.0, 0.96)
    });
    for road_pass in [4.0_f32, 5.0, 6.0] {
        out.push(StudioPassSpec {
            road_pass,
            params0: [0.0, 0.0, road_pass, 0.0],
            ..base_studio_pass(StudioLayerId::CityRailTracks, ShaderFamily::CityLine, StencilMode::None, 7.0, 1.0)
        });
        out.push(StudioPassSpec {
            road_pass,
            params0: [3.8, 2.0, road_pass, 0.0],
            params1: [0.0, 10.5, 0.0, 0.0],
            color_a: [0.07, 0.09, 0.12, 0.98],
            color_c: [0.98, 0.99, 1.0, 0.98],
            ..base_studio_pass(StudioLayerId::Rails, ShaderFamily::Line, StencilMode::None, 7.0, 0.96)
        });
    }
    out.push(StudioPassSpec {
        params0: [3.0, 5.0, 0.0, 0.0],
        color_a: [0.1, 0.1, 0.1, 1.0],
        ..base_studio_pass(StudioLayerId::RailServices, ShaderFamily::Line, StencilMode::None, 0.0, 0.95)
    });
    out.push(StudioPassSpec {
        params0: [3.8, 3.0, 0.0, 0.0],
        params1: [0.0, 24.0, 0.0, 0.0],
        color_a: [0.0, 0.35, 0.74, 0.98],
        color_c: [0.97, 0.99, 1.0, 0.98],
        ..base_studio_pass(StudioLayerId::Airships, ShaderFamily::Line, StencilMode::None, 0.0, 0.96)
    });
    out.push(StudioPassSpec {
        params0: [4.2, 4.0, 0.0, 0.0],
        params1: [0.0, 18.0, 0.0, 0.0],
        color_a: [0.72, 0.0, 0.45, 0.98],
        color_c: [1.0, 0.96, 0.76, 0.98],
        ..base_studio_pass(StudioLayerId::Teleportation, ShaderFamily::Line, StencilMode::None, 0.0, 0.96)
    });
    out.push(StudioPassSpec {
        params0: [p.coast_width, 0.0, 0.0, 0.0],
        params1: [0.0, 0.0, 1.0, 0.0],
        color_a: p.coast_stroke,
        color_b: p.coast_salt_stroke,
        ..base_studio_pass(StudioLayerId::Coastlines, ShaderFamily::Line, StencilMode::None, 0.0, p.coast_opacity)
    });
    out.push(StudioPassSpec {
        params0: [2.2, 0.0, 0.0, 0.0],
        color_a: p.frame_stroke,
        ..base_studio_pass(StudioLayerId::MapFrame, ShaderFamily::Line, StencilMode::None, 0.0, 0.95)
    });
}

fn push_symbol_pair(
    out: &mut Vec<StudioPassSpec>,
    layer: StudioLayerId,
    min_zoom: f32,
    opacity: f32,
    text: [f32; 4],
    halo: [f32; 4],
) {
    for (is_ocean, clear_aux) in [(true, 1.0_f32), (false, 0.0_f32)] {
        out.push(StudioPassSpec {
            symbol_ocean_pass: Some(is_ocean),
            params1: [0.0, 0.0, 0.0, clear_aux],
            color_a: text,
            color_b: halo,
            ..base_studio_pass(layer, ShaderFamily::Symbol, StencilMode::None, min_zoom, opacity)
        });
    }
}

fn push_structures_and_symbols(out: &mut Vec<StudioPassSpec>, p: &StudioThemePalette) {
    out.push(base_studio_pass(StudioLayerId::CityWalls, ShaderFamily::CityLine, StencilMode::None, 7.0, 1.0));
    out.push(base_studio_pass(StudioLayerId::CityBuildings, ShaderFamily::CityPolygon, StencilMode::None, 9.0, 1.0));
    out.push(base_studio_pass(StudioLayerId::CityDetails, ShaderFamily::CityLine, StencilMode::None, 7.0, 1.0));
    out.push(base_studio_pass(StudioLayerId::CityRailDetails, ShaderFamily::CityLine, StencilMode::None, 7.0, 1.0));

    push_symbol_pair(out, StudioLayerId::MunicipalityLabels, 6.0, 0.92, p.muni_text, p.muni_halo);
    push_symbol_pair(out, StudioLayerId::ProvinceLabels, 4.0, 0.95, p.prov_text, p.prov_halo);
    push_symbol_pair(out, StudioLayerId::NaturalLandmarks, 0.0, 1.0, p.natural_text, p.natural_halo);
    push_symbol_pair(out, StudioLayerId::Volcanoes, 0.0, 1.0, p.volcano_text, p.volcano_halo);
    push_symbol_pair(out, StudioLayerId::WaterfallLabels, 5.5, 1.0, p.waterfall_text, p.waterfall_halo);
    push_symbol_pair(out, StudioLayerId::CountryLabels, 0.0, 1.0, p.country_text, p.country_halo);

    out.push(StudioPassSpec {
        params0: [1.0, 0.0, 0.0, 0.0],
        color_a: [0.55, 0.12, 0.45, 1.0],
        ..base_studio_pass(StudioLayerId::Cells, ShaderFamily::Line, StencilMode::None, 6.0, 0.85)
    });

    push_symbol_pair(out, StudioLayerId::CityLabels, 0.0, 1.0, p.city_text, p.city_halo);
    push_symbol_pair(out, StudioLayerId::CityMicroLabels, 14.0, 1.0, p.city_text, p.city_halo);
    push_symbol_pair(out, StudioLayerId::MinesQuarries, 0.0, 1.0, p.rural_text, p.rural_halo);
    push_symbol_pair(out, StudioLayerId::RuralSites, 0.0, 1.0, p.rural_text, p.rural_halo);
}

fn build_studio_draw_plan(theme: ThemeId) -> Box<[StudioPassSpec]> {
    let p = studio_palette(theme);
    let mut out = Vec::with_capacity(68);
    push_ground_and_overlays(&mut out, p);
    push_terrain_and_hydrology(&mut out, theme, p);
    push_borders_and_roads(&mut out, p);
    push_transit_and_coast(&mut out, p);
    push_structures_and_symbols(&mut out, p);
    out.into_boxed_slice()
}

/// Returns a static zero-allocation slice of the complete 49-layer Studio draw plan for `theme`
/// in exact cartographic draw order (including multi-pass roads, synchronized 3-pass railways,
/// waterfalls, city details, cells, and 2-pass ocean/land SDF symbols).
pub fn studio_draw_plan_ref(theme: ThemeId) -> &'static [StudioPassSpec] {
    static CLEAN_ATLAS: OnceLock<Box<[StudioPassSpec]>> = OnceLock::new();
    static PARCHMENT: OnceLock<Box<[StudioPassSpec]>> = OnceLock::new();
    static HYPSOMETRIC: OnceLock<Box<[StudioPassSpec]>> = OnceLock::new();
    static BIOMES: OnceLock<Box<[StudioPassSpec]>> = OnceLock::new();
    match theme {
        ThemeId::CleanAtlas => CLEAN_ATLAS.get_or_init(|| build_studio_draw_plan(theme)),
        ThemeId::FantasyParchment => PARCHMENT.get_or_init(|| build_studio_draw_plan(theme)),
        ThemeId::HypsometricRelief => HYPSOMETRIC.get_or_init(|| build_studio_draw_plan(theme)),
        ThemeId::BiomesClimate => BIOMES.get_or_init(|| build_studio_draw_plan(theme)),
    }
}
