//! Verifies that world generation, tile bundle compilation, and settlement synthesis produce
//! byte-identical output across repeated runs and across Rayon thread counts (1 vs 4 threads).

use fmg_worldgen::core::LandmassTemplate;
use fmg_worldgen::jsb;
use fmg_worldgen::pipeline::{GenerateWorldParams, LoadedWorld};

struct WorldArtifact {
    world_jsb: Vec<u8>,
    tiles: Vec<Vec<u8>>,
    first_city_jsb: Option<Vec<u8>>,
}

fn build_in_pool(threads: usize, params_jsb: &[u8]) -> WorldArtifact {
    let pool = rayon::ThreadPoolBuilder::new()
        .num_threads(threads)
        .build()
        .expect("build rayon thread pool");
    pool.install(|| {
        let mut loaded = LoadedWorld::generate_jsb(params_jsb, &mut |_, _| {})
            .expect("generate world");
        let world_jsb = loaded.to_jsb().expect("encode world JSB");
        let tiles = [(2, 1, 1), (2, 2, 1)]
            .into_iter()
            .map(|(z, x, y)| loaded.compile_tile_bundle(z, x, y))
            .collect();
        let first_city_jsb = (!loaded.state.settlements.is_empty()).then(|| {
            loaded
                .synthesize_settlement_geometry_jsb(0)
                .expect("synthesize first settlement")
        });
        WorldArtifact { world_jsb, tiles, first_city_jsb }
    })
}

fn assert_identical_across_threads(template: LandmassTemplate, seed: u32, cells: u32) {
    let params = GenerateWorldParams {
        world_seed: seed,
        target_cell_count: Some(cells),
        template: Some(template),
        ..Default::default()
    };
    let params_jsb = jsb::to_bytes(&params).expect("encode params");
    let single = build_in_pool(1, &params_jsb);
    let multi_a = build_in_pool(4, &params_jsb);
    let multi_b = build_in_pool(4, &params_jsb);

    assert_eq!(single.world_jsb, multi_a.world_jsb, "{template:?}: 1-thread vs 4-thread world JSB diverged");
    assert_eq!(multi_a.world_jsb, multi_b.world_jsb, "{template:?}: repeated 4-thread world JSB diverged");
    assert_eq!(single.tiles, multi_a.tiles, "{template:?}: 1-thread vs 4-thread tile bundles diverged");
    assert_eq!(multi_a.tiles, multi_b.tiles, "{template:?}: repeated 4-thread tile bundles diverged");
    assert_eq!(single.first_city_jsb, multi_a.first_city_jsb, "{template:?}: 1-thread vs 4-thread city JSB diverged");
    assert_eq!(multi_a.first_city_jsb, multi_b.first_city_jsb, "{template:?}: repeated 4-thread city JSB diverged");
}

#[test]
fn continents_is_byte_identical_across_thread_counts_and_runs() {
    assert_identical_across_threads(LandmassTemplate::Continents, 2026, 8_000);
}

#[test]
fn archipelago_is_byte_identical_across_thread_counts_and_runs() {
    assert_identical_across_threads(LandmassTemplate::Archipelago, 42, 4_000);
}
