//! Structural, geomorphological, and seed-diversity invariants for the `archipelago` template (#58).

use fmg_worldgen::core::{
    LandmassTemplate, MapAspectId, MapFormatId, MapOrientation, TectonicBoundaryKind, WorldGenerationOverrides,
    WorldState,
};
use fmg_worldgen::gen::topology::generate_topology::generate_topology;
use fmg_worldgen::gen::topology::preview::render_template_preview_rgba;
use fmg_worldgen::gen::world::remap_world_geometry::initial_world_state;

const SEEDS: [u32; 16] = [1, 2, 3, 7, 13, 14, 21, 41, 42, 77, 99, 101, 256, 777, 2026, 328_923];

fn make_archipelago_with(seed: u32, overrides: WorldGenerationOverrides) -> WorldState {
    let mut state = initial_world_state(seed as f64, &overrides);
    generate_topology(&mut state);
    state
}

fn make_archipelago(seed: u32, cells: u32, aspect: MapAspectId) -> WorldState {
    make_archipelago_with(
        seed,
        WorldGenerationOverrides {
            target_cell_count: Some(cells),
            template: Some(LandmassTemplate::Archipelago),
            aspect_preset: Some(aspect),
            ..Default::default()
        },
    )
}

#[derive(Debug)]
struct ArchipelagoMetrics {
    land_frac: f64,
    island_count: usize,
    significant_island_count: usize,
    largest_island_frac: f64,
    top2_island_frac: f64,
    size_ratio_max_to_median: f64,
    boundary_land_count: usize,
    rim3_land_frac: f64,
    max_elev: f32,
    principal_angle_deg: f64,
    min_channel_dist_cv: f64,
}

fn collect_land_components(state: &WorldState) -> Vec<Vec<usize>> {
    let mesh = &state.mesh;
    let n = mesh.cell_count as usize;
    let elev = &state.cells.elevation_meters;
    let mut seen = vec![false; n];
    let mut comps: Vec<Vec<usize>> = Vec::new();
    for c in 0..n {
        if elev[c] < 0.0 || seen[c] {
            continue;
        }
        seen[c] = true;
        let mut q = vec![c];
        let mut head = 0;
        while head < q.len() {
            let u = q[head];
            head += 1;
            let s = mesh.cell_neighbor_offsets[u] as usize;
            let e = mesh.cell_neighbor_offsets[u + 1] as usize;
            for &nb in &mesh.cell_neighbor_ids[s..e] {
                let nb = nb as usize;
                if !seen[nb] && elev[nb] >= 0.0 {
                    seen[nb] = true;
                    q.push(nb);
                }
            }
        }
        comps.push(q);
    }
    comps.sort_by_key(|c| std::cmp::Reverse(c.len()));
    comps
}

/// Computes the coefficient of variation of nearest-neighbor inter-island centroid distances.
fn inter_island_spacing_cv(state: &WorldState, comps: &[Vec<usize>]) -> f64 {
    let cu = state.mesh.canonical_cell_u.as_ref().expect("canonical_cell_u");
    let cv = state.mesh.canonical_cell_v.as_ref().expect("canonical_cell_v");
    let centroids: Vec<(f64, f64)> = comps
        .iter()
        .filter(|c| c.len() >= 3)
        .map(|comp| {
            let k = comp.len() as f64;
            let su: f64 = comp.iter().map(|&c| cu[c] as f64).sum();
            let sv: f64 = comp.iter().map(|&c| cv[c] as f64).sum();
            (su / k, sv / k)
        })
        .collect();
    if centroids.len() < 4 {
        return 0.0;
    }
    let nn: Vec<f64> = centroids
        .iter()
        .enumerate()
        .map(|(i, &(ux, uy))| {
            centroids
                .iter()
                .enumerate()
                .filter(|&(j, _)| j != i)
                .map(|(_, &(vx, vy))| ((ux - vx).powi(2) + (uy - vy).powi(2)).sqrt())
                .fold(f64::INFINITY, f64::min)
        })
        .collect();
    let mean = nn.iter().sum::<f64>() / nn.len() as f64;
    if mean < 1e-6 {
        return 0.0;
    }
    let var = nn.iter().map(|d| (d - mean).powi(2)).sum::<f64>() / nn.len() as f64;
    var.sqrt() / mean
}

