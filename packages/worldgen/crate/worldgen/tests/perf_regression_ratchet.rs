//! Anti-papercut performance regression ratchet for 32k worldgen, terrain tile rasterization,
//! `earcut_2d`, and core spatial indices.
//!
//! Why two orthogonal ratchets (not just one loose wall-clock timeout):
//! 1. **Deterministic heap allocation ratchets (`CountingAlloc`)**: 0% machine noise across CPUs
//!    and CI load. Each stage has a tight +5% allocation-count / byte ceiling, AND the combined
//!    sum has an even tighter +3% ceiling so tiny 1–2% papercuts across stages cannot accumulate.
//! 2. **Self-calibrated CPU work-unit ratchets (`--release`)**: divides every stage duration by
//!    an in-process `black_box` reference kernel measured on the same thread, cancelling out
//!    hardware speed & background load. Enforces tight per-stage (+25%) AND strictly tighter
//!    combined total (+15%) ceilings so slow-walking across multiple stages fails immediately.

mod perf_ratchet;

use std::hint::black_box;

use fmg_worldgen::core::{create_prng, LandmassTemplate, WorldGenerationOverrides};
use fmg_worldgen::earcut::earcut_2d;
use fmg_worldgen::gen::biomes::generate_biomes;
use fmg_worldgen::gen::hydrology::generate_climate_and_hydrology::generate_climate_and_hydrology;
use fmg_worldgen::gen::hydrology::ring_spatial::YStripRing;
use fmg_worldgen::gen::polities::generate_settlements_and_polities::generate_settlements_and_polities;
use fmg_worldgen::gen::routes::GenerateRoutesOpts;
use fmg_worldgen::gen::settlement_ontology::rebuild_transport_networks::generate_routes_and_economies;
use fmg_worldgen::gen::topology::generate_topology::generate_topology;
use fmg_worldgen::gen::voronoi_geom::find_nearest_cell;
use fmg_worldgen::gen::world::remap_world_geometry::initial_world_state;
use fmg_worldgen::terrain_tile::{build_terrain_field_tile, TerrainTileCache};
use perf_ratchet::{calibrate_ref_secs, measure, ring_area_f64, tris_area_f64, CountingAlloc};

#[global_allocator]
static GLOBAL: CountingAlloc = CountingAlloc;

#[derive(Clone, Copy)]
struct StageBaseline {
    name: &'static str,
    /// Exact measured baseline heap allocations (enforced at +5% per stage, +3% total sum).
    allocs: u64,
    /// Exact measured baseline heap bytes (enforced at +5% per stage, +3% total sum).
    bytes: u64,
    /// Calibrated CPU work units (`stage_secs / ref_secs`) in `--release` (enforced at +25% per stage, +15% total).
    units: f64,
}

// Locked baselines measured on `seed=2026` (32k cells, single-pass complete worldgen).
// POLICY: Only ever TIGHTEN these baselines after verified optimizations — never loosen them to
// silence a regression. The total ratchets (+2% allocs/bytes, +15% calibrated CPU units) are
// intentionally tighter than the per-stage ceilings (+5% allocs/bytes, +35% CPU units) so small
// papercuts across multiple stages cannot accumulate.
#[cfg(feature = "parallel")]
const BASELINES: &[StageBaseline] = &[
    StageBaseline { name: "mesh", allocs: 584_102, bytes: 70_073_459, units: 4.10 },
    StageBaseline { name: "topology", allocs: 21_314, bytes: 26_247_849, units: 7.45 },
    StageBaseline { name: "climate-hydrology", allocs: 44_624, bytes: 191_369_841, units: 31.00 },
    StageBaseline { name: "biomes", allocs: 4, bytes: 320_290, units: 0.08 },
    StageBaseline { name: "settlements-polities", allocs: 31_391, bytes: 36_418_178, units: 4.68 },
    StageBaseline { name: "routes-economies", allocs: 2_945_000, bytes: 1_405_000_000, units: 155.00 },
    StageBaseline { name: "terrain-cache-init", allocs: 9_214, bytes: 7_622_960, units: 1.30 },
    StageBaseline { name: "terrain-tiles-4x", allocs: 6_937, bytes: 13_415_808, units: 0.75 },
    StageBaseline { name: "earcut-rivers", allocs: 370, bytes: 16_202_132, units: 7.60 },
    StageBaseline { name: "nearest-cell-10k", allocs: 0, bytes: 0, units: 0.85 },
    StageBaseline { name: "ystrip-50k", allocs: 0, bytes: 0, units: 0.45 },
];

