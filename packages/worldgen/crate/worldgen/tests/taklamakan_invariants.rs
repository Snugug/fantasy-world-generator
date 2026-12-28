//! Systemic geomorphic, anti-edge-pileup, and seed-diversity invariants for
//! `LandmassTemplate::Taklamakan` (Epic #28).
//!
//! Verifies across diverse seeds, resolutions (1k–32k), aspect ratios (landscape, square,
//! portrait), and locked rotations that Taklamakan generates organic intermontane / endorheic
//! basins framed by curved interior & mid-zone mountain ranges — never a rectangular picture-frame
//! wall of mountains pushed onto the map borders.

use fmg_worldgen::core::{
    lon_lat_to_mercator_normalized, GeoBounds, LandmassTemplate as T, MapAspectId, MapFormatId,
    MapOrientation, TransportTechOverrides, WorldGenerationOverrides, WorldState,
};
use fmg_worldgen::gen::topology::generate_topology::generate_topology;
use fmg_worldgen::gen::world::remap_world_geometry::initial_world_state;
use fmg_worldgen::pipeline::{generate_world, GenerateWorldParams};

fn norm_uv(w: &WorldState, lon: f64, lat: f64) -> [f64; 2] {
    let b = &w.meta.bounds;
    let [nx0, ny0] = lon_lat_to_mercator_normalized(b.min_lon, b.min_lat);
    let [nx1, ny1] = lon_lat_to_mercator_normalized(b.max_lon, b.max_lat);
    let [nx, ny] = lon_lat_to_mercator_normalized(lon, lat);
    [((nx - nx0) / (nx1 - nx0)).clamp(0.0, 1.0), ((ny - ny0) / (ny1 - ny0)).clamp(0.0, 1.0)]
}

fn edge_dist(uv: [f64; 2]) -> f64 {
    uv[0].min(1.0 - uv[0]).min(uv[1]).min(1.0 - uv[1])
}

#[derive(Debug)]
struct TaklamakanMetrics {
    ocean_cells: usize,
    bnd_mean_elev: f64,
    bnd_min_elev: f64,
    bnd_mtn15_frac: f64,
    int_min_elev: f64,
    max_elev: f64,
    p99_elev: f64,
    lowland_frac: f64,
    mtn15_frac: f64,
    outer5_mtn_share: f64,
    outer10_mtn_share: f64,
    interior12_mtn_share: f64,
    mtn_mask: Vec<bool>,
    basin_mask: Vec<bool>,
}

#[derive(Default)]
struct TaklamakanAccum {
    ocean_cells: usize,
    bnd_cnt: usize,
    bnd_sum: f64,
    bnd_min: f64,
    bnd_mtn15: usize,
    int_min: f64,
    lowland: usize,
    tot_mtn15: usize,
    outer5_mtn: usize,
    outer10_mtn: usize,
    interior12_mtn: usize,
}

