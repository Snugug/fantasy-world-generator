//! Claims about the analytical volcano relief the terrain tiles draw: the shape of each volcano
//! kind (rim, crater, caldera, dome, graben) and its size in kilometres, from volcanology, not
//! from the code.

use fmg_worldgen::core::terrain_surface::volcanic_relief::{
    build_volcano_relief_field, build_volcano_relief_field_from_parts, evaluate_volcanic_relief_at_canonical,
    evaluate_volcanic_relief_at_lon_lat, CanonicalCellUv, VolcanoReliefField,
};
use fmg_worldgen::core::terrain_surface::volcanic_relief_profiles::{sample_volcano_spec_canonical, VolcanoReliefSpec};
use fmg_worldgen::core::world_state::template_map_width::default_map_width_km_for_template;
use fmg_worldgen::core::{
    compute_world_bounds, get_format_landscape_ratio, lon_lat_to_mercator_normalized, AspectParam, ClimateBandId,
    GeoBounds, LandmassTemplate, MapAspectId, MapFormatId, MapOrientation, Volcano, VolcanoActivity, VolcanoKind,
    VolcanoTectonicSetting, WorldBoundsOptions, WorldGenerationOverrides,
};
use fmg_worldgen::gen::world::remap_world_geometry::initial_world_state;

const KINDS: [VolcanoKind; 4] = [VolcanoKind::Stratovolcano, VolcanoKind::Caldera, VolcanoKind::Shield, VolcanoKind::RiftFissure];

fn bounds_for(map_width_km: f64) -> GeoBounds {
    compute_world_bounds(WorldBoundsOptions {
        aspect: Some(AspectParam::Id(MapAspectId::R16x9)),
        map_width_km: Some(map_width_km),
        climate_band: Some(ClimateBandId::Temperate),
        center_lon: None,
        center_lat: None,
        planet_radius_meters: None,
    })
}

fn centre(b: &GeoBounds) -> (f64, f64) {
    ((b.min_lon + b.max_lon) * 0.5, (b.min_lat + b.max_lat) * 0.5)
}

fn default_setting(kind: VolcanoKind) -> VolcanoTectonicSetting {
    match kind {
        VolcanoKind::Shield => VolcanoTectonicSetting::Hotspot,
        VolcanoKind::RiftFissure => VolcanoTectonicSetting::Rift,
        _ => VolcanoTectonicSetting::SubductionArc,
    }
}

fn volcano(id: u32, kind: VolcanoKind, setting: VolcanoTectonicSetting, (lon, lat): (f64, f64)) -> Volcano {
    Volcano {
        id,
        name: format!("Test {id}"),
        cell_id: 0,
        lon,
        lat,
        kind,
        activity: VolcanoActivity::Active,
        tectonic_setting: setting,
        elevation_meters: 1200.0,
        plate_id: 1,
    }
}

fn field_of(v: Volcano, template: LandmassTemplate, b: &GeoBounds) -> VolcanoReliefField {
    let aspect_ratio = get_format_landscape_ratio(MapFormatId::R16x9);
    build_volcano_relief_field_from_parts(&[v], 2026, template, aspect_ratio, 0, b, CanonicalCellUv {
        u: None, v: None,
    })
}

/// The relief of one volcano of `kind` at the middle of a 6400 km continents map.
fn spec_of(id: u32, kind: VolcanoKind) -> VolcanoReliefSpec {
    let b = bounds_for(6400.0);
    field_of(volcano(id, kind, default_setting(kind), centre(&b)), LandmassTemplate::Continents, &b).specs[0].clone()
}

/// Relief at polar offset (`r_frac` of `radius`, angle `ang`) in the spec's own rotated, squashed frame.
fn at(spec: &VolcanoReliefSpec, radius: f64, r_frac: f64, ang: f64) -> f64 {
    let rx = ang.cos() * radius * r_frac;
    let ry = ang.sin() * radius * r_frac * spec.aspect;
    let cx = spec.cx + rx * spec.cos_rot - ry * spec.sin_rot;
    let cy = spec.cy + rx * spec.sin_rot + ry * spec.cos_rot;
    sample_volcano_spec_canonical(spec, cx, cy)
}

