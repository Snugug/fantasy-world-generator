//! Local bench: native wall time of each generation stage and a hash of the finished world's JSB
//! bytes, per world. The hash is the byte-identity gate for speed work: an optimisation must leave
//! it unchanged for every world.
//!
//! With `PROF=<path>` it also samples CPU stacks into `<path>.raw` (see `zz_world_bench_prof`).
//!
//!   WORLDS=old-world:portrait:11,mediterranean:landscape:424242 \
//!   cargo test --release --offline -p fmg-worldgen --test zz_world_bench -- --ignored --nocapture
mod zz_world_bench_prof;

use fmg_worldgen::core::{LandmassTemplate, MapOrientation};
use fmg_worldgen::jsb;
use fmg_worldgen::pipeline::{generate_world, GenerateWorldParams};
use std::time::Instant;

const STAGES: [&str; 6] = ["mesh", "topology", "climate-hydrology", "biomes", "settlements-polities", "routes-economies"];
const DEFAULT_WORLDS: &str = "old-world:landscape:2026,old-world:portrait:2026,mediterranean:landscape:424242,mediterranean:portrait:424242";

fn fnv1a(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf2_9ce4_8422_2325, |h, b| (h ^ u64::from(*b)).wrapping_mul(0x0000_0100_0000_01b3))
}

fn params(template: &str, orientation: &str, seed: u32) -> GenerateWorldParams {
    let portrait = orientation == "portrait";
    let o = if portrait { MapOrientation::Portrait } else { MapOrientation::Landscape };
    GenerateWorldParams {
        world_seed: seed,
        template: Some(LandmassTemplate::from_js(template).expect("template id")),
        orientation: Some(o),
        landmass_orientation: Some(o),
        rotation_quarter_turns: Some(if portrait { 1.0 } else { 0.0 }),
        ..Default::default()
    }
}

#[test]
#[ignore]
fn world_bench() {
    let worlds = std::env::var("WORLDS").unwrap_or_else(|_| DEFAULT_WORLDS.to_string());
    let prof = std::env::var("PROF").ok();
    if prof.is_some() {
        zz_world_bench_prof::start(500);
    }
    for spec in worlds.split(',') {
        let mut it = spec.split(':');
        let (template, orientation) = (it.next().unwrap(), it.next().unwrap());
        let seed: u32 = it.next().unwrap().parse().unwrap();
        let total = Instant::now();
        let mut start = Instant::now();
        let mut out = Vec::new();
        let world = generate_world(&params(template, orientation, seed), &mut |i, done| {
            if done {
                out.push(format!("{}={}", STAGES[i], start.elapsed().as_millis()));
            } else {
                start = Instant::now();
            }
        });
        let ms = total.elapsed().as_millis();
        let hash = fnv1a(&jsb::to_bytes(&world).expect("encode"));
        println!(
            "WORLD {spec} hash={hash:016x} total={ms} settlements={} routes={} {}",
            world.settlements.len(),
            world.routes.len(),
            out.join(" ")
        );
    }
    if let Some(path) = prof {
        zz_world_bench_prof::finish(&path);
    }
}

/// Milliseconds `run` takes, pushed to `out` under `name`.
fn timed<T>(out: &mut Vec<String>, name: &str, run: impl FnOnce() -> T) -> T {
    let t = Instant::now();
    let v = run();
    out.push(format!("{name}={:.1}", t.elapsed().as_secs_f64() * 1000.0));
    v
}

/// What happens between the last generation stage and the first frame, step by step: the world's
/// JSB for the page, its summaries, the tile caches and the upload-once GPU tables.
#[test]
#[ignore]
fn handoff_bench() {
    use fmg_worldgen::bakeoff_tiles::{GlyphMetricsTable, SliceTileCache};
    use fmg_worldgen::bakeoff_world_gpu::{WorldGpuLabels, WorldGpuScene, WorldTerrainGpuTables};
    use fmg_worldgen::loaded_world::LoadedWorld;
    use fmg_worldgen::terrain_tile::{pre_triangulate_rivers, preproject_river_lines, TerrainTileCache};
    use fmg_worldgen::vector_tile::StaticVectorTileCache;
    let worlds = std::env::var("WORLDS").unwrap_or_else(|_| DEFAULT_WORLDS.to_string());
    let prof = std::env::var("PROF").ok();
    if prof.is_some() {
        zz_world_bench_prof::start(500);
        zz_world_bench_prof::pause();
    }
    for spec in worlds.split(',') {
        let mut it = spec.split(':');
        let (template, orientation) = (it.next().unwrap(), it.next().unwrap());
        let seed: u32 = it.next().unwrap().parse().unwrap();
        let state = generate_world(&params(template, orientation, seed), &mut |_, _| {});
        if prof.is_some() {
            zz_world_bench_prof::resume(500);
        }
        let mut o = Vec::new();
        drop(timed(&mut o, "clone", || state.clone()));
        timed(&mut o, "terrain_cache", || TerrainTileCache::build(&state));
        timed(&mut o, "static_vector", || StaticVectorTileCache::build(&state));
        timed(&mut o, "pre_tri_rivers", || pre_triangulate_rivers(&state));
        timed(&mut o, "river_lines", || preproject_river_lines(&state));
        let mut world = LoadedWorld::from_state(state);
        let light = timed(&mut o, "light_jsb", || world.encode_world_light_jsb().expect("light"));
        timed(&mut o, "ensure_tile_caches", || world.ensure_tile_caches());
        let cache = timed(&mut o, "slice_cache", || SliceTileCache::build(&mut world));
        let atlas = GlyphMetricsTable::ascii_default();
        timed(&mut o, "gpu_terrain", || WorldTerrainGpuTables::build(&world));
        timed(&mut o, "gpu_scene", || WorldGpuScene::build(&world, &cache));
        timed(&mut o, "gpu_labels", || WorldGpuLabels::build(&world, &cache, &atlas));
        timed(&mut o, "natural", || world.natural_landmarks_jsb().expect("natural"));
        timed(&mut o, "polity_geo", || world.polity_geo_jsb().expect("polity"));
        timed(&mut o, "territory_geo", || world.territory_geography_jsb().expect("territory"));
        zz_world_bench_prof::pause();
        println!("HANDOFF {spec} light_bytes={} {}", light.len(), o.join(" "));
    }
    if let Some(path) = prof {
        zz_world_bench_prof::finish(&path);
    }
}
