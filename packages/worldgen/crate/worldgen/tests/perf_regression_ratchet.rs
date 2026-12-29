//! Anti-papercut performance regression ratchet for 32k worldgen, terrain tile rasterization,
//! river water fill triangles, and core spatial indices.
//!
//! What is held: each stage's heap allocations and bytes (`CountingAlloc`), which are the same on
//! every machine and under any load. Each stage has a +5% ceiling and the sum a tighter +2% one,
//! so small costs across stages cannot add up unseen. Stage times are printed and never asserted:
//! a time depends on the machine and on what else it is doing. Speed is judged in the browser.

mod perf_ratchet;

use std::hint::black_box;

use fmg_worldgen::core::geo::lon_lat_to_mercator_normalized;
use fmg_worldgen::core::{create_prng, GeoBounds, LandmassTemplate, WorldGenerationOverrides, WorldState};
use fmg_worldgen::gen::biomes::generate_biomes;
use fmg_worldgen::gen::hydrology::generate_climate_and_hydrology::generate_climate_and_hydrology;
use fmg_worldgen::gen::hydrology::ring_spatial::YStripRing;
use fmg_worldgen::gen::polities::generate_settlements_and_polities::generate_settlements_and_polities;
use fmg_worldgen::gen::settlement_ontology::generate_routes_and_economies;
use fmg_worldgen::gen::topology::generate_topology::generate_topology;
use fmg_worldgen::gen::voronoi_geom::find_nearest_cell;
use fmg_worldgen::gen::world::remap_world_geometry::initial_world_state;
use fmg_worldgen::terrain_tile::{
    build_terrain_field_tile, pre_triangulate_rivers_into, river_fill_worker_bytes, RiverFillWorkers, TerrainTileCache,
    RIVER_FILL_WORKER_BUFFERS,
};
use perf_ratchet::{measure, ring_area_f64, tris_area_xyb, CountingAlloc, StageSample};

#[global_allocator]
static GLOBAL: CountingAlloc = CountingAlloc;

/// What a stage's heap use is held to.
#[derive(Clone, Copy)]
enum AllocLimit {
    /// Exact measured baseline heap allocations and bytes (enforced at +5% per stage).
    Baseline(u64, u64),
    /// A parallel stage whose working allocations grow with its workers, never with its work: the
    /// stage checks that claim itself.
    PerWorker,
}
use AllocLimit::{Baseline, PerWorker};

#[derive(Clone, Copy)]
struct StageBaseline {
    name: &'static str,
    alloc: AllocLimit,
}

// Locked baselines measured on `seed=2026` (32k cells, single-pass complete worldgen).
// POLICY: Only ever TIGHTEN these baselines after verified optimizations — never loosen them to
// silence a regression. The total ratchet (+2% allocs/bytes) is
// intentionally tighter than the per-stage ceilings (+5% allocs/bytes) so small
// papercuts across multiple stages cannot accumulate.
const BASELINES: &[StageBaseline] = &[
    StageBaseline { name: "mesh", alloc: Baseline(7_800, 19_800_000) },
    StageBaseline { name: "topology", alloc: Baseline(21_250, 24_750_000) },
    // 99 rivers on this world. A baseline is for the work a stage is asked to do: when the world is
    // meant to hold more or fewer rivers, measure this stage again and record what it then costs.
    // Re-measured after fixing the universal discontinuous `SeaRescale::Scale` cliff jump (#63),
    // which tightened climate-hydrology and settlements-polities on seed=2026 while altering the
    // rail replanning path across the smoother foothills.
    StageBaseline { name: "climate-hydrology", alloc: Baseline(29_000, 160_000_000) },
    StageBaseline { name: "biomes", alloc: Baseline(4, 320_290) },
    StageBaseline { name: "settlements-polities", alloc: Baseline(25_200, 32_900_000) },
    // 106 railways and 922 routes on the cliff-free seed=2026 world (re-measured per the rule
    // above after eliminating the discontinuous `SeaRescale::Scale` cliff jump on all templates,
    // including `-15.4k` allocation reductions in rail laying/leg scratch/road economy).
    StageBaseline { name: "routes-economies", alloc: Baseline(646_000, 638_000_000) },
    StageBaseline { name: "terrain-cache-init", alloc: Baseline(64, 7_622_960) },
    StageBaseline { name: "terrain-tiles-4x", alloc: Baseline(2_750, 11_000_000) },
    StageBaseline { name: "fill-rivers", alloc: PerWorker },
    StageBaseline { name: "nearest-cell-10k", alloc: Baseline(0, 0) },
    StageBaseline { name: "ystrip-50k", alloc: Baseline(0, 0) },
];