fn ring(n: usize) -> impl Iterator<Item = f64> {
    (0..n).map(move |a| a as f64 / n as f64 * std::f64::consts::TAU)
}

#[test]
fn every_kind_stays_non_negative_everywhere_and_vanishes_at_its_outer_radius() {
    for kind in KINDS {
        let spec = spec_of(7, kind);
        let mut peak = 0.0_f64;
        for i in 0..=40 {
            let r = spec.outer_radius * 1.15 * i as f64 / 40.0;
            for ang in ring(16) {
                let h = sample_volcano_spec_canonical(&spec, spec.cx + ang.cos() * r, spec.cy + ang.sin() * r);
                assert!(h >= 0.0, "{kind:?} at r={r}: {h}");
                if r >= spec.outer_radius {
                    assert_eq!(h, 0.0, "{kind:?} beyond its outer radius");
                }
                peak = peak.max(h);
            }
        }
        assert!(peak > 380.0, "{kind:?} peak {peak}");
    }
}

#[test]
fn volcano_sizes_are_earth_realistic_in_kilometres_on_every_map_size() {
    let ratio = get_format_landscape_ratio(MapFormatId::R16x9);
    use VolcanoKind as K;
    use VolcanoTectonicSetting as S;
    // kind, setting, (base diameter km), (crater / caldera / trench diameter km); NaN = not bounded.
    let cases = [
        (K::Stratovolcano, S::SubductionArc, (14.0, 32.0), (1.2, 3.1)),
        (K::Caldera, S::SubductionArc, (f64::NAN, f64::NAN), (5.0, 11.0)),
        (K::Caldera, S::Hotspot, (f64::NAN, f64::NAN), (16.0, 32.0)),
        (K::Shield, S::Hotspot, (34.0, 76.0), (2.6, 5.8)),
        (K::RiftFissure, S::Rift, (22.0, 46.0), (0.9, 2.2)),
    ];
    for template in [
        LandmassTemplate::Pangea,
        LandmassTemplate::Continents,
        LandmassTemplate::Shattered,
        LandmassTemplate::Volcano,
    ] {
        let w_km = default_map_width_km_for_template(template);
        let h_km = w_km / ratio;
        let b = bounds_for(w_km);
        for (i, (kind, setting, base, inner)) in cases.iter().enumerate() {
            let spec = &field_of(volcano(i as u32 + 1, *kind, *setting, centre(&b)), template, &b).specs[0];
            let base_km = spec.base_radius * 2.0 * h_km;
            let inner_km = spec.inner_radius * 2.0 * h_km;
            assert!(base.0.is_nan() || (base.0..=base.1).contains(&base_km), "{template:?} {kind:?} base {base_km} km");
            assert!((inner.0..=inner.1).contains(&inner_km), "{template:?} {kind:?} inner {inner_km} km");
        }
    }
}

#[test]
fn a_stratovolcano_has_a_steep_rim_above_its_sunken_crater_and_barrancos_on_its_flanks() {
    let spec = spec_of(3, VolcanoKind::Stratovolcano);
    let centre_h = sample_volcano_spec_canonical(&spec, spec.cx, spec.cy);
    let rim = ring(48).map(|a| at(&spec, spec.inner_radius, 1.02, a)).fold(0.0, f64::max);
    let flank: Vec<f64> = ring(48).map(|a| at(&spec, spec.base_radius, 0.45, a)).collect();
    let flank_spread = flank.iter().cloned().fold(f64::MIN, f64::max) - flank.iter().cloned().fold(f64::MAX, f64::min);
    assert!(rim > 750.0, "rim {rim}");
    assert!(rim - centre_h > 180.0, "rim {rim} over crater {centre_h}");
    assert!(flank_spread > 60.0, "flank spread {flank_spread}");
}

