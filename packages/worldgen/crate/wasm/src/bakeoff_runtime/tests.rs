//! Unit tests for `bakeoff_runtime` (std140 uniform layouts, camera & RTC matrices, zero-alloc
//! slot resolution, static draw plan, and `FxHashMap` LRU cache pinning).

use std::mem::{offset_of, size_of};

use super::*;

fn mul_mat4_vec2(m: &[f32; 16], x: f32, y: f32) -> [f32; 4] {
    [
        m[0] * x + m[4] * y + m[12],
        m[1] * x + m[5] * y + m[13],
        m[2] * x + m[6] * y + m[14],
        m[3] * x + m[7] * y + m[15],
    ]
}

#[test]
fn frame_uniforms_exact_128_byte_std140_layout() {
    assert_eq!(size_of::<FrameUniforms>(), 128);
    assert_eq!(offset_of!(FrameUniforms, viewport_size), 0);
    assert_eq!(offset_of!(FrameUniforms, zoom), 8);
    assert_eq!(offset_of!(FrameUniforms, pixel_ratio), 12);
    assert_eq!(offset_of!(FrameUniforms, sun_dir), 16);
    assert_eq!(offset_of!(FrameUniforms, px_per_meter), 24);
    assert_eq!(offset_of!(FrameUniforms, _pad_time), 28);
    assert_eq!(offset_of!(FrameUniforms, theme_mode), 32);
    assert_eq!(offset_of!(FrameUniforms, _pad0), 36);
    assert_eq!(offset_of!(FrameUniforms, grain_strength), 40);
    assert_eq!(offset_of!(FrameUniforms, vignette_strength), 44);
    assert_eq!(offset_of!(FrameUniforms, ocean_bg_color), 48);
    assert_eq!(offset_of!(FrameUniforms, ocean_color), 64);
    assert_eq!(offset_of!(FrameUniforms, lake_color), 80);
    assert_eq!(offset_of!(FrameUniforms, salt_lake_color), 96);
    assert_eq!(offset_of!(FrameUniforms, shallow_tint), 112);
}

#[test]
fn tile_draw_uniforms_exact_192_byte_std140_layout() {
    assert_eq!(size_of::<TileDrawUniforms>(), 192);
    assert_eq!(offset_of!(TileDrawUniforms, tile_matrix), 0);
    assert_eq!(offset_of!(TileDrawUniforms, tile_coord), 64);
    assert_eq!(offset_of!(TileDrawUniforms, params0), 80);
    assert_eq!(offset_of!(TileDrawUniforms, params1), 96);
    assert_eq!(offset_of!(TileDrawUniforms, color_a), 112);
    assert_eq!(offset_of!(TileDrawUniforms, color_b), 128);
    assert_eq!(offset_of!(TileDrawUniforms, color_c), 144);
    assert_eq!(offset_of!(TileDrawUniforms, extra), 160);
    assert_eq!(offset_of!(TileDrawUniforms, _pad1), 176);
}

#[test]
fn webgl2_matrix_maps_unit_tile_to_top_down_ndc() {
    let cam = CameraState {
        center_lon: 0.0,
        center_lat: 0.0,
        zoom: 0.0,
        width_px: 512.0,
        height_px: 512.0,
        dpr: 1.0,
        planet_radius_m: 6_371_008.8,
    };
    let m = cam.tile_matrix_webgl2(TileKey::new(0, 0, 0));
    let tl = mul_mat4_vec2(&m, 0.0, 0.0);
    let br = mul_mat4_vec2(&m, 4096.0, 4096.0);
    assert!((tl[0] - (-1.0)).abs() < 1e-6 && (tl[1] - 1.0).abs() < 1e-6 && tl[2].abs() < 1e-6);
    assert!((br[0] - 1.0).abs() < 1e-6 && (br[1] - (-1.0)).abs() < 1e-6 && br[2].abs() < 1e-6);
}

#[test]
fn webgl2_matrix_and_rtc_matrix_match_camera_formula() {
    let cam = CameraState {
        center_lon: 12.5,
        center_lat: 37.25,
        zoom: 5.4,
        width_px: 1280.0,
        height_px: 720.0,
        dpr: 2.0,
        planet_radius_m: 6_371_008.8,
    };
    let coord = TileKey::new(5, 17, 12);
    let m = cam.tile_matrix_webgl2(coord);
    let rtc_gl = chunk_rtc_matrix_webgl2(&cam, 17.0 / 32.0, 12.0 / 32.0, 1.0 / (32.0 * 4096.0));
    for i in 0..16 {
        assert!((m[i] - rtc_gl[i]).abs() < 1e-6);
    }

    let bounds = visible_world_bounds_nx_ny(&cam);
    let [cx, cy] = lon_lat_to_mercator(cam.center_lon, cam.center_lat);
    assert!(bounds[0] < cx && cx < bounds[2]);
    assert!(bounds[1] < cy && cy < bounds[3]);
    assert!(bounds[0] >= 0.0 && bounds[2] <= 1.0 && bounds[1] >= 0.0 && bounds[3] <= 1.0);
}

