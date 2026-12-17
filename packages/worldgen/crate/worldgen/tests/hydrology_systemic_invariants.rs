//! Comprehensive multi-seed / multi-template automated invariant test suite for Wave 1
//! (Core Rust Hydrology, Confluences, Elevation, Ribbons, Deltas, Braids, Oxbows, Lakes & Waterfalls).

mod hydro_audit;

use fmg_worldgen::core::{LandmassTemplate, WorldGenerationOverrides};
use fmg_worldgen::gen::biomes::generate_biomes;
use fmg_worldgen::gen::hydrology::generate_climate_and_hydrology::generate_climate_and_hydrology;
use fmg_worldgen::gen::polities::generate_settlements_and_polities::generate_settlements_and_polities;
use fmg_worldgen::gen::topology::generate_topology::generate_topology;
use fmg_worldgen::gen::world::remap_world_geometry::initial_world_state;
use hydro_audit::report::{assert_core_invariants, print_report};
use hydro_audit::{audit_world, build_hydro_world};

#[test]
fn test_continents_seed_2026_and_42_full_resolution() {
    for &seed in &[2026u32, 42u32] {
        let state = build_hydro_world(seed, LandmassTemplate::Continents, 16_000);
        let rep = audit_world(&state);
        let label = format!("continents:{seed}@16k");
        print_report(&label, &state, &rep);
        assert_core_invariants(&label, &rep);
        assert!(rep.oxbow_count >= 2, "{label}: expected >= 2 detached oxbows, got {}", rep.oxbow_count);
        assert!(rep.lake_count >= 1, "{label}: expected >= 1 geomorphic lake, got {}", rep.lake_count);
        assert!(rep.wf_kinds.len() >= 2, "{label}: expected >= 2 waterfall kinds, got {:?}", rep.wf_kinds);
    }
}

#[test]
fn test_all_five_templates_multi_seed_invariants() {
    let templates = [
        LandmassTemplate::Continents,
        LandmassTemplate::Pangea,
        LandmassTemplate::Archipelago,
        LandmassTemplate::Shattered,
        LandmassTemplate::Mediterranean,
    ];
    let seeds = [2026u32, 42u32, 7u32];
    let mut reports = Vec::new();
    for tpl in templates {
        for &seed in &seeds {
            let state = build_hydro_world(seed, tpl, 8_000);
            let rep = audit_world(&state);
            let label = format!("{tpl:?}:{seed}@8k");
            print_report(&label, &state, &rep);
            reports.push((label, rep));
        }
    }
    for (label, rep) in &reports {
        assert_core_invariants(label, rep);
    }
}

#[test]
fn test_continents_32k_seed_2026_and_42_wave4a_invariants() {
    use std::time::Instant;
    for &seed in &[2026u32, 42u32] {
        let overrides = WorldGenerationOverrides {
            target_cell_count: Some(32_000),
            template: Some(LandmassTemplate::Continents),
            ..Default::default()
        };
        let mut state = initial_world_state(seed as f64, &overrides);
        generate_topology(&mut state);
        let t0 = Instant::now();
        generate_climate_and_hydrology(&mut state);
        let hydro_ms = t0.elapsed().as_secs_f64() * 1000.0;
        generate_biomes(&mut state);
        generate_settlements_and_polities(&mut state);

        let rep = audit_world(&state);
        let label = format!("continents:{seed}@32k (hydro={hydro_ms:.1}ms)");
        print_report(&label, &state, &rep);
        assert_core_invariants(&label, &rep);
        assert!(rep.braid_zone_count >= 1, "{label}: expected >= 1 braided river zone, got {}", rep.braid_zone_count);
        assert!(rep.ria_count >= 1, "{label}: expected >= 1 Ria mouth, got {}", rep.ria_count);
        assert!(rep.delta_count >= 1, "{label}: expected >= 1 Delta mouth, got {}", rep.delta_count);
        assert!(
            rep.delta_mouths_per_delta.iter().copied().max().unwrap_or(0) >= 3,
            "{label}: expected genuine multi-arm delta (>= 3 coastal mouths), got {:?}",
            rep.delta_mouths_per_delta
        );
        assert!(
            rep.delta_fan_spreads_deg.iter().copied().fold(0.0_f64, f64::max) >= 35.0,
            "{label}: expected authentic multi-lobe delta fan spread (>= 35°), got {:?}",
            rep.delta_fan_spreads_deg
        );
        assert!(rep.oxbow_count >= 2, "{label}: expected >= 2 detached oxbows, got {}", rep.oxbow_count);
        assert!(rep.lake_count >= 1, "{label}: expected >= 1 geomorphic lake, got {}", rep.lake_count);
        assert!(rep.wf_kinds.len() >= 2, "{label}: expected >= 2 waterfall kinds, got {:?}", rep.wf_kinds);
        assert!(
            hydro_ms < 1500.0,
            "{label}: climate-hydrology took {hydro_ms:.1} ms (>= 1500 ms performance budget!)"
        );
    }
}
