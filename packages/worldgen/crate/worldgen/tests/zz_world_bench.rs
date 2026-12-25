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
