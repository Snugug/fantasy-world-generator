//! Wave 4B (with Wave 5A and Wave 6C) invariants on the 32k Continents worlds: land, rail, sea and
//! river routes, every settlement's banks, bridges, rail approaches, farmland and walls, and every
//! watermill's millrace.

mod transport_common;
mod wave4b;

use fmg_worldgen::core::{CityStreetTier, LandmassTemplate, RouteMedium, WorldState};
use fmg_worldgen::gen::city::site_context::build_city_site_context::build_city_site_context;
use fmg_worldgen::gen::city::site_context::get_world_water_index::CityCaches;
use fmg_worldgen::gen::city::synthesize_city::synthesize_settlement_geometry;
use transport_common::build_full_world;
use fmg_worldgen::pipeline::rescale_world_state_jsb;
use wave4b::{audit_rail_water, audit_wave4b_32k, Wave4bStats};

/// Prints the world's river, bridge, rail-corridor, estuary, spring and sprawl counts, and for
/// seed 2026 the named settlements' figures.
fn print_summary(state: &WorldState, seed: u32) {
    let caches = CityCaches::new();
    let (mut total_br, mut total_rail_c, mut single_bank_n, mut spring_n, mut sprawl_n) = (0usize, 0usize, 0usize, 0usize, 0usize);
    for sett in &state.settlements {
        let ctx = build_city_site_context(state, sett, &caches);
        let geom = synthesize_settlement_geometry(state, sett, &caches);
        total_br += geom.streets.iter().filter(|s| s.tier == CityStreetTier::Bridge && s.rail_bridge != Some(true)).count();
        total_rail_c += ctx.deflected_rail_corridors.len();
        if ctx.is_single_bank_estuary() { single_bank_n += 1; }
        if ctx.spring_sanctuary.is_some() { spring_n += 1; }
        sprawl_n += geom.wards.iter().filter(|w| w.name == "Outer Sprawl").count();
    }
    let ocean_rv = state.rivers.iter().filter(|rv| rv.mouth_waterbody_id == 0).count();
    let trib_rv = state.rivers.iter().filter(|rv| rv.mouth_waterbody_id == -1).count();
    let lake_rv = state.rivers.iter().filter(|rv| rv.mouth_waterbody_id > 0).count();
    let river_routes = state.routes.iter().filter(|rt| rt.medium == RouteMedium::River).count();
    let wf_n = state.waterfalls.as_ref().map_or(0, |w| w.len());
    println!(
        "  [seed={seed} summary] rivers={}(ocean={ocean_rv},trib={trib_rv},lake={lake_rv}) riverRoutes={river_routes} wf={wf_n} urbanRoadBridges={total_br} railCorrs={total_rail_c} singleBank={single_bank_n} springs={spring_n} outerSprawlWards={sprawl_n}",
        state.rivers.len()
    );
    if seed == 2026 {
        for target_name in [
            "Siermonne", "Ancon", "Ingen", "Rens", "Besant", "Valeon", "Oslar", "Kassalsunebu", "Halberstock",
        ] {
            if let Some(sett) = state.settlements.iter().find(|s| s.name == target_name) {
                let ctx = build_city_site_context(state, sett, &caches);
                let geom = synthesize_settlement_geometry(state, sett, &caches);
                let br = geom.streets.iter().filter(|s| s.tier == CityStreetTier::Bridge && s.rail_bridge != Some(true)).count();
                let sprawl_w = geom.wards.iter().filter(|w| w.name == "Outer Sprawl").count();
                println!(
                    "  [seed=2026 named] {} (#{}, {:.2}N,{:.2}E, elev={:.1}m): bridges={} walls={} railCorrs={} singleBank={} spring={} sprawlWards={}",
                    sett.name, sett.id, sett.lat, sett.lon, state.cells.elevation_meters[sett.cell_id as usize],
                    br, geom.walls.len(), ctx.deflected_rail_corridors.len(), ctx.is_single_bank_estuary(),
                    ctx.spring_sanctuary.is_some(), sprawl_w
                );
            }
        }
    }
}

