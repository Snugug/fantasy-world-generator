//! Structural, tectonic, and diversity invariants for the `mediterranean` / `inland-sea` template (#60).

use fmg_worldgen::core::{
    lon_lat_to_mercator_normalized, LandmassTemplate, MapAspectId, MapFormatId, MapOrientation,
    WorldGenerationOverrides, WorldState,
};
use fmg_worldgen::gen::hydrology::major_basins::hydrology_major_basins;
use fmg_worldgen::gen::topology::generate_topology::generate_topology;
use fmg_worldgen::gen::topology::preview::render_template_preview_rgba;
use fmg_worldgen::gen::world::remap_world_geometry::initial_world_state;

const SEEDS: [u32; 24] = [
    1, 2, 3, 5, 7, 11, 13, 17, 23, 29, 37, 42, 53, 67, 79, 101, 137, 211, 256, 409, 777, 1024, 2026, 424_242,
];

fn make_med_with(seed: u32, overrides: WorldGenerationOverrides) -> WorldState {
    let mut state = initial_world_state(seed as f64, &overrides);
    generate_topology(&mut state);
    state
}

fn make_med(seed: u32, cells: u32, aspect: MapAspectId) -> WorldState {
    make_med_with(
        seed,
        WorldGenerationOverrides {
            target_cell_count: Some(cells),
            template: Some(LandmassTemplate::Mediterranean),
            aspect_preset: Some(aspect),
            ..Default::default()
        },
    )
}

fn screen_uv(state: &WorldState) -> (Vec<f32>, Vec<f32>) {
    let b = &state.meta.bounds;
    let [nx_min, ny_south] = lon_lat_to_mercator_normalized(b.min_lon, b.min_lat);
    let [nx_max, ny_north] = lon_lat_to_mercator_normalized(b.max_lon, b.max_lat);
    let inv_x = 1.0 / (nx_max - nx_min);
    let inv_y = 1.0 / (ny_north - ny_south);
    let n = state.mesh.cell_count as usize;
    let mut su = Vec::with_capacity(n);
    let mut sv = Vec::with_capacity(n);
    for c in 0..n {
        let [nx, ny] = lon_lat_to_mercator_normalized(state.mesh.cell_lon[c] as f64, state.mesh.cell_lat[c] as f64);
        su.push(((nx - nx_min) * inv_x).clamp(0.0, 1.0) as f32);
        sv.push(((ny - ny_south) * inv_y).clamp(0.0, 1.0) as f32);
    }
    (su, sv)
}

#[derive(Debug)]
struct MedMetrics {
    land_frac: f64,
    sea_frac: f64,
    interior_sea_frac: f64,
    dom_sea_share: f64,
    border_land_frac: f64,
    edge_land: [f64; 4], // [W, E, S, N]
    opening_count: usize,
    opening_edges: [bool; 4], // [W, E, S, N]
    max_opening_frac: f64,
    island_count: usize,
    lowland_frac: f64,
    max_elev: f32,
    sea_grid: [bool; 256], // 16x16 coarse sea mask for diversity measurement
}

fn collect_perimeter_ring(state: &WorldState, su: &[f32], sv: &[f32]) -> (Vec<(f64, bool, usize)>, [f64; 4], f64) {
    let mesh = &state.mesh;
    let elev = &state.cells.elevation_meters;
    let mut ring: Vec<(f64, bool, usize)> = Vec::new();
    let (mut edge_tot, mut edge_land) = ([0usize; 4], [0usize; 4]);
    for c in 0..mesh.cell_count as usize {
        if mesh.cell_boundary_flags[c] != 1 {
            continue;
        }
        let (u, v, is_land) = (su[c] as f64, sv[c] as f64, elev[c] >= 0.0);
        let d = [u, 1.0 - u, v, 1.0 - v];
        let edge_idx = d.iter().enumerate().min_by(|a, b| a.1.total_cmp(b.1)).unwrap().0;
        edge_tot[edge_idx] += 1;
        if is_land {
            edge_land[edge_idx] += 1;
        }
        let t = match edge_idx {
            0 => v,
            3 => 1.0 + u,
            1 => 2.0 + (1.0 - v),
            _ => 3.0 + (1.0 - u),
        };
        ring.push((t, !is_land, edge_idx));
    }
    ring.sort_by(|a, b| a.0.total_cmp(&b.0));
    let total_land = edge_land.iter().sum::<usize>() as f64;
    let border_land_frac = total_land / ring.len().max(1) as f64;
    let edge_fracs = [
        edge_land[0] as f64 / edge_tot[0].max(1) as f64,
        edge_land[1] as f64 / edge_tot[1].max(1) as f64,
        edge_land[2] as f64 / edge_tot[2].max(1) as f64,
        edge_land[3] as f64 / edge_tot[3].max(1) as f64,
    ];
    (ring, edge_fracs, border_land_frac)
}