#[test]
fn resolve_slots_falls_back_to_a_cached_ancestor_for_missing_tiles() {
    let cam = CameraState {
        center_lon: 0.0,
        center_lat: 0.0,
        zoom: 2.0,
        width_px: 512.0,
        height_px: 512.0,
        dpr: 1.0,
        planet_radius_m: 6_371_008.8,
    };
    let root = TileKey::new(0, 0, 0);
    let mut slots = Vec::new();
    let mut missing = Vec::new();
    resolve_slots_into(&cam, &|k| k == root, 4, &mut slots, &mut missing);
    assert!(!missing.is_empty() && !slots.is_empty());
    assert!(missing.iter().all(|k| k.z == 2));
    assert!(slots.iter().all(|s| s.data == root && s.view.z == 2));
}

#[test]
fn lru_tile_cache_evicts_lru_and_pins_z_le_5_by_default() {
    assert_eq!(DEFAULT_PIN_MAX_ZOOM, 5);
    assert!(should_pin_zoom(5));
    assert!(!should_pin_zoom(6));

    let mut cache = LruTileCache::new(2);
    let pinned_z5 = TileKey::new(5, 0, 0);
    let unpinned_a = TileKey::new(6, 1, 0);
    let unpinned_b = TileKey::new(6, 2, 0);

    assert!(cache.insert_default_pinned(pinned_z5, 10u32).is_empty());
    assert!(cache.insert_default_pinned(unpinned_a, 20u32).is_empty());
    let evicted = cache.insert_default_pinned(unpinned_b, 30u32);
    assert_eq!(evicted, vec![(unpinned_a, 20)]);
    assert!(cache.contains(pinned_z5) && cache.contains(unpinned_b) && !cache.contains(unpinned_a));
}

#[test]
fn studio_draw_plan_covers_all_49_layers_and_4_themes() {
    use fmg_worldgen::bakeoff_world_gpu::StudioLayerId;

    assert_eq!(ThemeId::from_style_str("clean-atlas"), ThemeId::CleanAtlas);
    assert_eq!(ThemeId::from_style_str("fantasy-parchment"), ThemeId::FantasyParchment);
    assert_eq!(ThemeId::from_style_str("hypsometric-relief"), ThemeId::HypsometricRelief);
    assert_eq!(ThemeId::from_style_str("biomes-climate"), ThemeId::BiomesClimate);

    for theme in ThemeId::ALL {
        let plan_a = studio_draw_plan_ref(theme);
        let plan_b = studio_draw_plan_ref(theme);
        assert!(std::ptr::eq(plan_a.as_ptr(), plan_b.as_ptr()));
        for layer in StudioLayerId::ALL {
            assert!(
                plan_a.iter().any(|p| p.layer == layer),
                "{theme:?} studio draw plan missing {layer:?}"
            );
        }
        let expected_post = if theme == ThemeId::FantasyParchment {
            PostProcessKind::ParchmentGrain
        } else {
            PostProcessKind::CoastalShelf
        };
        assert_eq!(post_process_for_theme(theme), expected_post);
    }
}