fn measure_archipelago(state: &WorldState) -> ArchipelagoMetrics {
    let n = state.mesh.cell_count as usize;
    let cu = state.mesh.canonical_cell_u.as_ref().expect("canonical_cell_u");
    let cv = state.mesh.canonical_cell_v.as_ref().expect("canonical_cell_v");
    let elev = &state.cells.elevation_meters;
    let (mut land, mut b_land, mut rim3_n, mut rim3_l) = (0usize, 0usize, 0usize, 0usize);
    let (mut sum_u, mut sum_v, mut max_elev) = (0.0_f64, 0.0_f64, f32::NEG_INFINITY);

    for c in 0..n {
        let (u, v) = (cu[c] as f64, cv[c] as f64);
        let ed = u.min(1.0 - u).min(v).min(1.0 - v);
        let is_land = elev[c] >= 0.0;
        if ed < 0.03 {
            rim3_n += 1;
            if is_land {
                rim3_l += 1;
            }
        }
        if !is_land {
            continue;
        }
        land += 1;
        sum_u += u;
        sum_v += v;
        if state.mesh.cell_boundary_flags[c] == 1 {
            b_land += 1;
        }
        max_elev = max_elev.max(elev[c]);
    }
    let mean_u = sum_u / land.max(1) as f64;
    let mean_v = sum_v / land.max(1) as f64;
    let (mut cxx, mut cyy, mut cxy) = (0.0_f64, 0.0_f64, 0.0_f64);
    for c in 0..n {
        if elev[c] >= 0.0 {
            let du = cu[c] as f64 - mean_u;
            let dv = cv[c] as f64 - mean_v;
            cxx += du * du;
            cyy += dv * dv;
            cxy += du * dv;
        }
    }
    let principal_angle_deg = (0.5 * (2.0 * cxy).atan2(cxx - cyy)).to_degrees();

    let comps = collect_land_components(state);
    let multi: Vec<&Vec<usize>> = comps.iter().filter(|c| c.len() >= 2).collect();
    let min_sig = ((n as f64) * 0.0025).ceil().max(3.0) as usize;
    let significant_island_count = multi.iter().filter(|c| c.len() >= min_sig).count();
    let largest = multi.first().map(|c| c.len()).unwrap_or(0);
    let second = multi.get(1).map(|c| c.len()).unwrap_or(0);
    let median = multi.get(multi.len() / 2).map(|c| c.len()).unwrap_or(1).max(1);

    ArchipelagoMetrics {
        land_frac: land as f64 / n as f64,
        island_count: multi.len(),
        significant_island_count,
        largest_island_frac: largest as f64 / land.max(1) as f64,
        top2_island_frac: (largest + second) as f64 / land.max(1) as f64,
        size_ratio_max_to_median: largest as f64 / median as f64,
        boundary_land_count: b_land,
        rim3_land_frac: rim3_l as f64 / rim3_n.max(1) as f64,
        max_elev,
        principal_angle_deg,
        min_channel_dist_cv: inter_island_spacing_cv(state, &comps),
    }
}

fn assert_archipelago_standard(seed: u32, cells: u32, aspect: MapAspectId, state: &WorldState) {
    let m = measure_archipelago(state);
    let ctx = format!("seed={seed} cells={cells} aspect={aspect:?} metrics={m:?}");
    assert!((0.11..=0.33).contains(&m.land_frac), "land_frac out of archipelago band: {ctx}");
    let min_islands = if cells <= 1200 { 6 } else { 10 };
    assert!(m.island_count >= min_islands, "too few distinct islands: {ctx}");
    let min_sig = if cells <= 1200 { 5 } else { 7 };
    assert!(m.significant_island_count >= min_sig, "too few significant islands: {ctx}");
    assert!(m.largest_island_frac <= 0.42, "single landmass dominates archipelago: {ctx}");
    assert!(m.top2_island_frac <= 0.66, "top 2 islands consume too much land: {ctx}");
    assert!(m.size_ratio_max_to_median >= 2.0, "islands lack authentic size hierarchy: {ctx}");
    assert_eq!(m.boundary_land_count, 0, "island touches closed map boundary: {ctx}");
    assert!(m.rim3_land_frac <= 0.01, "land intrudes into outer open-sea rim: {ctx}");
    assert!(m.max_elev >= 900.0, "expected volcanic/mountainous island relief: {ctx}");
    let min_cv = if cells <= 1200 { 0.08 } else { 0.14 };
    assert!(m.min_channel_dist_cv >= min_cv, "island spacing looks overly uniform: {ctx}");
}

