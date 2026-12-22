//! Claims about world settings and settlement defaults that world generation builds from: map
//! sheet turns and widths, transport defaults, the world seed, default walls (design spec
//! docs/superpowers/specs/2026-11-13-webgl-viewport-and-macro-generator-design.md, section 10.3),
//! architectural styles by world tone, subdivision colours, and city shapes stored in quarter
//! metres (city tile design spec, section 1.2). Expected values come from those specs, not from
//! the code. If one fails, fix the code or change the spec first.

use fmg_worldgen::core::{
    compute_quantized_bounds_meters, create_default_generation_params, create_world_meta, derive_subdivision_color_hex,
    encode_meter_polyline, encode_meter_ring, get_format_landscape_ratio, get_styles_for_tone,
    lon_lat_to_mercator_normalized, resolve_style_default_wall_topology, AdministrativeTier, ArchitecturalStyle,
    LandmassTemplate, MapAspectId, MapFormatId, MapOrientation, SettlementScaleBand, SubdivisionTier,
    TransportTechOverrides, WallTopology, WallTopologyOptions, WorldGenerationOverrides, WorldTone,
    ARCHITECTURAL_STYLES, DEFAULT_TRANSPORT_TECH, EARTH_RADIUS_METERS, SUBDIVISION_TINT_COUNT,
};
use fmg_worldgen::core::world_state::template_map_width::default_map_width_km_for_template;
use fmg_worldgen::gen::mesh::{build_mesh, landmass_orientation, relative_sheet_rotation, sheet_spans};

fn params(overrides: WorldGenerationOverrides) -> fmg_worldgen::core::WorldGenerationParams {
    create_default_generation_params(&overrides, EARTH_RADIUS_METERS)
}

// ---- Map sheet

#[test]
fn quarter_turns_of_a_sheet_leave_it_portrait_or_landscape() {
    let cases = [
        (1.0, MapFormatId::Letter, MapOrientation::Portrait, MapAspectId::LetterPortrait),
        (2.0, MapFormatId::R4x3, MapOrientation::Landscape, MapAspectId::R4x3),
        (3.0, MapFormatId::A4, MapOrientation::Portrait, MapAspectId::A4Portrait),
    ];
    for (turns, format, orientation, aspect) in cases {
        let p = params(WorldGenerationOverrides { format_id: Some(format), rotation_quarter_turns: Some(turns), ..Default::default() });
        assert_eq!(p.orientation, Some(orientation), "{turns} turns of {format:?}");
        assert_eq!(p.aspect_preset, Some(aspect), "{turns} turns of {format:?}");
    }
}

#[test]
fn asking_for_a_portrait_sheet_records_one_quarter_turn() {
    let overrides = WorldGenerationOverrides {
        format_id: Some(MapFormatId::A4),
        orientation: Some(MapOrientation::Portrait),
        ..Default::default()
    };
    let meta = create_world_meta(2026.0, &overrides, EARTH_RADIUS_METERS);
    assert_eq!(meta.params.rotation_quarter_turns, Some(1));
    assert_eq!(meta.params.aspect_preset, Some(MapAspectId::A4Portrait));
}

