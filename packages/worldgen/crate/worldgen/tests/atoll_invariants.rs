//! Structural, bathymetric, geomorphological, and seed-diversity invariants for `atoll` (Epic #28).

use fmg_worldgen::core::{
    LandmassTemplate, MapAspectId, MapFormatId, MapOrientation, WorldGenerationOverrides, WorldState,
};
use fmg_worldgen::gen::hydrology::generate_climate_and_hydrology::generate_climate_and_hydrology;
use fmg_worldgen::gen::topology::generate_topology::generate_topology;
use fmg_worldgen::gen::topology::preview::render_template_preview_rgba;
use fmg_worldgen::gen::world::remap_world_geometry::initial_world_state;

const SEEDS: [u32; 20] = [
    1, 2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 37, 42, 77, 101, 256, 512, 777, 1337, 2026,
];

fn flood_fill_ocean_test(state: &mut WorldState) {
    let mesh = &state.mesh;
    let n = mesh.cell_count as usize;
    state.cells.waterbody_id.fill(-1);
    let mut q = Vec::new();
    for c in 0..n {
        if mesh.cell_boundary_flags[c] == 1 && state.cells.elevation_meters[c] < 0.0 {
            state.cells.waterbody_id[c] = 0;
            q.push(c);
        }
    }
    let mut head = 0;
    while head < q.len() {
        let u = q[head];
        head += 1;
        let s = mesh.cell_neighbor_offsets[u] as usize;
        let e = mesh.cell_neighbor_offsets[u + 1] as usize;
        for &nb in &mesh.cell_neighbor_ids[s..e] {
            let nb = nb as usize;
            if state.cells.elevation_meters[nb] < 0.0 && state.cells.waterbody_id[nb] != 0 {
                state.cells.waterbody_id[nb] = 0;
                q.push(nb);
            }
        }
    }
}

fn make_atoll_with(seed: u32, overrides: WorldGenerationOverrides) -> WorldState {
    let mut state = initial_world_state(seed as f64, &overrides);
    generate_topology(&mut state);
    flood_fill_ocean_test(&mut state);
    state
}

fn make_atoll(seed: u32, cells: u32, aspect: MapAspectId) -> WorldState {
    make_atoll_with(
        seed,
        WorldGenerationOverrides {
            target_cell_count: Some(cells),
            template: Some(LandmassTemplate::Atoll),
            aspect_preset: Some(aspect),
            ..Default::default()
        },
    )
}

