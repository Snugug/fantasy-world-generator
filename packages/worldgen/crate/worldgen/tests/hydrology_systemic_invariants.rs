//! Comprehensive multi-seed / multi-template automated invariant test suite for Wave 1
//! (Core Rust Hydrology, Confluences, Elevation, Ribbons, Deltas, Braids, Oxbows, Lakes & Waterfalls).

mod hydro_audit;

use fmg_worldgen::core::LandmassTemplate;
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
    for &seed in &[2026u32, 42u32] {
        let state = build_hydro_world(seed, LandmassTemplate::Continents, 32_000);
        let rep = audit_world(&state);
        let label = format!("continents:{seed}@32k");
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
    }
}
