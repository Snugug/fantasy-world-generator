//! Comprehensive multi-seed / multi-template automated invariant test suite for Wave 2A:
//! - WS-5: Thalweg river trade routes, gap-free/kink-free sea stitching, hydro-indexed world highways & bridges
//! - WS-6: Urban bank topology, planned <= 300 m bridges, zero dry bridges, partial-polygon river parity,
//!         moats, canals, ArtificialLake, coastal harbors, civic springs & peri-urban haul lanes
//! - WS-7: Canonical waterfront Watermills, Saltworks, Tanneries, connected millraces & road-setback rural sites

mod transport_common;
mod wave2a;

use fmg_worldgen::core::LandmassTemplate;
use transport_common::build_full_world;
use wave2a::ws5::{audit_ws5, Ws5Stats};
use wave2a::ws6::{audit_ws6, Ws6Stats};
use wave2a::ws7::{audit_ws7, Ws7Stats};

/// WS-5 strict invariants.
fn check_ws5(ws5: &Ws5Stats, check_zero: &mut impl FnMut(usize, &str)) {
    check_zero(ws5.river_island_hits, "river trade route vertices inside islands");
    check_zero(ws5.dup_mouth_pts, "duplicate consecutive vertices on river trade routes");
    check_zero(ws5.waterfall_hits, "land routes inside waterfall exclusion zone");
    check_zero(ws5.oversized_world_bridges, "world bridge spans > 320 m");
    check_zero(ws5.unbridged_wide_crossings, "unbridged wide river crossings on land routes");
    check_zero(ws5.longitudinal_water_runs, "longitudinal submerged land route runs");
    check_zero(ws5.sea_or_mouth_self_crossings, "self-crossing Sea or River-to-Sea routes");
    check_zero(ws5.offshore_hairpins_gt_95, "offshore > 95 deg hairpins on Sea or River-to-Sea routes");
}

/// WS-6 strict invariants.
fn check_ws6(ws6: &Ws6Stats, check_zero: &mut impl FnMut(usize, &str)) {
    check_zero(ws6.oversized_bridges, "urban bridges > 315 m");
    check_zero(ws6.dry_bridges, "dry bank-parallel urban bridges");
    check_zero(ws6.colliding_bridges, "X-colliding urban/rail bridges");
    check_zero(ws6.buildings_in_river, "urban buildings inside rendered rivers");
    check_zero(ws6.single_bank_opposite_violations, "stranded opposite-bank buildings on single-bank estuary");
    check_zero(ws6.orphan_far_bank_harbors, "orphaned far-bank coastal harbors");
    check_zero(ws6.floating_bastions, "floating detached wall bastions/towers");
    check_zero(ws6.dead_end_2pt_canals, "dead-end 2-point urban canal stubs");
    check_zero(ws6.spring_building_overlaps, "buildings overlapping spring sanctuary pools");
}

/// WS-7 strict invariants.
fn check_ws7(ws7: &Ws7Stats, check_zero: &mut impl FnMut(usize, &str)) {
    check_zero(ws7.submerged_sites, "submerged rural sites");
    check_zero(ws7.highway_bisected_sites, "highway-bisected rural site cores");
    check_zero(ws7.false_on_river, "bogus site_context.on_river flags");
    check_zero(ws7.watermills_flipped, "flipped watermills");
    check_zero(ws7.watermills_bad_width, "watermills on flat wide trunks > 115 m");
    check_zero(ws7.watermills_bad_biome, "sawmills outside forested biomes");
    check_zero(ws7.watermills_submerged_geom, "submerged watermill buildings");
    check_zero(ws7.saltworks_bad_shore, "saltworks off ocean/SaltwaterLake shore");
    check_zero(ws7.saltworks_canal_bldg_overlap, "saltworks canal-building overlaps");
    check_zero(ws7.tanneries_bad_river, "tanneries off real riverbanks");
    check_zero(ws7.tanneries_flipped, "flipped tanneries");
    check_zero(ws7.empty_ground_sites, "rural sites with empty ground_areas");
    check_zero(ws7.empty_building_sites, "rural sites with empty buildings");
}

#[test]
fn wave2a_multi_seed_multi_template_invariants() {
    let cases = [
        (2026u32, LandmassTemplate::Continents, 8000u32),
        (42u32, LandmassTemplate::Continents, 8000u32),
        (7u32, LandmassTemplate::Pangea, 6000u32),
        (2026u32, LandmassTemplate::Archipelago, 6000u32),
        (42u32, LandmassTemplate::Shattered, 6000u32),
        (7u32, LandmassTemplate::Mediterranean, 6000u32),
    ];

    let mut total_moat_realized = 0usize;
    let mut total_art_lake_realized = 0usize;
    let mut total_world_bridges = 0usize;
    let mut all_spring_dists: Vec<f64> = Vec::new();
    let mut failures: Vec<String> = Vec::new();

    for (seed, tmpl, cells) in cases {
        let label = format!("seed={seed} tmpl={tmpl:?}");
        let state = build_full_world(seed, tmpl, cells);
        let ws5 = audit_ws5(&state);
        let ws6 = audit_ws6(&state, 24);
        let ws7 = audit_ws7(&state);

        total_moat_realized += ws6.moat_realized;
        total_art_lake_realized += ws6.artificial_lake_realized;
        total_world_bridges += ws5.total_bridge_spans;
        all_spring_dists.extend_from_slice(&ws6.spring_dists_m);

        println!("{label}\n  WS-5: {ws5:?}\n  WS-6: {ws6:?}\n  WS-7: {ws7:?}");

        let mut check_zero = |val: usize, desc: &str| {
            if val != 0 {
                failures.push(format!("{label}: {desc} = {val}"));
            }
        };
        check_ws5(&ws5, &mut check_zero);
        check_ws6(&ws6, &mut check_zero);
        check_ws7(&ws7, &mut check_zero);
    }

    assert!(total_world_bridges > 0, "expected world/rural Route.bridge_spans to be populated");
    assert!(total_moat_realized > 0, "expected river-integrated moats to be realized");
    assert!(total_art_lake_realized > 0, "expected ArtificialLake features to be realized");
    if all_spring_dists.len() >= 3 {
        let min_d = all_spring_dists.iter().copied().fold(f64::INFINITY, f64::min);
        let max_d = all_spring_dists.iter().copied().fold(0.0_f64, f64::max);
        assert!(
            max_d - min_d > 80.0,
            "spring sanctuary distances must vary organically, got [{min_d:.1}, {max_d:.1}]"
        );
    }
    assert!(failures.is_empty(), "Invariant failures:\n  {}", failures.join("\n  "));
}