/// Settlement, route-shape and ArtificialLake / millrace invariants.
fn check_settlements_and_routes(st: &Wave4bStats, seed: u32, failures: &mut Vec<String>) {
    if !st.two_bank_zero_bridge_cities.is_empty() {
        failures.push(format!("seed={seed}: two-bank cities with 0 bridges: {:?}", st.two_bank_zero_bridge_cities));
    }
    if !st.disconnected_urban_bridges.is_empty() {
        failures.push(format!("seed={seed}: disconnected urban bridges (> 18 m from street vertex): {:?}", st.disconnected_urban_bridges));
    }
    if !st.same_bank_wet_rail_approaches.is_empty() {
        failures.push(format!("seed={seed}: same-bank city rail approaches dipping into river water: {:?}", st.same_bank_wet_rail_approaches));
    }
    if !st.narrow_creek_river_routes.is_empty() {
        failures.push(format!("seed={seed}: commercial river trade routes on < 20 m headwater creeks: {:?}", st.narrow_creek_river_routes));
    }
    if !st.outer_sprawl_inside_walls.is_empty() {
        failures.push(format!("seed={seed}: Outer Sprawl wards inside city walls: {:?}", st.outer_sprawl_inside_walls));
    }
    if !st.spring_wall_rail_overlaps.is_empty() {
        failures.push(format!("seed={seed}: spring pools overlapping walls or rail corridors: {:?}", st.spring_wall_rail_overlaps));
    }
    if !st.single_bank_unrecentered.is_empty() {
        failures.push(format!("seed={seed}: genuine SingleBank estuary cities not recentered inland: {:?}", st.single_bank_unrecentered));
    }
    if !st.oblique_bank_detours.is_empty() {
        failures.push(format!("seed={seed}: oblique land road crossings with > 250 m bank-parallel detours: {:?}", st.oblique_bank_detours));
    }
    if !st.quarry_pits_disconnected.is_empty() {
        failures.push(format!("seed={seed}: disconnected quarry-pits: {:?}", st.quarry_pits_disconnected));
    }
    if !st.lake_crossing_land_routes.is_empty() {
        failures.push(format!("seed={seed}: land routes crossing lakes: {:?}", st.lake_crossing_land_routes));
    }
    if !st.folded_or_vspike_routes.is_empty() {
        failures.push(format!("seed={seed}: folded/V-spike routes: {:?}", st.folded_or_vspike_routes));
    }
    if !st.river_to_sea_gaps_gt_25m.is_empty() {
        failures.push(format!("seed={seed}: river-to-sea gaps > 25 m: {:?}", st.river_to_sea_gaps_gt_25m));
    }
    if st.sea_route_kinks_gt_40 > 0 {
        failures.push(format!("seed={seed}: sea route offshore kinks > 40 deg = {}", st.sea_route_kinks_gt_40));
    }
    if !st.sea_or_mouth_self_crossings.is_empty() {
        failures.push(format!("seed={seed}: self-crossing Sea/River routes: {:?}", st.sea_or_mouth_self_crossings));
    }
    if !st.offshore_hairpins_gt_95.is_empty() {
        failures.push(format!("seed={seed}: offshore > 95 deg hairpins on Sea/River routes: {:?}", st.offshore_hairpins_gt_95));
    }
    if !st.streets_in_art_lake.is_empty() {
        failures.push(format!("seed={seed}: streets intersecting ArtificialLake: {:?}", st.streets_in_art_lake));
    }
    if !st.art_lake_moat_overlaps.is_empty() {
        failures.push(format!("seed={seed}: ArtificialLake overlapping Moat: {:?}", st.art_lake_moat_overlaps));
    }
    if !st.unbridged_rail_spurs.is_empty() {
        failures.push(format!("seed={seed}: unbridged rail-spurs over water: {:?}", st.unbridged_rail_spurs));
    }
    if !st.millrace_arm_defects.is_empty() {
        failures.push(format!("seed={seed}: watermill millrace arm defects: {:?}", st.millrace_arm_defects));
    }
}

