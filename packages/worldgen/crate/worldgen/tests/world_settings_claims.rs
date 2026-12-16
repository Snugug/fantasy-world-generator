//! Claims about world settings and settlement defaults that world generation builds from: map
//! sheet turns and widths, transport defaults, the world seed, default walls (design spec
//! docs/superpowers/specs/2026-11-13-webgl-viewport-and-macro-generator-design.md, section 10.3),
//! architectural styles by world tone, subdivision colours, and city shapes stored in quarter
//! metres (city tile design spec, section 1.2). Expected values come from those specs, not from
//! the code. If one fails, fix the code or change the spec first.

use fmg_worldgen::core::{
    compute_quantized_bounds_meters, create_default_generation_params, create_world_meta, derive_subdivision_color_hex,
    encode_meter_polyline, encode_meter_ring, get_styles_for_tone, resolve_style_default_wall_topology,
    AdministrativeTier, ArchitecturalStyle, LandmassTemplate, MapAspectId, MapFormatId, MapOrientation,
    SettlementScaleBand, SubdivisionTier, TransportTechOverrides, WallTopology, WallTopologyOptions,
    WorldGenerationOverrides, WorldTone, ARCHITECTURAL_STYLES, DEFAULT_TRANSPORT_TECH, EARTH_RADIUS_METERS,
    SUBDIVISION_TINT_COUNT,
};
use fmg_worldgen::core::world_state::template_map_width::default_map_width_km_for_template;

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
fn every_template_gets_its_own_default_width_and_an_asked_width_wins() {
    for &template in LandmassTemplate::ALL {
        let p = params(WorldGenerationOverrides { template: Some(template), ..Default::default() });
        assert_eq!(p.map_width_km, Some(default_map_width_km_for_template(template)), "{template:?}");
    }
    let asked = WorldGenerationOverrides { template: Some(LandmassTemplate::Atoll), map_width_km: Some(2400.0), ..Default::default() };
    assert_eq!(params(asked).map_width_km, Some(2400.0));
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