#[test]
fn landmass_orientation_and_relative_rotation_follow_truth_table() {
    let r = get_format_landscape_ratio(MapFormatId::R16x9);

    // Unlocked default (landmass_orientation: None)
    let unlocked_cases = [
        (0.0, MapOrientation::Landscape, 0u8, (r, 1.0)),
        (1.0, MapOrientation::Portrait, 0u8, (1.0, r)),
        (2.0, MapOrientation::Landscape, 2u8, (r, 1.0)),
        (3.0, MapOrientation::Portrait, 2u8, (1.0, r)),
    ];
    for (turns, expected_ori, expected_rot_rel, expected_spans) in unlocked_cases {
        let meta = create_world_meta(
            2026.0,
            &WorldGenerationOverrides {
                format_id: Some(MapFormatId::R16x9),
                rotation_quarter_turns: Some(turns),
                landmass_orientation: None,
                ..Default::default()
            },
            EARTH_RADIUS_METERS,
        );
        assert_eq!(meta.params.landmass_orientation, None);
        let ori = landmass_orientation(&meta);
        assert_eq!(ori, expected_ori, "unlocked turns={turns}");
        assert_eq!(relative_sheet_rotation(&meta), expected_rot_rel, "unlocked turns={turns}");
        assert_eq!(sheet_spans(MapFormatId::R16x9, ori), expected_spans, "unlocked turns={turns}");
    }

    // Locked on Landscape
    for turns in 0..4u8 {
        let meta = create_world_meta(
            2026.0,
            &WorldGenerationOverrides {
                format_id: Some(MapFormatId::R16x9),
                rotation_quarter_turns: Some(turns as f64),
                landmass_orientation: Some(MapOrientation::Landscape),
                ..Default::default()
            },
            EARTH_RADIUS_METERS,
        );
        assert_eq!(meta.params.landmass_orientation, Some(MapOrientation::Landscape));
        let ori = landmass_orientation(&meta);
        assert_eq!(ori, MapOrientation::Landscape, "locked landscape turns={turns}");
        assert_eq!(relative_sheet_rotation(&meta), turns, "locked landscape turns={turns}");
        assert_eq!(sheet_spans(MapFormatId::R16x9, ori), (r, 1.0), "locked landscape turns={turns}");
    }

    // Locked on Portrait
    for (turns, expected_rot_rel) in [(1u8, 0u8), (2, 1), (3, 2), (0, 3)] {
        let meta = create_world_meta(
            2026.0,
            &WorldGenerationOverrides {
                format_id: Some(MapFormatId::R16x9),
                rotation_quarter_turns: Some(turns as f64),
                landmass_orientation: Some(MapOrientation::Portrait),
                ..Default::default()
            },
            EARTH_RADIUS_METERS,
        );
        assert_eq!(meta.params.landmass_orientation, Some(MapOrientation::Portrait));
        let ori = landmass_orientation(&meta);
        assert_eq!(ori, MapOrientation::Portrait, "locked portrait turns={turns}");
        assert_eq!(relative_sheet_rotation(&meta), expected_rot_rel, "locked portrait turns={turns}");
        assert_eq!(sheet_spans(MapFormatId::R16x9, ori), (1.0, r), "locked portrait turns={turns}");
    }
}

#[test]
fn portrait_locked_mesh_preserves_canonical_geometry_and_rotates_lon_lat_by_90_deg() {
    let meta_p = create_world_meta(
        328_923.0,
        &WorldGenerationOverrides {
            target_cell_count: Some(600),
            format_id: Some(MapFormatId::R16x9),
            rotation_quarter_turns: Some(1.0),
            landmass_orientation: Some(MapOrientation::Portrait),
            ..Default::default()
        },
        EARTH_RADIUS_METERS,
    );
    let meta_l = create_world_meta(
        328_923.0,
        &WorldGenerationOverrides {
            target_cell_count: Some(600),
            format_id: Some(MapFormatId::R16x9),
            rotation_quarter_turns: Some(2.0),
            landmass_orientation: Some(MapOrientation::Portrait),
            ..Default::default()
        },
        EARTH_RADIUS_METERS,
    );

    let mesh_p = build_mesh(&meta_p);
    let mesh_l = build_mesh(&meta_l);

    assert_eq!(mesh_p.cell_count, mesh_l.cell_count);
    assert_eq!(mesh_p.vertex_count, mesh_l.vertex_count);
    assert_eq!(mesh_p.canonical_cell_u, mesh_l.canonical_cell_u);
    assert_eq!(mesh_p.canonical_cell_v, mesh_l.canonical_cell_v);
    assert_ne!(mesh_p.cell_lon, mesh_l.cell_lon);
    assert_ne!(mesh_p.cell_lat, mesh_l.cell_lat);

    // Verify 90° CW sheet-space rotation of projected (lon, lat) from turns=1 (rot_rel=0) to turns=2 (rot_rel=1)
    let [nx_p_min, ny_p_south] = lon_lat_to_mercator_normalized(meta_p.bounds.min_lon, meta_p.bounds.min_lat);
    let [nx_p_max, ny_p_north] = lon_lat_to_mercator_normalized(meta_p.bounds.max_lon, meta_p.bounds.max_lat);
    let [nx_l_min, ny_l_south] = lon_lat_to_mercator_normalized(meta_l.bounds.min_lon, meta_l.bounds.min_lat);
    let [nx_l_max, ny_l_north] = lon_lat_to_mercator_normalized(meta_l.bounds.max_lon, meta_l.bounds.max_lat);

    for c in 0..mesh_p.cell_count as usize {
        let [nx_p, ny_p] = lon_lat_to_mercator_normalized(mesh_p.cell_lon[c] as f64, mesh_p.cell_lat[c] as f64);
        let su_p = (nx_p - nx_p_min) / (nx_p_max - nx_p_min);
        let sv_p = (ny_p - ny_p_south) / (ny_p_north - ny_p_south);

        let [nx_l, ny_l] = lon_lat_to_mercator_normalized(mesh_l.cell_lon[c] as f64, mesh_l.cell_lat[c] as f64);
        let su_l = (nx_l - nx_l_min) / (nx_l_max - nx_l_min);
        let sv_l = (ny_l - ny_l_south) / (ny_l_north - ny_l_south);

        assert!(
            (su_l - sv_p).abs() < 1e-4 && (sv_l - (1.0 - su_p)).abs() < 1e-4,
            "cell {c}: expected 90° CW rotation ({su_p:.5}, {sv_p:.5}) -> ({sv_p:.5}, {:.5}), got ({su_l:.5}, {sv_l:.5})",
            1.0 - su_p
        );
    }
}