/// Wave 6C invariants: highway handoffs, rail hydrography, farmland, far-bank bridges, trail
/// crossings, walls, and rail bridge spans.
fn check_wave6c(st: &Wave4bStats, state: &WorldState, seed: u32, failures: &mut Vec<String>) {
    if !st.highway_handoff_gaps.is_empty() {
        failures.push(format!("seed={seed}: highway handoff gaps > 12 m: {:?}", st.highway_handoff_gaps));
    }
    if !st.unbridged_rail_river_crossings.is_empty() {
        failures.push(format!("seed={seed}: unbridged rail river crossings: {:?}", st.unbridged_rail_river_crossings));
    }
    if !st.rail_longitudinal_or_ocean_intrusions.is_empty() {
        failures.push(format!(
            "seed={seed}: rail longitudinal/ocean intrusions: {:?}",
            st.rail_longitudinal_or_ocean_intrusions
        ));
    }
    if !st.rail_off_farmland_trenches.is_empty() {
        failures.push(format!("seed={seed}: rail-OFF farmland trenches/building overlaps: {:?}", st.rail_off_farmland_trenches));
    }
    if !st.dead_end_far_bank_bridges.is_empty() {
        failures.push(format!("seed={seed}: dead-end far-bank urban bridges: {:?}", st.dead_end_far_bank_bridges));
    }
    if !st.unbridged_trail_crossings.is_empty() {
        failures.push(format!("seed={seed}: unbridged land/trail river crossings >= 10 m: {:?}", st.unbridged_trail_crossings));
    }
    if !st.coastal_unwalled_capitals.is_empty() {
        failures.push(format!("seed={seed}: walled-style capitals with 0 walls: {:?}", st.coastal_unwalled_capitals));
    }
    if st.total_rail_bridge_spans == 0 && state.routes.iter().any(|r| r.medium == RouteMedium::Rail) {
        failures.push(format!("seed={seed}: expected non-zero Route.bridge_spans on macro Rail routes"));
    }
}

#[test]
fn wave4b_32k_invariants() {
    let mut failures: Vec<String> = Vec::new();
    for seed in [2026u32, 42u32] {
        let state = build_full_world(seed, LandmassTemplate::Continents, 32_000);
        let st = audit_wave4b_32k(&state);
        println!("=== Wave 4B 32k seed={seed} ===\n  {st:#?}");
        print_summary(&state, seed);
        check_settlements_and_routes(&st, seed, &mut failures);
        check_wave6c(&st, &state, seed, &mut failures);
    }
    assert!(failures.is_empty(), "Wave 4B 32k invariant failures:\n  {}", failures.join("\n  "));
}

/// A world resized by its owner is given new towns and new railways. Those railways keep to the
/// same rule as a new world's: no track over the sea or a lake.
#[test]
fn a_resized_worlds_railways_run_over_no_sea_or_lake() {
    let made = fmg_worldgen::jsb::to_bytes(&build_full_world(2026, LandmassTemplate::Continents, 32_000)).unwrap();
    let state: WorldState = fmg_worldgen::jsb::from_bytes(&rescale_world_state_jsb(&made, 6_000.0).unwrap()).unwrap();
    let st = audit_rail_water(&state);
    assert!(st.rail_longitudinal_or_ocean_intrusions.is_empty(), "{:#?}", st.rail_longitudinal_or_ocean_intrusions);
}

/// Track in open water is moved to the nearest dry ground within reach, and the search is skipped
/// where the map says the water has no shore that near. That answer must never hide dry ground.
#[test]
fn water_with_no_shore_within_reach_has_no_dry_land_within_that_reach() {
    let state = build_full_world(2026, LandmassTemplate::Continents, 32_000);
    let dry = fmg_worldgen::gen::polities::rendered_dry_land_index::get_rendered_dry_land_index(&state);
    let b = &state.meta.bounds;
    let reach = [0.02, 0.02];
    let (mut open_water, mut dry_found) = (0usize, Vec::new());
    for iy in 0..120 {
        for ix in 0..160 {
            let p = [
                b.min_lon + (ix as f64 + 0.5) / 160.0 * (b.max_lon - b.min_lon),
                b.min_lat + (iy as f64 + 0.5) / 120.0 * (b.max_lat - b.min_lat),
            ];
            if !dry.in_water_with_no_shore_within(p, reach) {
                continue;
            }
            open_water += 1;
            let steps = (-4..=4).map(|k| k as f64 / 4.0);
            let around = steps.clone().flat_map(|fx| steps.clone().map(move |fy| [p[0] + fx * reach[0], p[1] + fy * reach[1]]));
            dry_found.extend(around.filter(|q| dry.is_dry_land(q[0], q[1])));
        }
    }
    assert!(open_water > 100, "the sample should reach open water: {open_water}");
    assert!(dry_found.is_empty(), "dry land within reach of water said to have no shore near: {dry_found:?}");
    let on_land = state.settlements.iter().filter(|s| dry.in_water_with_no_shore_within([s.lon, s.lat], reach)).count();
    assert_eq!(on_land, 0, "a settlement's site is not open water");
}