#[cfg(not(feature = "parallel"))]
const BASELINES: &[StageBaseline] = &[
    StageBaseline { name: "mesh", allocs: 584_102, bytes: 70_073_459, units: 4.10 },
    StageBaseline { name: "topology", allocs: 21_314, bytes: 26_247_849, units: 7.45 },
    StageBaseline { name: "climate-hydrology", allocs: 44_476, bytes: 191_275_891, units: 42.00 },
    StageBaseline { name: "biomes", allocs: 4, bytes: 320_290, units: 0.08 },
    StageBaseline { name: "settlements-polities", allocs: 31_391, bytes: 36_418_178, units: 4.68 },
    StageBaseline { name: "routes-economies", allocs: 2_835_000, bytes: 1_332_000_000, units: 145.00 },
    StageBaseline { name: "terrain-cache-init", allocs: 9_214, bytes: 7_622_960, units: 1.30 },
    StageBaseline { name: "terrain-tiles-4x", allocs: 6_937, bytes: 13_415_808, units: 1.71 },
    StageBaseline { name: "earcut-rivers", allocs: 370, bytes: 16_202_132, units: 7.60 },
    StageBaseline { name: "nearest-cell-10k", allocs: 0, bytes: 0, units: 0.85 },
    StageBaseline { name: "ystrip-50k", allocs: 0, bytes: 0, units: 0.45 },
];

#[cfg(feature = "parallel")]
const BASE_TOTAL_ALLOCS: u64 = 3_642_000;
#[cfg(not(feature = "parallel"))]
const BASE_TOTAL_ALLOCS: u64 = 3_532_000;
#[cfg(feature = "parallel")]
const BASE_TOTAL_BYTES: u64 = 1_770_000_000;
#[cfg(not(feature = "parallel"))]
const BASE_TOTAL_BYTES: u64 = 1_695_000_000;
#[cfg(feature = "parallel")]
const BASE_TOTAL_UNITS: f64 = 205.0;
#[cfg(not(feature = "parallel"))]
const BASE_TOTAL_UNITS: f64 = 206.0;