const BASE_TOTAL_ALLOCS: u64 = 731_000;
const BASE_TOTAL_BYTES: u64 = 914_000_000;

#[test]
fn seed_2026_32k_anti_papercut_ratchet() {
    let samples = measure_round();
    eprintln!("\n=== Anti-Papercut Perf Ratchet (seed=2026 @ 32k) ===");
    let mut failures = stage_failures(&samples);
    failures.extend(total_failures(&samples));
    assert!(
        failures.is_empty(),
        "Anti-papercut performance regression ratchet tripped:\n  - {}",
        failures.join("\n  - ")
    );
}

/// Every stage measured once, on a world generated afresh.
fn measure_round() -> Vec<StageSample> {
    let (state, mut samples) = measure_worldgen();
    samples.extend(measure_terrain_tiles(&state));
    samples.push(measure_fill_rivers(&state));
    samples.extend(measure_spatial_queries(&state));
    // Every timed stage did its work (a stage that skipped it would look fast).
    assert!(!state.rivers.is_empty(), "no rivers");
    assert!(!state.settlements.is_empty(), "no settlements");
    assert!(!state.routes.is_empty(), "no routes");
    assert!(state.rural_sites.as_ref().is_some_and(|v| !v.is_empty()), "no rural sites");
    samples
}

/// The six generation stages of the 32k `seed=2026` world, measured one by one.
fn measure_worldgen() -> (WorldState, Vec<StageSample>) {
    let overrides = WorldGenerationOverrides {
        target_cell_count: Some(32_000),
        template: Some(LandmassTemplate::Continents),
        ..Default::default()
    };
    let (mut state, s_mesh) = measure("mesh", || initial_world_state(2026.0, &overrides));
    let ((), s_topo) = measure("topology", || generate_topology(&mut state));
    let ((), s_ch) = measure("climate-hydrology", || generate_climate_and_hydrology(&mut state));
    let ((), s_bio) = measure("biomes", || generate_biomes(&mut state));
    let ((), s_pol) = measure("settlements-polities", || generate_settlements_and_polities(&mut state));
    // Single-pass complete worldgen (including railways & full transport networks, matching production).
    let ((), s_re) = measure("routes-economies", || {
        generate_routes_and_economies(&mut state);
    });
    (state, vec![s_mesh, s_topo, s_ch, s_bio, s_pol, s_re])
}

/// Terrain tile cache + 4 visible z=2 tiles (matching initial viewport load).
fn measure_terrain_tiles(state: &WorldState) -> [StageSample; 2] {
    let (tile_cache, s_tcache) = measure("terrain-cache-init", || TerrainTileCache::build(state));
    let (tile_checksum, s_tiles) = measure("terrain-tiles-4x", || {
        let mut acc = 0.0_f64;
        for &(x, y) in &[(1u32, 1u32), (2, 1), (1, 2), (2, 2)] {
            let field = build_terrain_field_tile(state, &tile_cache, 2, x, y);
            acc += field[0] as f64 + field[field.len() - 4] as f64;
        }
        acc
    });
    black_box(tile_checksum);
    [s_tcache, s_tiles]
}

/// Each river water polygon's expected water area in normalized Mercator (its outer ring less its
/// islands of three points or more), in fill order.
fn river_water_areas(state: &WorldState) -> Vec<f64> {
    let mercator_area = |ring: &[f32]| {
        let flat: Vec<f64> = ring
            .as_chunks::<2>()
            .0
            .iter()
            .flat_map(|&[lon, lat]| lon_lat_to_mercator_normalized(lon as f64, lat as f64))
            .collect();
        ring_area_f64(&flat)
    };
    let polys = state.rivers.iter().filter_map(|r| r.water_polygons.as_ref()).flatten();
    polys
        .map(|p| mercator_area(&p.outer_ring) - p.islands.iter().filter(|i| i.len() >= 6).map(|i| mercator_area(i)).sum::<f64>())
        .collect()
}