#[test]
fn every_template_gets_its_own_default_width_and_an_asked_width_wins() {
    for &template in LandmassTemplate::ALL {
        let p = params(WorldGenerationOverrides { template: Some(template), ..Default::default() });
        assert_eq!(p.map_width_km, Some(default_map_width_km_for_template(template)), "{template:?}");
    }
    let asked = WorldGenerationOverrides { template: Some(LandmassTemplate::Atoll), map_width_km: Some(2400.0), ..Default::default() };
    assert_eq!(params(asked).map_width_km, Some(2400.0));
}

#[test]
fn map_width_km_always_sets_the_long_edge_in_landscape_and_portrait() {
    let land = params(WorldGenerationOverrides {
        aspect_preset: Some(MapAspectId::R16x9),
        map_width_km: Some(2800.0),
        ..Default::default()
    }).bounds;
    let port = params(WorldGenerationOverrides {
        aspect_preset: Some(MapAspectId::R9x16),
        map_width_km: Some(2800.0),
        ..Default::default()
    }).bounds;
    let [lx0, ly0] = lon_lat_to_mercator_normalized(land.min_lon, land.max_lat);
    let [lx1, ly1] = lon_lat_to_mercator_normalized(land.max_lon, land.min_lat);
    let [px0, py0] = lon_lat_to_mercator_normalized(port.min_lon, port.max_lat);
    let [px1, py1] = lon_lat_to_mercator_normalized(port.max_lon, port.min_lat);
    assert!(((py1 - py0) - (lx1 - lx0)).abs() < 1e-3, "portrait height must match landscape width");
    assert!(((px1 - px0) - (ly1 - ly0)).abs() < 1e-3, "portrait width must match landscape height");
}

// ---- Generation parameters

#[test]
fn turning_off_one_transport_technology_leaves_the_others_at_their_defaults() {
    let rail_off = TransportTechOverrides { rail: Some(false), ..Default::default() };
    let p = params(WorldGenerationOverrides { transport_tech: Some(rail_off), ..Default::default() });
    let mut expected = DEFAULT_TRANSPORT_TECH;
    expected.rail = false;
    assert_eq!(p.transport_tech, expected);
}

#[test]
fn a_negative_world_seed_is_stored_as_its_unsigned_32_bit_value() {
    let meta = create_world_meta(-1.0, &WorldGenerationOverrides::default(), EARTH_RADIUS_METERS);
    assert_eq!(meta.world_seed, 0xffff_ffff);
}

// ---- Default walls

fn walls(style: ArchitecturalStyle, band: SettlementScaleBand, tier: Option<AdministrativeTier>) -> WallTopology {
    resolve_style_default_wall_topology(style, band, WallTopologyOptions { administrative_tier: tier, inequality: None, has_bluffs: None })
}