#[derive(Debug)]
struct AtollMetrics {
    land_frac: f64,
    motu_count: usize,
    largest_motu_frac: f64,
    enclosed_lagoon_cells: usize,
    lagoon_to_land_ratio: f64,
    lagoon_median_elev: f64,
    abyss_median_elev: f64,
    land_relief_span: f64,
    max_land_elev: f64,
    boundary_land_count: usize,
    rim3_land_frac: f64,
    principal_angle_deg: f64,
    land_bbox_area: f64,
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

fn build_enclosed_grid(land_grid: &[bool], g: usize) -> Vec<bool> {
    let has_land_dir = |gx: usize, gy: usize, dx: isize, dy: isize| -> bool {
        let (mut x, mut y) = (gx as isize + dx, gy as isize + dy);
        while (0..g as isize).contains(&x) && (0..g as isize).contains(&y) {
            if land_grid[y as usize * g + x as usize] {
                return true;
            }
            x += dx;
            y += dy;
        }
        false
    };
    const DIRS: [(isize, isize); 8] = [(1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (-1, -1), (1, -1), (-1, 1)];
    let mut enclosed = vec![false; g * g];
    for gy in 0..g {
        for gx in 0..g {
            if !land_grid[gy * g + gx] && DIRS.iter().filter(|&&(dx, dy)| has_land_dir(gx, gy, dx, dy)).count() >= 5 {
                enclosed[gy * g + gx] = true;
            }
        }
    }
    enclosed
}

/// Counts open-ocean (`waterbody_id == 0`) submerged cells (`elev < 0`) that are enclosed between
/// dry land along horizontal, vertical, or diagonal sightlines on a resolution-matched grid.
fn measure_enclosed_lagoon(state: &WorldState) -> (usize, f64, f64) {
    let n = state.mesh.cell_count as usize;
    let g = ((n as f64).sqrt() * 0.52).round().clamp(16.0, 56.0) as usize;
    let cu = state.mesh.canonical_cell_u.as_ref().expect("canonical_cell_u");
    let cv = state.mesh.canonical_cell_v.as_ref().expect("canonical_cell_v");
    let elev = &state.cells.elevation_meters;
    let wb = &state.cells.waterbody_id;

    let mut land_grid = vec![false; g * g];
    for c in 0..n {
        if elev[c] >= 0.0 {
            let gx = ((cu[c] as f64 * g as f64).floor() as usize).min(g - 1);
            let gy = ((cv[c] as f64 * g as f64).floor() as usize).min(g - 1);
            land_grid[gy * g + gx] = true;
        }
    }
    let enclosed_bin = build_enclosed_grid(&land_grid, g);

    let mut lagoon_elevs: Vec<f64> = Vec::new();
    let mut abyss_elevs: Vec<f64> = Vec::new();
    for c in 0..n {
        let (u, v, e) = (cu[c] as f64, cv[c] as f64, elev[c] as f64);
        if e < 0.0 && wb[c] == 0 {
            let gx = ((u * g as f64).floor() as usize).min(g - 1);
            let gy = ((v * g as f64).floor() as usize).min(g - 1);
            if enclosed_bin[gy * g + gx] {
                lagoon_elevs.push(e);
            }
            if u.min(1.0 - u).min(v).min(1.0 - v) < 0.05 {
                abyss_elevs.push(e);
            }
        }
    }
    lagoon_elevs.sort_by(|a, b| a.total_cmp(b));
    abyss_elevs.sort_by(|a, b| a.total_cmp(b));
    let lag_med = lagoon_elevs.get(lagoon_elevs.len() / 2).copied().unwrap_or(0.0);
    let aby_med = abyss_elevs.get(abyss_elevs.len() / 2).copied().unwrap_or(0.0);
    (lagoon_elevs.len(), lag_med, aby_med)
}

fn principal_angle_deg(cu: &[f32], cv: &[f32], elev: &[f32], mean_u: f64, mean_v: f64) -> f64 {
    let (mut cxx, mut cyy, mut cxy) = (0.0_f64, 0.0_f64, 0.0_f64);
    for c in 0..elev.len() {
        if elev[c] >= 0.0 {
            let (du, dv) = (cu[c] as f64 - mean_u, cv[c] as f64 - mean_v);
            cxx += du * du;
            cyy += dv * dv;
            cxy += du * dv;
        }
    }
    (0.5 * (2.0 * cxy).atan2(cxx - cyy)).to_degrees()
}

fn measure_atoll(state: &WorldState) -> AtollMetrics {
    let n = state.mesh.cell_count as usize;
    let cu = state.mesh.canonical_cell_u.as_ref().expect("canonical_cell_u");
    let cv = state.mesh.canonical_cell_v.as_ref().expect("canonical_cell_v");
    let elev = &state.cells.elevation_meters;

    let (mut land, mut b_land, mut rim3_n, mut rim3_l) = (0usize, 0usize, 0usize, 0usize);
    let (mut sum_u, mut sum_v) = (0.0_f64, 0.0_f64);
    let (mut min_u, mut max_u, mut min_v, mut max_v) = (1.0_f64, 0.0_f64, 1.0_f64, 0.0_f64);
    let mut land_elevs: Vec<f64> = Vec::new();
    for c in 0..n {
        let (u, v) = (cu[c] as f64, cv[c] as f64);
        let is_land = elev[c] >= 0.0;
        if u.min(1.0 - u).min(v).min(1.0 - v) < 0.03 {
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
        min_u = min_u.min(u);
        max_u = max_u.max(u);
        min_v = min_v.min(v);
        max_v = max_v.max(v);
        if state.mesh.cell_boundary_flags[c] == 1 {
            b_land += 1;
        }
        land_elevs.push(elev[c] as f64);
    }
    land_elevs.sort_by(|a, b| a.total_cmp(b));
    let p10 = land_elevs.get(land_elevs.len() / 10).copied().unwrap_or(0.0);
    let p95 = land_elevs.get((land_elevs.len() * 95) / 100).copied().unwrap_or(0.0);
    let max_land_elev = land_elevs.last().copied().unwrap_or(0.0);
    let principal_angle_deg = principal_angle_deg(cu, cv, elev, sum_u / land.max(1) as f64, sum_v / land.max(1) as f64);

    let comps = collect_land_components(state);
    let motus: Vec<&Vec<usize>> = comps.iter().filter(|c| c.len() >= if n <= 1500 { 2 } else { 3 }).collect();
    let largest = motus.first().map(|c| c.len()).unwrap_or(0);
    let (enclosed_lagoon_cells, lagoon_median_elev, abyss_median_elev) = measure_enclosed_lagoon(state);

    AtollMetrics {
        land_frac: land as f64 / n as f64,
        motu_count: motus.len(),
        largest_motu_frac: largest as f64 / land.max(1) as f64,
        enclosed_lagoon_cells,
        lagoon_to_land_ratio: enclosed_lagoon_cells as f64 / land.max(1) as f64,
        lagoon_median_elev,
        abyss_median_elev,
        land_relief_span: p95 - p10,
        max_land_elev,
        boundary_land_count: b_land,
        rim3_land_frac: rim3_l as f64 / rim3_n.max(1) as f64,
        principal_angle_deg,
        land_bbox_area: (max_u - min_u).max(0.0) * (max_v - min_v).max(0.0),
    }
}

fn assert_atoll_standard(seed: u32, cells: u32, aspect: MapAspectId, state: &WorldState) {
    let m = measure_atoll(state);
    let ctx = format!("seed={seed} cells={cells} aspect={aspect:?} metrics={m:?}");
    assert!((0.032..=0.23).contains(&m.land_frac), "land_frac out of atoll range: {ctx}");
    let min_motus = if cells <= 1200 { 3 } else { 4 };
    assert!(m.motu_count >= min_motus, "atoll lacks motu fragmentation (solid blob?): {ctx}");
    assert!(m.largest_motu_frac <= 0.62, "single landmass dominates ring: {ctx}");
    assert!(
        m.enclosed_lagoon_cells > 0 && m.lagoon_to_land_ratio >= 0.35,
        "atoll lacks genuine submerged open-ocean central lagoon (flat island regression!): {ctx}"
    );
    assert!(
        (-190.0..=-8.0).contains(&m.lagoon_median_elev),
        "lagoon bathymetry must be shallow submerged sea (-190..-8 m): {ctx}"
    );
    assert!(
        m.abyss_median_elev <= -2000.0,
        "outer ocean must drop steeply to abyssal depth (<= -2000 m): {ctx}"
    );
    assert!(
        m.lagoon_median_elev - m.abyss_median_elev >= 1800.0,
        "insufficient shallow-lagoon vs abyssal-ocean bathymetry contrast: {ctx}"
    );
    assert!(m.land_relief_span >= 14.0, "atoll islands are overly flat pancakes: {ctx}");
    assert_eq!(m.boundary_land_count, 0, "atoll touches closed map boundary: {ctx}");
    assert!(m.rim3_land_frac <= 0.005, "atoll intrudes into outer open-ocean rim: {ctx}");
}

#[test]
fn atoll_generates_diverse_coral_atolls_with_genuine_submerged_lagoons() {
    let mut angles: Vec<f64> = Vec::new();
    let mut motu_counts: Vec<usize> = Vec::new();
    let mut bbox_areas: Vec<f64> = Vec::new();
    let mut low_coral_seeds = 0usize;
    let mut barrier_peak_seeds = 0usize;

    for seed in SEEDS {
        let state = make_atoll(seed, 4000, MapAspectId::R16x9);
        assert_atoll_standard(seed, 4000, MapAspectId::R16x9, &state);
        let m = measure_atoll(&state);
        eprintln!(
            "seed={seed:>4}: land={:.3} motus={:>2} max1={:.2} lag/land={:.2} lag_m={:.0} aby_m={:.0} relief={:.0}m max_e={:.0}m ang={:+.0}° bbox={:.2}",
            m.land_frac, m.motu_count, m.largest_motu_frac, m.lagoon_to_land_ratio,
            m.lagoon_median_elev, m.abyss_median_elev, m.land_relief_span, m.max_land_elev,
            m.principal_angle_deg, m.land_bbox_area
        );
        angles.push(m.principal_angle_deg);
        motu_counts.push(m.motu_count);
        bbox_areas.push(m.land_bbox_area);
        if m.max_land_elev <= 240.0 {
            low_coral_seeds += 1;
        }
        if m.max_land_elev >= 340.0 {
            barrier_peak_seeds += 1;
        }
    }

    let min_ang = angles.iter().copied().fold(f64::INFINITY, f64::min);
    let max_ang = angles.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    assert!(max_ang - min_ang >= 70.0, "atoll orientation lacks diversity: {min_ang:.1}°..{max_ang:.1}°");
    let min_m = *motu_counts.iter().min().unwrap();
    let max_m = *motu_counts.iter().max().unwrap();
    assert!(max_m - min_m >= 5, "motu count barely varies across seeds: {min_m}..{max_m}");
    let min_bb = bbox_areas.iter().copied().fold(f64::INFINITY, f64::min);
    let max_bb = bbox_areas.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    assert!(max_bb - min_bb >= 0.14, "atoll spatial extent lacks diversity: {min_bb:.2}..{max_bb:.2}");
    assert!(low_coral_seeds >= 10, "expected mostly low coral atolls, got {low_coral_seeds}");
    assert!(barrier_peak_seeds >= 2, "expected barrier-reef volcanic-remnant variants, got {barrier_peak_seeds}");
}

#[test]
fn atoll_holds_across_resolutions_aspects_and_full_hydrology() {
    for cells in [1000u32, 4000, 16000, 32000] {
        for seed in [1u32, 7, 42, 2026] {
            let state = make_atoll(seed, cells, MapAspectId::R16x9);
            assert_atoll_standard(seed, cells, MapAspectId::R16x9, &state);
        }
    }
    for aspect in [
        MapAspectId::R16x9,
        MapAspectId::R4x3,
        MapAspectId::R3x4,
        MapAspectId::R9x16,
        MapAspectId::A4Portrait,
    ] {
        for seed in [1u32, 5, 19, 42, 77, 2026] {
            let state = make_atoll(seed, 4000, aspect);
            assert_atoll_standard(seed, 4000, aspect, &state);
        }
    }
    // Verify post-hydrology worlds preserve open-ocean lagoons without turning them into land
    for seed in [1u32, 7, 19, 42, 2026] {
        let mut state = initial_world_state(
            seed as f64,
            &WorldGenerationOverrides {
                target_cell_count: Some(8000),
                template: Some(LandmassTemplate::Atoll),
                aspect_preset: Some(MapAspectId::R16x9),
                ..Default::default()
            },
        );
        generate_topology(&mut state);
        generate_climate_and_hydrology(&mut state);
        assert_atoll_standard(seed, 8000, MapAspectId::R16x9, &state);
    }
}

#[test]
fn atoll_locked_rotation_preserves_exact_elevations_and_preview_border_is_ocean() {
    let make = |turns: f64| {
        make_atoll_with(
            2026,
            WorldGenerationOverrides {
                target_cell_count: Some(4000),
                template: Some(LandmassTemplate::Atoll),
                format_id: Some(MapFormatId::R16x9),
                rotation_quarter_turns: Some(turns),
                landmass_orientation: Some(MapOrientation::Landscape),
                ..Default::default()
            },
        )
    };
    assert_eq!(make(0.0).cells.elevation_meters, make(1.0).cells.elevation_meters);

    let (w, h) = (160u32, 90u32);
    let rgba = render_template_preview_rgba(LandmassTemplate::Atoll, w, h, 2026);
    let is_land_px = |px: u32, py: u32| -> bool {
        let o = ((py * w + px) * 4) as usize;
        let (r, g, b) = (rgba[o], rgba[o + 1], rgba[o + 2]);
        !(b > r && b > g)
    };
    let border_land = (0..w).filter(|&x| is_land_px(x, 0) || is_land_px(x, h - 1)).count()
        + (0..h).filter(|&y| is_land_px(0, y) || is_land_px(w - 1, y)).count();
    assert_eq!(border_land, 0, "preview border must be open ocean");
}