/// Times the app's own river fill (`pre_triangulate_rivers_into`, run in parallel), with its output
/// buffers allocated beforehand: the triangles are the stage's product. Its working allocations
/// grow with its workers, never with its polygons, on one thread and on all of them.
fn measure_fill_rivers(state: &WorldState) -> StageSample {
    let expected = river_water_areas(state);
    let mut out = Vec::new();
    pre_triangulate_rivers_into(state, &mut RiverFillWorkers::default(), &mut out);
    let mut one_thread_handles = Vec::new();
    let one_thread = rayon::ThreadPoolBuilder::new()
        .num_threads(1)
        .spawn_handler(|thread| {
            one_thread_handles.push(std::thread::Builder::new().spawn(move || thread.run())?);
            Ok(())
        })
        .build()
        .expect("a one-thread pool");
    // Measured inside the pool, so the switch into it is not counted as the fill's.
    let ((), s_one) = one_thread.install(|| {
        measure("fill-rivers", || pre_triangulate_rivers_into(state, &mut RiverFillWorkers::default(), &mut out))
    });
    // The pool's thread is gone before anything else is measured: a thread leaving frees and
    // hands on what it holds, which would be counted against whatever is measured meanwhile.
    drop(one_thread);
    for handle in one_thread_handles {
        handle.join().expect("the one-thread pool's thread ends");
    }
    assert_fill_scales_with_workers(state, &s_one, 1);
    let ((), s_fill) = measure("fill-rivers", || {
        pre_triangulate_rivers_into(state, &mut RiverFillWorkers::default(), &mut out);
    });
    assert_fill_scales_with_workers(state, &s_fill, rayon::current_num_threads());
    assert_eq!(out.len(), expected.len(), "every river water polygon is filled");
    let total_tris: usize = out.iter().map(|p| p.water_tris.len() / 9).sum();
    let max_rel_area_err = out
        .iter()
        .zip(&expected)
        .map(|(p, e)| (tris_area_xyb(&p.water_tris) - e).abs() / e.abs().max(1e-30))
        .fold(0.0_f64, f64::max);
    assert!(total_tris > 100_000, "unexpectedly low river triangle count: {total_tris}");
    assert!(max_rel_area_err < 1e-4, "river fill area drift: {max_rel_area_err:.3e}");
    s_fill
}

/// A river fill on `threads` threads made at most the worker list's allocation and each worker's
/// reserved buffers, and asked for no more bytes than those reservations.
fn assert_fill_scales_with_workers(state: &WorldState, s: &StageSample, threads: usize) {
    let max_allocs = (threads * RIVER_FILL_WORKER_BUFFERS + 1) as u64;
    let max_bytes = (threads * river_fill_worker_bytes(state)) as u64;
    assert!(s.allocs <= max_allocs, "river fill on {threads} threads: {} allocations > {max_allocs}", s.allocs);
    assert!(s.bytes <= max_bytes, "river fill on {threads} threads: {} bytes > {max_bytes}", s.bytes);
}

fn random_points(rng: &mut impl FnMut() -> f64, b: &GeoBounds, n: usize) -> Vec<(f64, f64)> {
    (0..n)
        .map(|_| (b.min_lon + (b.max_lon - b.min_lon) * rng(), b.min_lat + (b.max_lat - b.min_lat) * rng()))
        .collect()
}