#[test]
fn a_caldera_has_a_high_scalloped_rim_around_a_deeply_collapsed_basin() {
    let spec = spec_of(5, VolcanoKind::Caldera);
    let rim = ring(36).map(|a| at(&spec, spec.inner_radius, 1.02, a)).fold(0.0, f64::max);
    let floor = ring(36).map(|a| at(&spec, spec.inner_radius, 0.58, a)).fold(f64::MAX, f64::min);
    assert!(rim > 600.0, "rim {rim}");
    assert!(rim - floor > 420.0, "rim {rim} over floor {floor}");
}

#[test]
fn a_shield_volcano_is_a_broad_dome_with_a_collapsed_summit_pit() {
    let spec = spec_of(9, VolcanoKind::Shield);
    let centre_h = sample_volcano_spec_canonical(&spec, spec.cx, spec.cy);
    let rim_h = at(&spec, spec.inner_radius, 1.06, 0.0);
    let outer_h = at(&spec, spec.base_radius, 0.65, 0.0);
    assert!(rim_h > 600.0, "rim {rim_h}");
    assert!(rim_h - centre_h > 160.0, "rim {rim_h} over pit {centre_h}");
    assert!(outer_h > 140.0, "outer flank {outer_h}");
}

#[test]
fn a_rift_fissure_has_raised_ramparts_either_side_of_a_sunken_graben() {
    let spec = spec_of(11, VolcanoKind::RiftFissure);
    let trench = sample_volcano_spec_canonical(&spec, spec.cx, spec.cy);
    let off = spec.inner_radius * 1.08;
    let rim1 = sample_volcano_spec_canonical(&spec, spec.cx - off * spec.sin_rot, spec.cy + off * spec.cos_rot);
    let rim2 = sample_volcano_spec_canonical(&spec, spec.cx + off * spec.sin_rot, spec.cy - off * spec.cos_rot);
    assert!(rim1.min(rim2) > 360.0, "ramparts {rim1}, {rim2}");
    assert!(rim1.min(rim2) - trench > 120.0, "ramparts over trench {trench}");
}

#[test]
fn relief_looked_up_by_longitude_and_latitude_matches_the_map_position() {
    let b = bounds_for(6400.0);
    let (lon, lat) = centre(&b);
    let field = field_of(volcano(1, VolcanoKind::Caldera, VolcanoTectonicSetting::SubductionArc, (lon, lat)), LandmassTemplate::Continents, &b);
    let spec = &field.specs[0];
    let by_lon_lat = evaluate_volcanic_relief_at_lon_lat(&field, lon, lat);
    let by_canon = evaluate_volcanic_relief_at_canonical(&field, spec.cx, spec.cy);
    assert!((by_lon_lat - by_canon).abs() < 1e-4, "{by_lon_lat} vs {by_canon}");
}