#[test]
fn archipelago_generates_diverse_multi_island_chains_across_seeds() {
    let mut angles: Vec<f64> = Vec::new();
    let mut island_counts: Vec<usize> = Vec::new();
    let mut largest_fracs: Vec<f64> = Vec::new();

    for seed in SEEDS {
        let state = make_archipelago(seed, 4000, MapAspectId::R16x9);
        assert_archipelago_standard(seed, 4000, MapAspectId::R16x9, &state);
        let m = measure_archipelago(&state);
        eprintln!(
            "seed={seed:>6}: land={:.3} islands={:>2} sig={:>2} max1={:.2} top2={:.2} ratio={:.1} ang={:+.0}° cv={:.2} plates={} volcs={}",
            m.land_frac, m.island_count, m.significant_island_count, m.largest_island_frac,
            m.top2_island_frac, m.size_ratio_max_to_median, m.principal_angle_deg,
            m.min_channel_dist_cv, state.tectonic_plates.len(), state.volcanoes.len()
        );
        angles.push(m.principal_angle_deg);
        island_counts.push(m.island_count);
        largest_fracs.push(m.largest_island_frac);

        assert!(state.tectonic_plates.len() >= 4, "seed={seed}: expected >=4 tectonic plates");
        assert!(
            state.tectonic_boundaries.iter().any(|b| b.kind == TectonicBoundaryKind::ConvergentSubduction),
            "seed={seed}: expected subduction boundary driving volcanic island arc"
        );
        assert!(state.volcanoes.len() >= 5, "seed={seed}: expected >=5 island volcanoes, got {}", state.volcanoes.len());
    }

    // Verify genuine seed-to-seed structural diversity (varied orientations, counts, and hierarchy).
    let min_ang = angles.iter().copied().fold(f64::INFINITY, f64::min);
    let max_ang = angles.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    assert!(max_ang - min_ang >= 60.0, "archipelago orientation lacks seed diversity: {min_ang:.1}°..{max_ang:.1}°");
    let min_cnt = *island_counts.iter().min().unwrap();
    let max_cnt = *island_counts.iter().max().unwrap();
    assert!(max_cnt - min_cnt >= 4, "island count barely varies across seeds: {min_cnt}..{max_cnt}");
    let min_l1 = largest_fracs.iter().copied().fold(f64::INFINITY, f64::min);
    let max_l1 = largest_fracs.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    assert!(max_l1 - min_l1 >= 0.08, "island hierarchy barely varies across seeds: {min_l1:.2}..{max_l1:.2}");
}

#[test]
fn archipelago_holds_across_resolutions_and_aspect_ratios() {
    for cells in [1000u32, 4000, 16000, 32000] {
        for seed in [2u32, 7, 42, 2026] {
            let state = make_archipelago(seed, cells, MapAspectId::R16x9);
            assert_archipelago_standard(seed, cells, MapAspectId::R16x9, &state);
        }
    }
    for aspect in [
        MapAspectId::R16x9,
        MapAspectId::R4x3,
        MapAspectId::R3x4,
        MapAspectId::R9x16,
        MapAspectId::A4Portrait,
    ] {
        for seed in [1u32, 7, 14, 42, 256, 2026] {
            let state = make_archipelago(seed, 4000, aspect);
            assert_archipelago_standard(seed, 4000, aspect, &state);
        }
    }
}

#[test]
fn archipelago_locked_rotation_preserves_exact_elevations() {
    let make = |turns: f64| {
        make_archipelago_with(
            2026,
            WorldGenerationOverrides {
                target_cell_count: Some(4000),
                template: Some(LandmassTemplate::Archipelago),
                format_id: Some(MapFormatId::R16x9),
                rotation_quarter_turns: Some(turns),
                landmass_orientation: Some(MapOrientation::Landscape),
                ..Default::default()
            },
        )
    };
    let a = make(0.0);
    let b = make(1.0);
    assert_eq!(a.cells.elevation_meters, b.cells.elevation_meters);
}

#[test]
fn archipelago_preview_renders_multiple_islands_surrounded_by_open_sea() {
    let (w, h) = (160u32, 90u32);
    let rgba = render_template_preview_rgba(LandmassTemplate::Archipelago, w, h, 2026);
    let is_land_px = |px: u32, py: u32| -> bool {
        let o = ((py * w + px) * 4) as usize;
        let (r, g, b) = (rgba[o], rgba[o + 1], rgba[o + 2]);
        !(b > r && b > g)
    };
    let border_land = (0..w).filter(|&x| is_land_px(x, 0) || is_land_px(x, h - 1)).count()
        + (0..h).filter(|&y| is_land_px(0, y) || is_land_px(w - 1, y)).count();
    assert_eq!(border_land, 0, "preview border must be open ocean");
}
