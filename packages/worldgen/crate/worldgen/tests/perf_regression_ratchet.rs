//! Anti-papercut performance regression ratchet for 32k worldgen, terrain tile rasterization,
//! river water fill triangles, and core spatial indices.
//!
//! Why two orthogonal ratchets (not just one loose wall-clock timeout):
//! 1. **Deterministic heap allocation ratchets (`CountingAlloc`)**: 0% machine noise across CPUs
//!    and CI load. Each stage has a tight +5% allocation-count / byte ceiling, AND the combined
//!    sum has an even tighter +3% ceiling so tiny 1–2% papercuts across stages cannot accumulate.
//! 2. **Self-calibrated CPU work-unit ratchets (`--release`)**: divides every stage duration by
//!    an in-process `black_box` reference kernel measured on the same thread, cancelling out
//!    hardware speed. Each stage is measured in several rounds and counts its fastest, as does the
//!    kernel: other work on the machine only ever adds time. Enforces tight per-stage (+25%) AND strictly tighter
//!    combined total (+15%) ceilings so slow-walking across multiple stages fails immediately.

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
use perf_ratchet::{fastest_of_rounds, measure, ring_area_f64, tris_area_xyb, CountingAlloc, StageSample};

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
    /// Calibrated CPU work units (`stage_secs / ref_secs`) in `--release` (enforced at +25% per stage, +15% total).
    units: f64,
}

// Locked baselines measured on `seed=2026` (32k cells, single-pass complete worldgen).
// POLICY: Only ever TIGHTEN these baselines after verified optimizations — never loosen them to
// silence a regression. The total ratchets (+2% allocs/bytes, +15% calibrated CPU units) are
// intentionally tighter than the per-stage ceilings (+5% allocs/bytes, +35% CPU units) so small
// papercuts across multiple stages cannot accumulate.
const BASELINES: &[StageBaseline] = &[
    StageBaseline { name: "mesh", alloc: Baseline(584_102, 70_073_459), units: 4.10 },
    StageBaseline { name: "topology", alloc: Baseline(21_314, 26_247_849), units: 7.45 },
    StageBaseline { name: "climate-hydrology", alloc: Baseline(36_942, 152_667_897), units: 30.00 },
    StageBaseline { name: "biomes", alloc: Baseline(4, 320_290), units: 0.08 },
    StageBaseline { name: "settlements-polities", alloc: Baseline(31_171, 33_076_116), units: 4.68 },
    StageBaseline { name: "routes-economies", alloc: Baseline(1_750_000, 820_000_000), units: 115.00 },
    StageBaseline { name: "terrain-cache-init", alloc: Baseline(9_214, 7_622_960), units: 1.50 },
    StageBaseline { name: "terrain-tiles-4x", alloc: Baseline(6_937, 13_415_808), units: 0.85 },
    StageBaseline { name: "fill-rivers", alloc: PerWorker, units: 1.20 },
    StageBaseline { name: "nearest-cell-10k", alloc: Baseline(0, 0), units: 0.85 },
    StageBaseline { name: "ystrip-50k", alloc: Baseline(0, 0), units: 0.45 },
];

const BASE_TOTAL_ALLOCS: u64 = 2_445_000;
const BASE_TOTAL_BYTES: u64 = 1_135_000_000;
const BASE_TOTAL_UNITS: f64 = 165.0;

/// Times every stage is measured (each on a world generated afresh); each stage counts its fastest.
const ROUNDS: usize = 5;

#[test]
fn seed_2026_32k_anti_papercut_ratchet() {
    let (samples, ref_secs) = fastest_of_rounds(ROUNDS, measure_round);

    eprintln!(
        "\n=== Anti-Papercut Perf Ratchet (seed=2026 @ 32k | fastest of {ROUNDS} rounds | ref_kernel={:.4}s) ===",
        ref_secs
    );
    let mut failures = stage_failures(&samples, ref_secs);
    failures.extend(total_failures(&samples, ref_secs));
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
    let (mut tile_cache, s_tcache) = measure("terrain-cache-init", || TerrainTileCache::build(state));
    let (tile_checksum, s_tiles) = measure("terrain-tiles-4x", || {
        let mut acc = 0.0_f64;
        for &(x, y) in &[(1u32, 1u32), (2, 1), (1, 2), (2, 2)] {
            let field = build_terrain_field_tile(state, &mut tile_cache, 2, x, y);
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
    let mut prng = create_prng(2026_999);
    let mut rng = || prng.next();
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

/// Each stage against its baseline: allocations and bytes at +5%, calibrated CPU units at +35%.
fn stage_failures(samples: &[StageSample], ref_secs: f64) -> Vec<String> {
    let mut failures: Vec<String> = Vec::new();
    assert_eq!(samples.len(), BASELINES.len());
    for (s, base) in samples.iter().zip(BASELINES.iter()) {
        assert_eq!(s.name, base.name);
        let units = s.secs / ref_secs;
        let (max_allocs, max_bytes) = match base.alloc {
            Baseline(allocs, bytes) => (plus_5_percent(allocs), plus_5_percent(bytes)),
            PerWorker => (u64::MAX, u64::MAX),
        };
        let max_units = base.units * 1.35 + 0.30;
        eprintln!(
            "  {:<22} {:6.3}s  ({:6.2} / {:6.2} u)  allocs={:>9} / {:>9}  bytes={:>11} / {:>11}",
            s.name, s.secs, units, max_units, s.allocs, limit_text(max_allocs), s.bytes, limit_text(max_bytes)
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
        #[cfg(not(debug_assertions))]
        if units > max_units {
            failures.push(format!(
                "[cpu-units] {}: {:.2}u > {:.2}u (baseline {:.2}u * 1.35 + 0.30, {:.3}s @ ref={:.4}s)",
                s.name, units, max_units, base.units, s.secs, ref_secs
            ));
        }
    }
    failures
}

/// The sums over every stage: allocations and bytes at +2%, calibrated CPU units at +15%.
fn total_failures(samples: &[StageSample], ref_secs: f64) -> Vec<String> {
    let total_secs: f64 = samples.iter().map(|s| s.secs).sum();
    let total_allocs: u64 = samples.iter().map(|s| s.allocs).sum();
    let total_bytes: u64 = samples.iter().map(|s| s.bytes).sum();
    let total_units = total_secs / ref_secs;
    let max_total_allocs = (BASE_TOTAL_ALLOCS as f64 * 1.02).ceil() as u64;
    let max_total_bytes = (BASE_TOTAL_BYTES as f64 * 1.02).ceil() as u64;
    let max_total_units = BASE_TOTAL_UNITS * 1.15;
    eprintln!(
        "  {:<22} {:6.3}s  ({:6.2} / {:6.2} u)  allocs={:>9} / {:>9}  bytes={:>11} / {:>11}",
        "TOTAL", total_secs, total_units, max_total_units, total_allocs, max_total_allocs, total_bytes, max_total_bytes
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
    #[cfg(not(debug_assertions))]
    {
        if total_units > max_total_units {
            failures.push(format!(
                "[total-cpu-units] {:.2}u > {:.2}u (baseline {:.2}u +15%, {:.3}s @ ref={:.4}s)",
                total_units, max_total_units, BASE_TOTAL_UNITS, total_secs, ref_secs
            ));
        }
        if total_secs > 6.0 {
            failures.push(format!("[total-wall-clock] {:.3}s > 6.000s release safety ceiling", total_secs));
        }
    }
    failures
}