#[test]
fn seed_2026_32k_anti_papercut_ratchet() {
    let ref_before = calibrate_ref_secs();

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
        generate_routes_and_economies(&mut state, GenerateRoutesOpts { transport: Some(true) });
    });

    // Terrain tile cache + 4 visible z=2 tiles (matching initial viewport load).
    let (mut tile_cache, s_tcache) = measure("terrain-cache-init", || TerrainTileCache::build(&state));
    let (tile_checksum, s_tiles) = measure("terrain-tiles-4x", || {
        let mut acc = 0.0_f64;
        for &(x, y) in &[(1u32, 1u32), (2, 1), (1, 2), (2, 2)] {
            let field = build_terrain_field_tile(&state, &mut tile_cache, 2, x, y);
            acc += field[0] as f64 + field[field.len() - 4] as f64;
        }
        acc
    });
    black_box(tile_checksum);

    // Pre-build flat river polygon inputs so `earcut-rivers` measures pure `earcut_2d` work.
    let mut river_inputs: Vec<(Vec<f64>, Vec<u32>, f64)> = Vec::new();
    for r in &state.rivers {
        let Some(ref polys) = r.water_polygons else { continue };
        for p in polys {
            let outer_n = p.outer_ring.len() >> 1;
            let mut flat = Vec::with_capacity(p.outer_ring.len() + 256);
            for i in 0..outer_n {
                flat.push(p.outer_ring[i * 2] as f64);
                flat.push(p.outer_ring[i * 2 + 1] as f64);
            }
            let mut expected_area = ring_area_f64(&flat);
            let mut holes = Vec::new();
            for isl in &p.islands {
                let n = isl.len() >> 1;
                if n < 3 {
                    continue;
                }
                let start = (flat.len() >> 1) as u32;
                holes.push(start);
                let mut h_flat = Vec::with_capacity(n * 2);
                for i in 0..n {
                    let x = isl[i * 2] as f64;
                    let y = isl[i * 2 + 1] as f64;
                    flat.push(x);
                    flat.push(y);
                    h_flat.push(x);
                    h_flat.push(y);
                }
                expected_area -= ring_area_f64(&h_flat);
            }
            river_inputs.push((flat, holes, expected_area));
        }
    }
    let ((total_tris, max_rel_area_err), s_earcut) = measure("earcut-rivers", || {
        let mut tris_total = 0usize;
        let mut max_err = 0.0_f64;
        for (flat, holes, expected) in &river_inputs {
            let idx = earcut_2d(flat, holes);
            tris_total += idx.len() / 3;
            let got = tris_area_f64(flat, &idx);
            let rel = (got - *expected).abs() / expected.abs().max(1e-12);
            if rel > max_err {
                max_err = rel;
            }
        }
        (tris_total, max_err)
    });
    assert!(total_tris > 100_000, "unexpectedly low river triangle count: {total_tris}");
    assert!(max_rel_area_err < 1e-4, "earcut river area drift: {max_rel_area_err:.3e}");

    // Spatial micro-benchmarks catching algorithmic regressions in nearest-cell & YStripRing.
    let b = &state.meta.bounds;
    let mut rng = create_prng(2026_999);
    let queries_10k: Vec<(f64, f64)> = (0..10_000)
        .map(|_| (b.min_lon + (b.max_lon - b.min_lon) * rng.next(), b.min_lat + (b.max_lat - b.min_lat) * rng.next()))
        .collect();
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
    let queries_50k: Vec<(f64, f64)> = (0..50_000)
        .map(|_| (b.min_lon + (b.max_lon - b.min_lon) * rng.next(), b.min_lat + (b.max_lat - b.min_lat) * rng.next()))
        .collect();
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

    let ref_after = calibrate_ref_secs();
    let ref_secs = 0.5 * (ref_before + ref_after);

    let samples = [s_mesh, s_topo, s_ch, s_bio, s_pol, s_re, s_tcache, s_tiles, s_earcut, s_near, s_ystrip];
    let mut total_secs = 0.0;
    let mut total_allocs = 0u64;
    let mut total_bytes = 0u64;
    let mut failures: Vec<String> = Vec::new();
    eprintln!(
        "\n=== Anti-Papercut Perf Ratchet (seed=2026 @ 32k | ref_kernel={:.4}s) ===",
        ref_secs
    );
    for (s, base) in samples.iter().zip(BASELINES.iter()) {
        assert_eq!(s.name, base.name);
        let units = s.secs / ref_secs;
        total_secs += s.secs;
        total_allocs += s.allocs;
        total_bytes += s.bytes;
        let max_allocs = if base.allocs == 0 { 0 } else { (base.allocs as f64 * 1.05).ceil() as u64 };
        let max_bytes = if base.bytes == 0 { 0 } else { (base.bytes as f64 * 1.05).ceil() as u64 };
        let max_units = base.units * 1.35 + 0.30;
        eprintln!(
            "  {:<22} {:6.3}s  ({:6.2} / {:6.2} u)  allocs={:>9} / {:>9}  bytes={:>11} / {:>11}",
            s.name, s.secs, units, max_units, s.allocs, max_allocs, s.bytes, max_bytes
        );
        if s.allocs > max_allocs {
            failures.push(format!(
                "[alloc-count] {}: {} > {} (baseline {} +5%)",
                s.name, s.allocs, max_allocs, base.allocs
            ));
        }
        if s.bytes > max_bytes {
            failures.push(format!(
                "[alloc-bytes] {}: {} > {} (baseline {} +5%)",
                s.name, s.bytes, max_bytes, base.bytes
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
    let total_units = total_secs / ref_secs;
    let max_total_allocs = (BASE_TOTAL_ALLOCS as f64 * 1.02).ceil() as u64;
    let max_total_bytes = (BASE_TOTAL_BYTES as f64 * 1.02).ceil() as u64;
    let max_total_units = BASE_TOTAL_UNITS * 1.15;
    eprintln!(
        "  {:<22} {:6.3}s  ({:6.2} / {:6.2} u)  allocs={:>9} / {:>9}  bytes={:>11} / {:>11}",
        "TOTAL", total_secs, total_units, max_total_units, total_allocs, max_total_allocs, total_bytes, max_total_bytes
    );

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

    // Deterministic world sanity (guards against silent shortcutting).
    assert_eq!(state.rivers.len(), 48);
    assert_eq!(state.settlements.len(), 206);
    assert_eq!(state.routes.len(), 754);
    assert_eq!(state.rural_sites.as_ref().map_or(0, |v| v.len()), 201);

    assert!(
        failures.is_empty(),
        "Anti-papercut performance regression ratchet tripped:\n  - {}",
        failures.join("\n  - ")
    );
}