/// Spatial micro-benchmarks catching algorithmic regressions in nearest-cell & YStripRing.
fn measure_spatial_queries(state: &WorldState) -> [StageSample; 2] {
    let b = &state.meta.bounds;
    let mut prng = create_prng(2_026_999);
    let mut rng = || prng.next_unit();
    let queries_10k = random_points(&mut rng, b, 10_000);
    // Warm spatial grid once before measuring queries.
    black_box(find_nearest_cell(&state.mesh, queries_10k[0].0, queries_10k[0].1, 0.0));
    let (cell_sum, s_near) = measure("nearest-cell-10k", || {
        let mut sum = 0usize;
        for &(lon, lat) in &queries_10k {
            sum = sum.wrapping_add(find_nearest_cell(&state.mesh, lon, lat, 0.0));
        }
        sum
    });
    black_box(cell_sum);

    let ystrip = YStripRing::from_f64_rings(&state.landmass_polygons);
    let queries_50k = random_points(&mut rng, b, 50_000);
    let (inside_cnt, s_ystrip) = measure("ystrip-50k", || {
        let mut hits = 0u32;
        for &(lon, lat) in &queries_50k {
            if ystrip.contains(lon, lat) {
                hits += 1;
            }
        }
        hits
    });
    assert!(inside_cnt > 5_000 && inside_cnt < 45_000, "unexpected landmass hits: {inside_cnt}");
    [s_near, s_ystrip]
}

/// `limit` as printed: "workers" for a stage that checks its own per-worker claim.
fn limit_text(limit: u64) -> String {
    if limit == u64::MAX { "workers".into() } else { limit.to_string() }
}

/// `limit` with 5% to spare (none for a limit of 0).
fn plus_5_percent(limit: u64) -> u64 {
    (limit as f64 * 1.05).ceil() as u64
}

/// Each stage against its baseline: allocations and bytes at +5%.
fn stage_failures(samples: &[StageSample]) -> Vec<String> {
    let mut failures: Vec<String> = Vec::new();
    assert_eq!(samples.len(), BASELINES.len());
    for (s, base) in samples.iter().zip(BASELINES.iter()) {
        assert_eq!(s.name, base.name);
        let (max_allocs, max_bytes) = match base.alloc {
            Baseline(allocs, bytes) => (plus_5_percent(allocs), plus_5_percent(bytes)),
            PerWorker => (u64::MAX, u64::MAX),
        };
        eprintln!(
            "  {:<22} {:6.3}s  allocs={:>9} / {:>9}  bytes={:>11} / {:>11}",
            s.name, s.secs, s.allocs, limit_text(max_allocs), s.bytes, limit_text(max_bytes)
        );
        if s.allocs > max_allocs {
            failures.push(format!(
                "[alloc-count] {}: {} > {} (baseline +5%)",
                s.name, s.allocs, max_allocs
            ));
        }
        if s.bytes > max_bytes {
            failures.push(format!(
                "[alloc-bytes] {}: {} > {} (baseline +5%)",
                s.name, s.bytes, max_bytes
            ));
        }
    }
    failures
}

/// The sums over every stage: allocations and bytes at +2%.
fn total_failures(samples: &[StageSample]) -> Vec<String> {
    let total_secs: f64 = samples.iter().map(|s| s.secs).sum();
    let total_allocs: u64 = samples.iter().map(|s| s.allocs).sum();
    let total_bytes: u64 = samples.iter().map(|s| s.bytes).sum();
    let max_total_allocs = (BASE_TOTAL_ALLOCS as f64 * 1.02).ceil() as u64;
    let max_total_bytes = (BASE_TOTAL_BYTES as f64 * 1.02).ceil() as u64;
    eprintln!(
        "  {:<22} {:6.3}s  allocs={:>9} / {:>9}  bytes={:>11} / {:>11}",
        "TOTAL", total_secs, total_allocs, max_total_allocs, total_bytes, max_total_bytes
    );
    let mut failures: Vec<String> = Vec::new();
    if total_allocs > max_total_allocs {
        failures.push(format!(
            "[total-alloc-count] {} > {} (baseline {} +2%)",
            total_allocs, max_total_allocs, BASE_TOTAL_ALLOCS
        ));
    }
    if total_bytes > max_total_bytes {
        failures.push(format!(
            "[total-alloc-bytes] {} > {} (baseline {} +2%)",
            total_bytes, max_total_bytes, BASE_TOTAL_BYTES
        ));
    }
    failures
}