fn measure_taklamakan(w: &WorldState) -> TaklamakanMetrics {
    let n = w.mesh.cell_count as usize;
    let mut elevs = Vec::with_capacity(n);
    let mut mtn_mask = vec![false; n];
    let mut basin_mask = vec![false; n];
    let mut a = TaklamakanAccum { bnd_min: f64::INFINITY, int_min: f64::INFINITY, ..Default::default() };

    for c in 0..n {
        let e = w.cells.elevation_meters[c] as f64;
        elevs.push(e);
        a.ocean_cells += usize::from(e < 0.0);
        a.lowland += usize::from(e <= 650.0);
        basin_mask[c] = e <= 550.0;
        let d = edge_dist(norm_uv(w, w.mesh.cell_lon[c] as f64, w.mesh.cell_lat[c] as f64));
        if w.mesh.cell_boundary_flags[c] == 1 {
            a.bnd_cnt += 1;
            a.bnd_sum += e;
            a.bnd_min = a.bnd_min.min(e);
            a.bnd_mtn15 += usize::from(e >= 1500.0);
        } else {
            a.int_min = a.int_min.min(e);
        }
        if e >= 1500.0 {
            a.tot_mtn15 += 1;
            mtn_mask[c] = true;
            a.outer5_mtn += usize::from(d <= 0.05);
            a.outer10_mtn += usize::from(d <= 0.10);
            a.interior12_mtn += usize::from(d >= 0.12);
        }
    }
    elevs.sort_by(|x, y| x.total_cmp(y));
    TaklamakanMetrics {
        ocean_cells: a.ocean_cells,
        bnd_mean_elev: a.bnd_sum / a.bnd_cnt.max(1) as f64,
        bnd_min_elev: a.bnd_min,
        bnd_mtn15_frac: a.bnd_mtn15 as f64 / a.bnd_cnt.max(1) as f64,
        int_min_elev: a.int_min,
        max_elev: *elevs.last().unwrap_or(&0.0),
        p99_elev: elevs[((n as f64 * 0.99) as usize).min(n - 1)],
        lowland_frac: a.lowland as f64 / n.max(1) as f64,
        mtn15_frac: a.tot_mtn15 as f64 / n.max(1) as f64,
        outer5_mtn_share: a.outer5_mtn as f64 / a.tot_mtn15.max(1) as f64,
        outer10_mtn_share: a.outer10_mtn as f64 / a.tot_mtn15.max(1) as f64,
        interior12_mtn_share: a.interior12_mtn as f64 / a.tot_mtn15.max(1) as f64,
        mtn_mask,
        basin_mask,
    }
}

fn topo_world(
    seed: u32,
    cells: u32,
    format_id: Option<MapFormatId>,
    orientation: Option<MapOrientation>,
    bounds: Option<GeoBounds>,
) -> WorldState {
    let mut w = initial_world_state(
        seed as f64,
        &WorldGenerationOverrides {
            target_cell_count: Some(cells),
            template: Some(T::Taklamakan),
            format_id,
            orientation,
            bounds,
            ..Default::default()
        },
    );
    generate_topology(&mut w);
    w
}

fn assert_taklamakan_standard(label: &str, m: &TaklamakanMetrics) {
    assert_eq!(m.ocean_cells, 0, "{label}: taklamakan must be fully landlocked (0 ocean cells)");
    assert!(
        m.bnd_mean_elev <= 1_400.0,
        "{label}: boundary mean elev {:.0}m too high (rectangular mountain wall regression)",
        m.bnd_mean_elev
    );
    assert!(
        m.bnd_mtn15_frac <= 0.35,
        "{label}: {:.1}% of boundary ring >= 1500m (rectangular border wall)",
        m.bnd_mtn15_frac * 100.0
    );
    assert!(
        m.outer5_mtn_share <= 0.24,
        "{label}: outer-5% strip holds {:.1}% of all mountains (border pileup)",
        m.outer5_mtn_share * 100.0
    );
    assert!(
        m.outer10_mtn_share <= 0.44,
        "{label}: outer-10% strip holds {:.1}% of all mountains (border pileup)",
        m.outer10_mtn_share * 100.0
    );
    assert!(
        m.interior12_mtn_share >= 0.50,
        "{label}: interior (>=12% from edge) holds only {:.1}% of mountains",
        m.interior12_mtn_share * 100.0
    );
    assert!(
        m.int_min_elev <= 200.0,
        "{label}: basin floor min elev {:.0}m too high",
        m.int_min_elev
    );
    assert!(
        m.bnd_min_elev >= m.int_min_elev + 250.0,
        "{label}: endorheic basin requires boundary min ({:.0}m) >= interior min ({:.0}m) + 250m",
        m.bnd_min_elev,
        m.int_min_elev
    );
    assert!(m.lowland_frac >= 0.10, "{label}: basin lowland share {:.1}% too small", m.lowland_frac * 100.0);
    assert!(
        (0.06..=0.50).contains(&m.mtn15_frac),
        "{label}: mountain coverage {:.1}% out of [6%, 50%]",
        m.mtn15_frac * 100.0
    );
    assert!(m.p99_elev >= 1_850.0, "{label}: p99 elev {:.0}m too flat", m.p99_elev);
    assert!(m.max_elev >= 2_250.0, "{label}: max elev {:.0}m lacks alpine peaks", m.max_elev);
}