/// Counts distinct contiguous water openings along the map perimeter and which edges they touch.
fn measure_perimeter_openings(state: &WorldState, su: &[f32], sv: &[f32]) -> (usize, [bool; 4], f64, [f64; 4], f64) {
    let (ring, edge_fracs, border_land_frac) = collect_perimeter_ring(state, su, sv);
    let m = ring.len();
    if m == 0 || ring.iter().all(|x| !x.1) {
        return (0, [false; 4], 0.0, edge_fracs, border_land_frac);
    }
    let start = ring.iter().position(|x| !x.1).unwrap_or(0);
    let (mut opening_count, mut opening_edges, mut max_run, mut i) = (0usize, [false; 4], 0usize, 0usize);
    while i < m {
        if ring[(start + i) % m].1 {
            let (mut run, mut edges_hit) = (0usize, [false; 4]);
            while i < m && ring[(start + i) % m].1 {
                edges_hit[ring[(start + i) % m].2] = true;
                run += 1;
                i += 1;
            }
            if run >= 2 {
                opening_count += 1;
                max_run = max_run.max(run);
                for k in 0..4 {
                    opening_edges[k] |= edges_hit[k];
                }
            }
        } else {
            i += 1;
        }
    }
    (opening_count, opening_edges, max_run as f64 / (m as f64 / 4.0).max(1.0), edge_fracs, border_land_frac)
}

/// Counts interior multi-cell islands (land components >= 2 cells not touching the map boundary)
/// and dominant connected sea fraction.
fn measure_components(state: &WorldState) -> (f64, usize) {
    let mesh = &state.mesh;
    let n = mesh.cell_count as usize;
    let elev = &state.cells.elevation_meters;
    let mut seen = vec![false; n];
    let mut total_sea = 0usize;
    let mut max_sea = 0usize;
    let mut islands = 0usize;

    for c in 0..n {
        let is_sea = elev[c] < 0.0;
        if is_sea {
            total_sea += 1;
        }
        if seen[c] {
            continue;
        }
        let mut q = vec![c];
        seen[c] = true;
        let mut touches_edge = mesh.cell_boundary_flags[c] == 1;
        let mut head = 0;
        while head < q.len() {
            let u = q[head];
            head += 1;
            let s = mesh.cell_neighbor_offsets[u] as usize;
            let e = mesh.cell_neighbor_offsets[u + 1] as usize;
            for &nb in &mesh.cell_neighbor_ids[s..e] {
                let nb = nb as usize;
                if !seen[nb] && (elev[nb] < 0.0) == is_sea {
                    seen[nb] = true;
                    touches_edge |= mesh.cell_boundary_flags[nb] == 1;
                    q.push(nb);
                }
            }
        }
        if is_sea {
            max_sea = max_sea.max(q.len());
        } else if !touches_edge && q.len() >= 2 {
            islands += 1;
        }
    }
    (max_sea as f64 / total_sea.max(1) as f64, islands)
}