#[test]
fn a_village_of_any_style_has_no_walls() {
    for &style in ARCHITECTURAL_STYLES {
        assert_eq!(walls(style, SettlementScaleBand::Village, None), WallTopology::Unwalled, "{style:?}");
    }
}

#[test]
fn an_unwalled_style_capital_metropolis_still_has_no_walls() {
    use ArchitecturalStyle as S;
    for style in [S::Maya, S::Polynesian, S::HillsideBurrow, S::SylvanCanopy, S::NagaAmphibious] {
        let w = walls(style, SettlementScaleBand::Metropolis, Some(AdministrativeTier::Capital));
        assert_eq!(w, WallTopology::Unwalled, "{style:?}");
    }
}

#[test]
fn only_a_nomadic_capital_city_walls_its_core() {
    use SettlementScaleBand as B;
    assert_eq!(walls(ArchitecturalStyle::Nomadic, B::Town, None), WallTopology::Unwalled);
    assert_eq!(walls(ArchitecturalStyle::Nomadic, B::City, Some(AdministrativeTier::None)), WallTopology::Unwalled);
    assert_eq!(walls(ArchitecturalStyle::Nomadic, B::City, Some(AdministrativeTier::Capital)), WallTopology::WardWalls);
}

#[test]
fn a_town_that_is_no_seat_is_unwalled_and_the_same_town_as_a_local_seat_is_walled() {
    let town = SettlementScaleBand::Town;
    assert_eq!(walls(ArchitecturalStyle::GrecoRoman, town, Some(AdministrativeTier::None)), WallTopology::Unwalled);
    assert_ne!(walls(ArchitecturalStyle::GrecoRoman, town, Some(AdministrativeTier::Municipal)), WallTopology::Unwalled);
}

// ---- Styles by world tone

#[test]
fn a_world_tone_offers_its_own_set_of_architectural_styles() {
    use ArchitecturalStyle as S;
    assert_eq!(get_styles_for_tone(WorldTone::Historical).len(), 18);
    assert_eq!(get_styles_for_tone(WorldTone::HighFantasy).len(), 27);
    let low = get_styles_for_tone(WorldTone::LowFantasy);
    assert_eq!(low.len(), 23);
    assert!(!low.contains(&S::ClockworkAutomaton) && !low.contains(&S::InsectoidHive));
    assert!(low.contains(&S::SubterraneanHold) && low.contains(&S::SylvanCanopy));
}

// ---- Subdivision colours

#[test]
fn a_country_s_provinces_get_distinct_tints_and_the_first_municipality_tint_matches_the_first_province() {
    let tints = |tier| (0..SUBDIVISION_TINT_COUNT).map(|t| derive_subdivision_color_hex(1.0, t as f64, tier)).collect::<Vec<_>>();
    let provinces = tints(SubdivisionTier::Province);
    let municipalities = tints(SubdivisionTier::Municipality);
    for hex in provinces.iter().chain(&municipalities) {
        assert!(hex.len() == 7 && hex.starts_with('#') && hex[1..].chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()), "{hex}");
    }
    let distinct: std::collections::HashSet<_> = provinces.iter().collect();
    assert_eq!(distinct.len(), SUBDIVISION_TINT_COUNT as usize);
    assert_eq!(provinces[0], municipalities[0]);
}

// ---- City shapes stored as quarter-metre integers

#[test]
fn points_on_the_quarter_metre_grid_are_stored_as_whole_quarter_metres() {
    let stored = encode_meter_polyline(&[[0.0, 0.0], [50.25, -20.5]]);
    assert_eq!(stored.to_vec(), vec![0, 0, 201, -82]);
}

#[test]
fn the_bounds_of_a_stored_ring_are_its_smallest_and_largest_metres_on_each_axis() {
    let square = [[-100.0, -100.0], [100.0, -100.0], [100.0, 100.0], [-100.0, 100.0]];
    assert_eq!(compute_quantized_bounds_meters(&encode_meter_ring(&square)), [-100.0, -100.0, 100.0, 100.0]);
}