fn mean_pairwise_iou(masks: &[Vec<bool>]) -> f64 {
    let mut sum = 0.0;
    let mut pairs = 0usize;
    for i in 0..masks.len() {
        for j in (i + 1)..masks.len() {
            let len = masks[i].len().min(masks[j].len());
            let (mut inter, mut uni) = (0usize, 0usize);
            for k in 0..len {
                if masks[i][k] && masks[j][k] {
                    inter += 1;
                }
                if masks[i][k] || masks[j][k] {
                    uni += 1;
                }
            }
            sum += inter as f64 / uni.max(1) as f64;
            pairs += 1;
        }
    }
    sum / pairs.max(1) as f64
}

#[test]
fn taklamakan_eliminates_border_mountain_pileup_and_preserves_seed_diversity() {
    let seeds = [1u32, 7, 13, 23, 42, 77, 99, 101, 137, 256, 512, 777, 1024, 1337, 2026, 9001];
    let mut mtn_masks = Vec::with_capacity(seeds.len());
    let mut basin_masks = Vec::with_capacity(seeds.len());
    let mut sum_bnd_mtn = 0.0;
    let mut sum_o10_mtn = 0.0;
    let mut sum_o5_mtn = 0.0;

    for &seed in &seeds {
        let w = topo_world(seed, 8_000, Some(MapFormatId::R16x9), Some(MapOrientation::Landscape), None);
        let m = measure_taklamakan(&w);
        assert_taklamakan_standard(&format!("8k-s{seed}"), &m);
        sum_bnd_mtn += m.bnd_mtn15_frac;
        sum_o10_mtn += m.outer10_mtn_share;
        sum_o5_mtn += m.outer5_mtn_share;
        mtn_masks.push(m.mtn_mask);
        basin_masks.push(m.basin_mask);
    }

    let n = seeds.len() as f64;
    let mean_bnd_mtn = sum_bnd_mtn / n;
    let mean_o10_mtn = sum_o10_mtn / n;
    let mean_o5_mtn = sum_o5_mtn / n;
    let mtn_iou = mean_pairwise_iou(&mtn_masks);
    let basin_iou = mean_pairwise_iou(&basin_masks);
    println!(
        "[taklamakan 16-seed summary] mean_bnd_mtn={:.1}% mean_o5_share={:.1}% mean_o10_share={:.1}% | mtn_iou={mtn_iou:.3} basin_iou={basin_iou:.3}",
        mean_bnd_mtn * 100.0, mean_o5_mtn * 100.0, mean_o10_mtn * 100.0
    );

    assert!(mean_bnd_mtn <= 0.14, "mean boundary mountain fraction {:.1}% > 14%", mean_bnd_mtn * 100.0);
    assert!(mean_o5_mtn <= 0.14, "mean outer-5% mountain share {:.1}% > 14%", mean_o5_mtn * 100.0);
    assert!(mean_o10_mtn <= 0.28, "mean outer-10% mountain share {:.1}% > 28%", mean_o10_mtn * 100.0);
    assert!(mtn_iou <= 0.34, "mountain masks too similar across seeds (mean IoU={mtn_iou:.3} > 0.34)");
    assert!(basin_iou <= 0.56, "basin floors too similar across seeds (mean IoU={basin_iou:.3} > 0.56)");
}