#[test]
fn portrait_volcanoes_remain_circular_aligned_and_earth_realistic_in_native_and_locked_frames() {
    let r = get_format_landscape_ratio(MapFormatId::R16x9);
    // Test both native portrait (turns=1, rot_rel=0) and locked portrait rotated 90° onto landscape (turns=2, rot_rel=1)
    for (turns, locked_ori, label) in [
        (1.0, None, "native portrait (rot_rel=0)"),
        (2.0, Some(MapOrientation::Portrait), "locked portrait on landscape (rot_rel=1)"),
    ] {
        for template in [
        LandmassTemplate::Pangea,
        LandmassTemplate::Continents,
        LandmassTemplate::Shattered,
        LandmassTemplate::Volcano,
    ] {
            let mut state = initial_world_state(
                2026.0,
                &WorldGenerationOverrides {
                    target_cell_count: Some(600),
                    template: Some(template),
                    format_id: Some(MapFormatId::R16x9),
                    rotation_quarter_turns: Some(turns),
                    landmass_orientation: locked_ori,
                    ..Default::default()
                },
            );
            let center_cell = (state.mesh.cell_count as usize) / 2;
            let v_lon = state.mesh.cell_lon[center_cell] as f64;
            let v_lat = state.mesh.cell_lat[center_cell] as f64;
            let mut v = volcano(1, VolcanoKind::Stratovolcano, VolcanoTectonicSetting::SubductionArc, (v_lon, v_lat));
            v.cell_id = center_cell as u32;
            state.volcanoes = vec![v];

            let field = build_volcano_relief_field(&state);
            let spec = &field.specs[0];

            // 1. Lon/lat lookup matches canonical center (no 90° rotation mismatch)
            let by_lon_lat = evaluate_volcanic_relief_at_lon_lat(&field, v_lon, v_lat);
            let by_canon = evaluate_volcanic_relief_at_canonical(&field, spec.cx, spec.cy);
            assert!(
                (by_lon_lat - by_canon).abs() < 1e-3 && by_canon > 350.0,
                "{label} {template:?}: lon/lat={by_lon_lat} vs canon={by_canon}"
            );

            // 2. Circularity in Mercator coordinates (EW span == NS span, ratio ≈ 1.0, not r^2 = 3.16)
            let [nx_min, ny_south] = lon_lat_to_mercator_normalized(spec.min_lon, spec.min_lat);
            let [nx_max, ny_north] = lon_lat_to_mercator_normalized(spec.max_lon, spec.max_lat);
            let dx_merc = (nx_max - nx_min).abs();
            let dy_merc = (ny_north - ny_south).abs();
            let ratio_merc = dx_merc / dy_merc;
            assert!(
                (0.98..=1.02).contains(&ratio_merc),
                "{label} {template:?}: volcano bounding box not circular in Mercator: dx/dy={ratio_merc:.4}"
            );

            // 3. Earth-realistic stratovolcano diameter in kilometres (14..32 km base, 1.2..3.1 km crater)
            let w_km = default_map_width_km_for_template(template);
            let h_km = w_km * r; // portrait native height = w_km / (1/r)
            let base_km = spec.base_radius * 2.0 * h_km;
            let inner_km = spec.inner_radius * 2.0 * h_km;
            assert!(
                (14.0..=32.0).contains(&base_km),
                "{label} {template:?}: base diameter {base_km:.2} km outside [14, 32]"
            );
            assert!(
                (1.2..=3.1).contains(&inner_km),
                "{label} {template:?}: inner crater {inner_km:.2} km outside [1.2, 3.1]"
            );
        }
    }
}

#[test]
fn volcanic_relief_matches_canonical_center_under_all_flips_and_rotations() {
    for (turns, locked_ori, flip_h, flip_v) in [
        (0.0, Some(MapOrientation::Landscape), true, false),
        (0.0, Some(MapOrientation::Landscape), false, true),
        (1.0, Some(MapOrientation::Landscape), true, false),
        (1.0, Some(MapOrientation::Landscape), false, true),
        (2.0, Some(MapOrientation::Portrait), true, true),
        (3.0, Some(MapOrientation::Portrait), true, false),
    ] {
        let mut state = initial_world_state(
            2026.0,
            &WorldGenerationOverrides {
                target_cell_count: Some(600),
                template: Some(LandmassTemplate::Continents),
                format_id: Some(MapFormatId::R16x9),
                rotation_quarter_turns: Some(turns),
                landmass_orientation: locked_ori,
                flip_horizontal: Some(flip_h),
                flip_vertical: Some(flip_v),
                ..Default::default()
            },
        );
        let cell = (state.mesh.cell_count as usize) / 3;
        let v_lon = state.mesh.cell_lon[cell] as f64;
        let v_lat = state.mesh.cell_lat[cell] as f64;
        let mut v = volcano(1, VolcanoKind::Stratovolcano, VolcanoTectonicSetting::SubductionArc, (v_lon, v_lat));
        v.cell_id = cell as u32;
        state.volcanoes = vec![v];

        let field = build_volcano_relief_field(&state);
        let spec = &field.specs[0];
        let by_lon_lat = evaluate_volcanic_relief_at_lon_lat(&field, v_lon, v_lat);
        let by_canon = evaluate_volcanic_relief_at_canonical(&field, spec.cx, spec.cy);
        assert!(
            (by_lon_lat - by_canon).abs() < 1e-3 && by_canon > 350.0,
            "turns={turns} flip=({flip_h},{flip_v}): lon/lat={by_lon_lat} vs canon={by_canon}"
        );
    }
}
