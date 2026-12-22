//! Local-only (not committed): native wall time of each generation stage, per world.
//! cargo test --release --offline -p fmg-worldgen --test zz_stage_time -- --ignored --nocapture
use fmg_worldgen::core::{LandmassTemplate as T};
use fmg_worldgen::pipeline::{generate_world, GenerateWorldParams};
use std::time::Instant;

fn params(seed: u32, template: T) -> GenerateWorldParams {
    GenerateWorldParams {
        world_seed: seed, target_cell_count: None, template: Some(template), aspect_preset: None,
        format_id: None, orientation: None, landmass_orientation: None, rotation_quarter_turns: None, map_width_km: None,
        climate_band: None, temperature_offset_c: None, bounds: None, polity_count: None,
        settlement_count: None, world_tone: None, transport_tech: None, sea_level_offset_meters: None,
        rainfall_multiplier: None,
    }
}

#[test]
#[ignore]
fn stage_time() {
    let names = ["mesh", "topology", "climate-hydrology", "biomes", "settlements-polities", "routes-economies"];
    for (id, seed, t) in [("mediterranean-424242", 424242, T::Mediterranean), ("pangea-1", 1, T::Pangea), ("taklamakan-31337", 31337, T::Taklamakan)] {
        let mut start = Instant::now();
        let mut out = Vec::new();
        let w = generate_world(&params(seed, t), &mut |i, done| {
            if done { out.push(format!("{}={}", names.get(i).unwrap_or(&"?"), start.elapsed().as_millis())); } else { start = Instant::now(); }
        });
        println!("STAGES {id} settlements={} {}", w.settlements.len(), out.join(" "));
    }
}