fn measure_med(state: &WorldState) -> MedMetrics {
    let n = state.mesh.cell_count as usize;
    let (su, sv) = screen_uv(state);
    let elev = &state.cells.elevation_meters;
    let (mut land, mut lowland, mut max_elev) = (0usize, 0usize, f32::NEG_INFINITY);
    let (mut int_tot, mut int_sea) = (0usize, 0usize);
    let mut grid_tot = [0u32; 256];
    let mut grid_sea = [0u32; 256];

    for c in 0..n {
        let is_land = elev[c] >= 0.0;
        let gx = ((su[c] as f64 * 16.0).floor() as usize).min(15);
        let gy = ((sv[c] as f64 * 16.0).floor() as usize).min(15);
        grid_tot[gy * 16 + gx] += 1;
        if (0.16..=0.84).contains(&su[c]) && (0.16..=0.84).contains(&sv[c]) {
            int_tot += 1;
            if !is_land {
                int_sea += 1;
            }
        }
        if is_land {
            land += 1;
            if elev[c] < 600.0 {
                lowland += 1;
            }
            max_elev = max_elev.max(elev[c]);
        } else {
            grid_sea[gy * 16 + gx] += 1;
        }
    }
    let mut sea_grid = [false; 256];
    for i in 0..256 {
        sea_grid[i] = grid_tot[i] > 0 && grid_sea[i] * 2 >= grid_tot[i];
    }
    let (opening_count, opening_edges, max_opening_frac, edge_land, border_land_frac) =
        measure_perimeter_openings(state, &su, &sv);
    let (dom_sea_share, island_count) = measure_components(state);
    MedMetrics {
        land_frac: land as f64 / n as f64,
        sea_frac: (n - land) as f64 / n as f64,
        interior_sea_frac: int_sea as f64 / int_tot.max(1) as f64,
        dom_sea_share,
        border_land_frac,
        edge_land,
        opening_count,
        opening_edges,
        max_opening_frac,
        island_count,
        lowland_frac: lowland as f64 / land.max(1) as f64,
        max_elev,
        sea_grid,
    }
}

fn jaccard_distance(a: &[bool; 256], b: &[bool; 256]) -> f64 {
    let (mut inter, mut uni) = (0usize, 0usize);
    for i in 0..256 {
        if a[i] && b[i] {
            inter += 1;
        }
        if a[i] || b[i] {
            uni += 1;
        }
    }
    if uni == 0 { 0.0 } else { 1.0 - inter as f64 / uni as f64 }
}

fn assert_med_standard(seed: u32, cells: u32, aspect: MapAspectId, state: &WorldState) -> MedMetrics {
    let m = measure_med(state);
    let ctx = format!("seed={seed} cells={cells} aspect={aspect:?} land={:.3} sea={:.3} int_sea={:.3} dom_sea={:.3} border_land={:.3} edges={:?} openings={} max_open={:.3} islands={} lowland={:.3} max_e={:.0}",
        m.land_frac, m.sea_frac, m.interior_sea_frac, m.dom_sea_share, m.border_land_frac,
        m.edge_land, m.opening_count, m.max_opening_frac, m.island_count, m.lowland_frac, m.max_elev);
    assert!((0.40..=0.72).contains(&m.land_frac), "land_frac out of range: {ctx}");
    assert!(m.interior_sea_frac >= 0.25, "central sea too small: {ctx}");
    assert!(m.dom_sea_share >= 0.85, "sea fragmented/severed: {ctx}");
    assert!(m.border_land_frac >= 0.45, "framing continents fail to enclose map edges: {ctx}");
    let framed_edges = m.edge_land.iter().filter(|&&f| f >= 0.35).count();
    assert!(framed_edges >= 3, "expected >=3 land-framed edges: {ctx}");
    assert!(m.lowland_frac >= 0.35, "expected broad continental lowlands: {ctx}");
    assert!(m.max_elev >= 1200.0, "expected alpine mountain rims: {ctx}");
    assert!(state.tectonic_plates.len() >= 5, "expected >=5 tectonic plates: {ctx}");
    assert!(state.volcanoes.len() >= 4, "expected >=4 volcanoes: {ctx}");
    m
}