#[test]
fn default_visibility_masks_match_studio_themes() {
    use fmg_worldgen::bakeoff_world_gpu::StudioLayerId;

    let ca = default_visibility_mask(ThemeId::CleanAtlas);
    let fp = default_visibility_mask(ThemeId::FantasyParchment);
    let hr = default_visibility_mask(ThemeId::HypsometricRelief);
    let bc = default_visibility_mask(ThemeId::BiomesClimate);

    assert_ne!(ca & StudioLayerId::Polities.bit(), 0);
    assert_ne!(ca & StudioLayerId::Rails.bit(), 0);
    assert_ne!(ca & StudioLayerId::CityRailDetails.bit(), 0);
    assert_eq!(ca & StudioLayerId::HypsometricTint.bit(), 0);
    assert_eq!(ca & StudioLayerId::Biomes.bit(), 0);

    assert_ne!(fp & StudioLayerId::Polities.bit(), 0);
    assert_eq!(fp & StudioLayerId::Rails.bit(), 0);
    assert_eq!(fp & StudioLayerId::CityRailDetails.bit(), 0);

    assert_ne!(hr & StudioLayerId::HypsometricTint.bit(), 0);
    assert_eq!(hr & StudioLayerId::Polities.bit(), 0);
    assert_eq!(hr & StudioLayerId::Borders.bit(), 0);
    assert_eq!(hr & StudioLayerId::Routes.bit(), 0);

    assert_ne!(bc & StudioLayerId::Biomes.bit(), 0);
    assert_ne!(bc & StudioLayerId::Routes.bit(), 0);
    assert_eq!(bc & StudioLayerId::Polities.bit(), 0);
    assert_eq!(bc & StudioLayerId::Borders.bit(), 0);

    for hidden in [
        StudioLayerId::Provinces,
        StudioLayerId::Municipalities,
        StudioLayerId::Religions,
        StudioLayerId::Languages,
        StudioLayerId::Cultures,
        StudioLayerId::LandUse,
        StudioLayerId::SeismicZones,
        StudioLayerId::ProvinceBorders,
        StudioLayerId::MunicipalityBorders,
        StudioLayerId::FaultLines,
        StudioLayerId::RailServices,
        StudioLayerId::Airships,
        StudioLayerId::Teleportation,
        StudioLayerId::Cells,
    ] {
        for mask in [ca, fp, hr, bc] {
            assert_eq!(mask & hidden.bit(), 0, "{hidden:?} should default hidden");
        }
    }
}

#[test]
fn routes_and_rails_have_no_zoom_dead_zone_and_routes_are_two_pass_everywhere() {
    use fmg_worldgen::bakeoff_world_gpu::StudioLayerId;

    let plan = studio_draw_plan_ref(ThemeId::CleanAtlas);
    for z in [3.0, 6.9995, 7.0, 14.0] {
        let route_passes: Vec<f32> = plan
            .iter()
            .filter(|p| p.layer == StudioLayerId::Routes && p.visible_at_zoom(z))
            .map(|p| p.road_pass)
            .collect();
        assert_eq!(route_passes, vec![1.0, 2.0], "Routes must draw 2-pass [1.0, 2.0] at z={z}");
    }

    for (z, expected) in [(3.0, vec![0.0]), (6.9995, vec![0.0]), (7.0, vec![4.0, 5.0, 6.0]), (14.0, vec![4.0, 5.0, 6.0])] {
        let rail_passes: Vec<f32> = plan
            .iter()
            .filter(|p| p.layer == StudioLayerId::Rails && p.visible_at_zoom(z))
            .map(|p| p.road_pass)
            .collect();
        assert_eq!(rail_passes, expected, "Rails zoom handoff mismatch at z={z}");
    }

    let muni_passes: Vec<_> = plan
        .iter()
        .filter(|p| p.layer == StudioLayerId::MunicipalityLabels)
        .collect();
    assert_eq!(muni_passes.len(), 2);
    assert!(muni_passes.iter().all(|p| !p.visible_at_zoom(5.79) && p.visible_at_zoom(5.8)));
}

#[test]
fn all_themes_provide_high_contrast_cased_route_palettes() {
    use fmg_worldgen::bakeoff_world_gpu::StudioLayerId;

    let rel_lum = |c: [f32; 4]| -> f32 {
        let lin = |v: f32| if v <= 0.03928 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) };
        0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2])
    };
    let contrast = |a: [f32; 4], b: [f32; 4]| -> f32 {
        let (la, lb) = (rel_lum(a), rel_lum(b));
        (la.max(lb) + 0.05) / (la.min(lb) + 0.05)
    };

    for theme in ThemeId::ALL {
        let plan = studio_draw_plan_ref(theme);
        let route_passes: Vec<_> = plan.iter().filter(|p| p.layer == StudioLayerId::Routes).collect();
        assert_eq!(route_passes.len(), 2, "{theme:?} routes must have 2 passes");
        for pass in route_passes {
            assert!(pass.opacity >= 0.92, "{theme:?} route opacity must stay crisp: {}", pass.opacity);
            assert!(pass.color_a[3] >= 0.95, "{theme:?} route ink alpha too low");
            assert!(pass.color_c[3] >= 0.90, "{theme:?} route casing alpha too low");
            let cr = contrast(pass.color_a, pass.color_c);
            assert!(cr >= 8.0, "{theme:?} route ink-to-casing contrast too low: {cr:.2}:1");
        }
    }
}