#[test]
fn taklamakan_invariants_hold_across_resolutions_aspect_ratios_and_locked_rotations() {
    // 1k -> 32k resolution invariance
    for &cells in &[1_000u32, 4_000, 16_000, 32_000] {
        for &seed in &[42u32, 2026] {
            let w = topo_world(seed, cells, Some(MapFormatId::R16x9), Some(MapOrientation::Landscape), None);
            let m = measure_taklamakan(&w);
            assert_taklamakan_standard(&format!("{cells}-s{seed}"), &m);
        }
    }

    // Landscape, near-square, and portrait aspect ratios
    let sq = GeoBounds { min_lon: -12.0, max_lon: 12.0, min_lat: 30.0, max_lat: 50.0 };
    let aspect_cases = [
        ("4x3-land", Some(MapFormatId::R4x3), Some(MapOrientation::Landscape), None),
        ("square", None, None, Some(sq)),
        ("3x4-port", Some(MapFormatId::R4x3), Some(MapOrientation::Portrait), None),
        ("9x16-port", Some(MapFormatId::R16x9), Some(MapOrientation::Portrait), None),
    ];
    for (tag, fmt, ori, bounds) in aspect_cases {
        for &seed in &[7u32, 42, 77, 101] {
            let w = topo_world(seed, 6_000, fmt, ori, bounds.clone());
            let m = measure_taklamakan(&w);
            assert_taklamakan_standard(&format!("{tag}-s{seed}"), &m);
        }
    }

    // Locked 90-degree rotation preserves identical canonical elevation structure
    let base = initial_world_state(
        42.0,
        &WorldGenerationOverrides {
            target_cell_count: Some(6_000),
            template: Some(T::Taklamakan),
            format_id: Some(MapFormatId::R16x9),
            orientation: Some(MapOrientation::Landscape),
            landmass_orientation: Some(MapOrientation::Landscape),
            rotation_quarter_turns: Some(0.0),
            ..Default::default()
        },
    );
    let mut a = base;
    generate_topology(&mut a);
    let mut b = initial_world_state(
        42.0,
        &WorldGenerationOverrides {
            target_cell_count: Some(6_000),
            template: Some(T::Taklamakan),
            format_id: Some(MapFormatId::R16x9),
            orientation: Some(MapOrientation::Portrait),
            landmass_orientation: Some(MapOrientation::Landscape),
            rotation_quarter_turns: Some(1.0),
            ..Default::default()
        },
    );
    generate_topology(&mut b);
    assert_eq!(a.mesh.cell_count, b.mesh.cell_count);
    let mut diff_sum = 0.0;
    for c in 0..a.mesh.cell_count as usize {
        diff_sum += (a.cells.elevation_meters[c] - b.cells.elevation_meters[c]).abs() as f64;
    }
    let mean_diff = diff_sum / a.mesh.cell_count as f64;
    assert!(mean_diff <= 1.0, "locked 90° rotation altered elevations (mean diff {mean_diff:.2}m)");
}

#[test]
fn taklamakan_full_32k_pipeline_produces_endorheic_lakes_and_no_border_wall() {
    let no_t = TransportTechOverrides {
        rail: Some(false),
        airship: Some(false),
        teleportation: Some(false),
        ..Default::default()
    };
    for &seed in &[42u32, 2026] {
        let w = generate_world(
            &GenerateWorldParams {
                world_seed: seed,
                target_cell_count: Some(32_000),
                template: Some(T::Taklamakan),
                aspect_preset: Some(MapAspectId::R16x9),
                transport_tech: Some(no_t.clone()),
                ..Default::default()
            },
            &mut |_, _| {},
        );
        let m = measure_taklamakan(&w);
        assert_taklamakan_standard(&format!("full-32k-s{seed}"), &m);
        let lake_cells = w.cells.waterbody_id.iter().filter(|&&id| id > 0).count();
        assert!(lake_cells >= 100, "full 32k s{seed}: expected endorheic/piedmont lakes (got {lake_cells} cells)");
        assert!(w.settlements.len() >= 120, "full 32k s{seed}: healthy settlement count ({})", w.settlements.len());
    }
}
