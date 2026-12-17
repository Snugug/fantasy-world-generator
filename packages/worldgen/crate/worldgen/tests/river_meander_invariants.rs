//! Multi-seed, multi-template geomorphic meander invariant regression suite (#67).
//!
//! Directly measures:
//! 1. High-frequency curvature roughness & consecutive curvature sign-flip rate
//! 2. Local & global heading-reversal (inflection) density per reach length
//! 3. Bend half-wavelength relative to channel width `W` and vertex spacing `ds`
//! 4. Bend amplitude-to-width & anti-sawtooth geometry
//! 5. Anti-periodic-sine-wave irregularity (CV of bend half-wavelengths & turn excursions)
//! 6. Sinuosity bounds by slope regime (steep upland/canyon vs. gentle lowland floodplain)
//!
//! Designed so uncontrolled high-frequency squiggles, periodic sine waves, OR straight CAD
//! segments immediately fail CI.

mod meander;

use fmg_worldgen::core::LandmassTemplate;
use fmg_worldgen::gen::world::recompute_world_climate::rescale_world_state;
use meander::audit::audit_meander_geometry;
use meander::build_world;

#[test]
fn test_meander_invariants_continents_32k_and_16k_seed_2026_and_42() {
    for &cells in &[16_000u32, 32_000u32] {
        for &seed in &[2026u32, 42u32] {
            let mut state = build_world(seed, LandmassTemplate::Continents, cells);
            audit_meander_geometry(&format!("continents:{seed}@{}k", cells / 1000), &state);
            if cells == 32_000 && seed == 2026 {
                rescale_world_state(&mut state, 3200.0);
                audit_meander_geometry("continents:2026@32k->rescale(3200)", &state);
            }
        }
    }
}

#[test]
fn test_meander_invariants_all_five_templates_multi_seed() {
    let templates = [
        LandmassTemplate::Continents,
        LandmassTemplate::Pangea,
        LandmassTemplate::Archipelago,
        LandmassTemplate::Shattered,
        LandmassTemplate::Mediterranean,
    ];
    let seeds = [2026u32, 42u32, 7u32];
    for tpl in templates {
        for &seed in &seeds {
            let state = build_world(seed, tpl, 8_000);
            audit_meander_geometry(&format!("{tpl:?}:{seed}@8k"), &state);
        }
    }
}