#[test]
fn mediterranean_diversity_and_invariants_across_24_seeds() {
    let mut grids: Vec<[bool; 256]> = Vec::new();
    let (mut zero_open, mut one_open, mut two_open) = (0usize, 0usize, 0usize);
    let mut edge_hits = [0usize; 4];
    let (mut narrow_cnt, mut wide_cnt) = (0usize, 0usize);
    let mut total_islands = 0usize;

    for seed in SEEDS {
        let mut state = make_med(seed, 4000, MapAspectId::R16x9);
        let m = assert_med_standard(seed, 4000, MapAspectId::R16x9, &state);
        // Verify hydrology_major_basins (flood_fill_ocean) preserves the full basin sea on both open & landlocked seeds
        hydrology_major_basins(&mut state);
        let ocean_cells = state.cells.waterbody_id.iter().filter(|&&w| w == 0).count();
        let ocean_frac = ocean_cells as f64 / state.mesh.cell_count as f64;
        eprintln!(
            "seed={seed:>6} land={:.2} sea={:.2} ocean_wb={:.2} open={} edges={:?} max_w={:.2} isl={} plates={} volc={}",
            m.land_frac, m.sea_frac, ocean_frac, m.opening_count, m.opening_edges, m.max_opening_frac,
            m.island_count, state.tectonic_plates.len(), state.volcanoes.len()
        );
        assert!(ocean_frac >= 0.24, "seed={seed}: flood_fill_ocean collapsed sea to {ocean_frac:.3}");

        match m.opening_count {
            0 => zero_open += 1,
            1 => one_open += 1,
            _ => two_open += 1,
        }
        for k in 0..4 {
            if m.opening_edges[k] {
                edge_hits[k] += 1;
            }
        }
        if m.opening_count > 0 {
            if m.max_opening_frac <= 0.22 {
                narrow_cnt += 1;
            }
            if m.max_opening_frac >= 0.24 {
                wide_cnt += 1;
            }
        }
        total_islands += m.island_count;
        grids.push(m.sea_grid);
    }

    assert!(one_open >= 8, "expected single-strait seeds, got {one_open}");
    assert!(two_open >= 3, "expected dual-strait seeds, got {two_open}");
    assert!(zero_open >= 1, "expected landlocked sea seeds, got {zero_open}");
    for (k, &hits) in edge_hits.iter().enumerate() {
        assert!(hits >= 2, "expected openings on all 4 edges (W/E/S/N), edge {k} had {hits} hits ({edge_hits:?})");
    }
    assert!(narrow_cnt >= 4 && wide_cnt >= 3, "expected both narrow and wide openings, got narrow={narrow_cnt} wide={wide_cnt}");
    assert!(
        total_islands >= SEEDS.len() * 2,
        "expected rich island presence across seeds, got avg {:.2}/seed",
        total_islands as f64 / SEEDS.len() as f64
    );

    let mut sum_j = 0.0;
    let mut pairs = 0usize;
    for i in 0..grids.len() {
        for j in (i + 1)..grids.len() {
            sum_j += jaccard_distance(&grids[i], &grids[j]);
            pairs += 1;
        }
    }
    let avg_j = sum_j / pairs as f64;
    assert!(avg_j >= 0.34, "expected strong structural diversity across seeds, avg Jaccard distance = {avg_j:.3}");
}

#[test]
fn mediterranean_holds_across_aspect_ratios_resolutions_and_locked_rotation() {
    for aspect in [
        MapAspectId::R16x9,
        MapAspectId::R4x3,
        MapAspectId::R3x4,
        MapAspectId::R9x16,
        MapAspectId::A4Portrait,
    ] {
        for seed in [7u32, 42, 101, 256, 2026] {
            let state = make_med(seed, 4000, aspect);
            assert_med_standard(seed, 4000, aspect, &state);
        }
    }
    for cells in [1000u32, 4000, 16000] {
        for seed in [7u32, 42, 2026] {
            let state = make_med(seed, cells, MapAspectId::R16x9);
            assert_med_standard(seed, cells, MapAspectId::R16x9, &state);
        }
    }
    // Locked 90° rotation preserves bit-for-bit elevations
    let make_rot = |turns: f64| {
        make_med_with(
            2026,
            WorldGenerationOverrides {
                target_cell_count: Some(4000),
                template: Some(LandmassTemplate::Mediterranean),
                format_id: Some(MapFormatId::R16x9),
                rotation_quarter_turns: Some(turns),
                landmass_orientation: Some(MapOrientation::Landscape),
                ..Default::default()
            },
        )
    };
    assert_eq!(make_rot(0.0).cells.elevation_meters, make_rot(1.0).cells.elevation_meters);
    // Preview RGBA renders cleanly across landscape, square, and portrait dimensions
    let rgba_l = render_template_preview_rgba(LandmassTemplate::Mediterranean, 160, 90, 42);
    let rgba_s = render_template_preview_rgba(LandmassTemplate::Mediterranean, 128, 128, 42);
    let rgba_p = render_template_preview_rgba(LandmassTemplate::Mediterranean, 90, 160, 42);
    assert_eq!(rgba_l.len(), 160 * 90 * 4);
    assert_eq!(rgba_s.len(), 128 * 128 * 4);
    assert_eq!(rgba_p.len(), 90 * 160 * 4);
}
