//! Structural and paleogeographic invariants for the `old-world` landmass template (#57).

use fmg_worldgen::core::{
    lon_lat_to_mercator_normalized, LandmassTemplate, MapAspectId, MapFormatId, MapOrientation, TectonicBoundaryKind,
    WorldGenerationOverrides, WorldState,
};
use fmg_worldgen::gen::topology::generate_topology::generate_topology;
use fmg_worldgen::gen::topology::preview::render_template_preview_rgba;
use fmg_worldgen::gen::world::remap_world_geometry::initial_world_state;

const SEEDS: [u32; 16] = [1, 2, 3, 7, 13, 14, 21, 41, 42, 77, 99, 101, 256, 777, 2026, 328_923];

fn make_old_world_with(seed: u32, overrides: WorldGenerationOverrides) -> WorldState {
    let mut state = initial_world_state(seed as f64, &overrides);
    generate_topology(&mut state);
    state
}

fn make_old_world(seed: u32, cells: u32, aspect: MapAspectId) -> WorldState {
    make_old_world_with(
        seed,
        WorldGenerationOverrides {
            target_cell_count: Some(cells),
            template: Some(LandmassTemplate::OldWorld),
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
struct OldWorldMetrics {
    land_frac: f64,
    anchored_edge_land_frac: f64,
    ocean_edge_land_frac: f64,
    anchored_edge_max_gap_frac: f64,
    anchored_strip5_land_frac: f64,
    ocean_strip10_land_frac: f64,
    north_edge_land_frac: f64,
    south_edge_land_frac: f64,
    dominant_comp_frac: f64,
    dominant_touches_anchor: bool,
    island_count: usize,
    mid_coast_reach: f64,
    flank_coast_reach: f64,
    lowland_frac: f64,
    mountain_frac: f64,
    max_elev: f32,
}

/// An edge cell: its position along the edge, whether it is land, and its index.
type EdgeCell = (f32, bool, usize);

fn edge_fractions(state: &WorldState, su: &[f32], sv: &[f32]) -> (Vec<EdgeCell>, Vec<EdgeCell>, f64, f64) {
    let mesh = &state.mesh;
    let elev = &state.cells.elevation_meters;
    let (mut west, mut east) = (Vec::new(), Vec::new());
    let (mut n_tot, mut n_land, mut s_tot, mut s_land) = (0usize, 0usize, 0usize, 0usize);
    for c in 0..mesh.cell_count as usize {
        if mesh.cell_boundary_flags[c] != 1 {
            continue;
        }
        let (u, v, is_land) = (su[c], sv[c], elev[c] >= 0.0);
        let min_d = u.min(1.0 - u).min(v).min(1.0 - v);
        if u == min_d || u < 0.025 {
            west.push((v, is_land, c));
        }
        if (1.0 - u) == min_d || u > 0.975 {
            east.push((v, is_land, c));
        }
        if (1.0 - v) == min_d || v > 0.975 {
            n_tot += 1;
            if is_land {
                n_land += 1;
            }
        }
        if v == min_d || v < 0.025 {
            s_tot += 1;
            if is_land {
                s_land += 1;
            }
        }
    }
    (west, east, n_land as f64 / n_tot.max(1) as f64, s_land as f64 / s_tot.max(1) as f64)
}

fn dominant_component(state: &WorldState) -> (Vec<i32>, i32, usize, usize) {
    let mesh = &state.mesh;
    let n = mesh.cell_count as usize;
    let elev = &state.cells.elevation_meters;
    let mut comp = vec![-1i32; n];
    let (mut best_id, mut best_size, mut next_id, mut island_count) = (-1i32, 0usize, 0i32, 0usize);
    for c in 0..n {
        if elev[c] < 0.0 || comp[c] != -1 {
            continue;
        }
        let cid = next_id;
        next_id += 1;
        let mut q = vec![c];
        comp[c] = cid;
        let mut head = 0;
        while head < q.len() {
            let u = q[head];
            head += 1;
            let s = mesh.cell_neighbor_offsets[u] as usize;
            let e = mesh.cell_neighbor_offsets[u + 1] as usize;
            for &nb in &mesh.cell_neighbor_ids[s..e] {
                let nb = nb as usize;
                if comp[nb] == -1 && elev[nb] >= 0.0 {
                    comp[nb] = cid;
                    q.push(nb);
                }
            }
        }
        if q.len() >= 2 {
            island_count += 1;
        }
        if q.len() > best_size {
            best_size = q.len();
            best_id = cid;
        }
    }
    (comp, best_id, best_size, island_count.saturating_sub(1))
}

fn max_interior_water_gap(cells: &mut [(f32, bool, usize)]) -> f64 {
    cells.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mid: Vec<&(f32, bool, usize)> = cells.iter().filter(|x| x.0 >= 0.08 && x.0 <= 0.92).collect();
    let (mut cur, mut best) = (0usize, 0usize);
    for item in &mid {
        if !item.1 {
            cur += 1;
            best = best.max(cur);
        } else {
            cur = 0;
        }
    }
    if mid.is_empty() { 1.0 } else { best as f64 / mid.len() as f64 }
}

fn coast_reach_profile(sv: &[f32], comp: &[i32], dom_id: i32) -> (f64, f64) {
    let (mut mid_n, mut mid_l, mut flk_n, mut flk_l) = (0usize, 0usize, 0usize, 0usize);
    for (c, &v) in sv.iter().enumerate() {
        let in_dom = comp[c] == dom_id;
        if (0.35..=0.65).contains(&v) {
            mid_n += 1;
            if in_dom { mid_l += 1; }
        } else {
            flk_n += 1;
            if in_dom { flk_l += 1; }
        }
    }
    (mid_l as f64 / mid_n.max(1) as f64, flk_l as f64 / flk_n.max(1) as f64)
}

fn measure_old_world(state: &WorldState) -> OldWorldMetrics {
    let n = state.mesh.cell_count as usize;
    let (su, sv) = screen_uv(state);
    let elev = &state.cells.elevation_meters;
    let (mut land, mut lowland, mut mountain, mut max_elev) = (0usize, 0usize, 0usize, f32::NEG_INFINITY);
    let (mut w10_n, mut w10_l, mut e10_n, mut e10_l) = (0usize, 0usize, 0usize, 0usize);
    let (mut w5_n, mut w5_l, mut e5_n, mut e5_l) = (0usize, 0usize, 0usize, 0usize);
    for c in 0..n {
        let (u, e, is_land) = (su[c], elev[c], elev[c] >= 0.0);
        if u < 0.10 { w10_n += 1; if is_land { w10_l += 1; } }
        if u > 0.90 { e10_n += 1; if is_land { e10_l += 1; } }
        if u < 0.05 { w5_n += 1; if is_land { w5_l += 1; } }
        if u > 0.95 { e5_n += 1; if is_land { e5_l += 1; } }
        if !is_land { continue; }
        land += 1;
        if e < 600.0 { lowland += 1; }
        if e >= 1200.0 { mountain += 1; }
        max_elev = max_elev.max(e);
    }
    let anchor_east = (e10_l as f64 / e10_n.max(1) as f64) >= (w10_l as f64 / w10_n.max(1) as f64);
    let (mut west, mut east, north_edge_land_frac, south_edge_land_frac) = edge_fractions(state, &su, &sv);
    let frac = |xs: &[(f32, bool, usize)]| xs.iter().filter(|x| x.1).count() as f64 / xs.len().max(1) as f64;
    let (anchor_cells, ocean_cells, anchored_strip5_land_frac, ocean_strip10_land_frac) = if anchor_east {
        (&mut east, &west, e5_l as f64 / e5_n.max(1) as f64, w10_l as f64 / w10_n.max(1) as f64)
    } else {
        (&mut west, &east, w5_l as f64 / w5_n.max(1) as f64, e10_l as f64 / e10_n.max(1) as f64)
    };
    let anchored_edge_land_frac = frac(anchor_cells);
    let ocean_edge_land_frac = frac(ocean_cells);
    let anchored_edge_max_gap_frac = max_interior_water_gap(anchor_cells);
    let (comp, dom_id, dom_size, island_count) = dominant_component(state);
    let dominant_touches_anchor = anchor_cells.iter().any(|&(_, is_land, c)| is_land && comp[c] == dom_id);
    let (mid_coast_reach, flank_coast_reach) = coast_reach_profile(&sv, &comp, dom_id);
    OldWorldMetrics {
        land_frac: land as f64 / n as f64,
        anchored_edge_land_frac,
        ocean_edge_land_frac,
        anchored_edge_max_gap_frac,
        anchored_strip5_land_frac,
        ocean_strip10_land_frac,
        north_edge_land_frac,
        south_edge_land_frac,
        dominant_comp_frac: dom_size as f64 / land.max(1) as f64,
        dominant_touches_anchor,
        island_count,
        mid_coast_reach,
        flank_coast_reach,
        lowland_frac: lowland as f64 / land.max(1) as f64,
        mountain_frac: mountain as f64 / land.max(1) as f64,
        max_elev,
    }
}

fn assert_old_world_standard(seed: u32, cells: u32, aspect: MapAspectId, state: &WorldState) {
    let m = measure_old_world(state);
    let ctx = format!("seed={seed} cells={cells} aspect={aspect:?} metrics={m:?}");
    assert!((0.34..=0.58).contains(&m.land_frac), "land_frac out of range: {ctx}");
    assert!(m.anchored_edge_land_frac >= 0.90, "anchored edge has water gap: {ctx}");
    assert!(m.anchored_strip5_land_frac >= 0.92, "anchored 5% strip has water gap: {ctx}");
    assert!(m.anchored_edge_max_gap_frac <= 0.08, "contiguous water gap on anchored edge: {ctx}");
    assert!(m.ocean_edge_land_frac <= 0.02, "opposite ocean edge has stray land: {ctx}");
    assert!(m.ocean_strip10_land_frac <= 0.06, "opposite ocean margin not open: {ctx}");
    assert!(m.north_edge_land_frac >= 0.10, "northern continental flank fails to reach edge: {ctx}");
    assert!(m.south_edge_land_frac >= 0.10, "southern continental flank fails to reach edge: {ctx}");
    assert!(
        m.north_edge_land_frac + m.south_edge_land_frac >= 0.45,
        "combined north/south flanks too narrow: {ctx}"
    );
    assert!(m.dominant_touches_anchor, "main continent does not touch anchored edge: {ctx}");
    assert!(m.dominant_comp_frac >= 0.70, "main continent fragmented: {ctx}");
    assert!(m.lowland_frac >= 0.45, "expected broad continental lowlands: {ctx}");
    assert!(m.mountain_frac >= 0.01 && m.mountain_frac <= 0.30, "mountain relief out of band: {ctx}");
    assert!(m.max_elev >= 1400.0, "expected alpine collisional relief: {ctx}");
}

#[test]
fn old_world_meets_open_boundary_standard_across_seeds() {
    let mut protruding_mid_count = 0usize;
    let mut indented_mid_count = 0usize;
    let mut total_islands = 0usize;
    for seed in SEEDS {
        let state = make_old_world(seed, 4000, MapAspectId::R16x9);
        assert_old_world_standard(seed, 4000, MapAspectId::R16x9, &state);
        let m = measure_old_world(&state);
        if m.mid_coast_reach > m.flank_coast_reach + 0.03 {
            protruding_mid_count += 1;
        } else if m.flank_coast_reach > m.mid_coast_reach + 0.03 {
            indented_mid_count += 1;
        }
        total_islands += m.island_count;
        assert!(state.tectonic_plates.len() >= 6, "seed={seed}: expected >=6 plates");
        let has_collision = state.tectonic_boundaries.iter().any(|b| b.kind == TectonicBoundaryKind::ConvergentCollision);
        assert!(has_collision, "seed={seed}: expected interior continent-continent collision suture");
        assert!(state.volcanoes.len() >= 6, "seed={seed}: expected >=6 volcanoes, got {}", state.volcanoes.len());
    }
    // Verify genuine coastal silhouette diversity (not every seed is a central bay / mouth)
    assert!(
        protruding_mid_count >= 3 && indented_mid_count >= 3,
        "expected diverse coastal silhouettes (protruding capes & bays), got protruding={protruding_mid_count}, indented={indented_mid_count}"
    );
    // Verify offshore islands & archipelago chains across seeds (average >= 3 multi-cell islands)
    assert!(
        total_islands >= SEEDS.len() * 3,
        "expected offshore islands & island chains across seeds, got avg {:.2}/seed",
        total_islands as f64 / SEEDS.len() as f64
    );
}

#[test]
fn old_world_holds_across_preview_standard_and_full_resolutions() {
    for cells in [1000u32, 4000, 16000, 32000] {
        for seed in [1u32, 2, 256, 777, 2026] {
            let state = make_old_world(seed, cells, MapAspectId::R16x9);
            assert_old_world_standard(seed, cells, MapAspectId::R16x9, &state);
        }
    }
}

#[test]
fn old_world_holds_across_landscape_and_portrait_orientations() {
    // Native portrait Sword Coast across 16 seeds (including 328923)
    for seed in SEEDS {
        let state = make_old_world(seed, 4000, MapAspectId::R9x16);
        assert_old_world_standard(seed, 4000, MapAspectId::R9x16, &state);
    }
    // Native landscape (turns 0, 2) and native portrait (turns 1, 3) across formats
    for (format, turns, aspect) in [
        (MapFormatId::R16x9, 0.0, MapAspectId::R16x9),
        (MapFormatId::R16x9, 2.0, MapAspectId::R16x9),
        (MapFormatId::R16x9, 1.0, MapAspectId::R9x16),
        (MapFormatId::R16x9, 3.0, MapAspectId::R9x16),
        (MapFormatId::R4x3, 0.0, MapAspectId::R4x3),
        (MapFormatId::R4x3, 1.0, MapAspectId::R3x4),
        (MapFormatId::A4, 1.0, MapAspectId::A4Portrait),
    ] {
        for seed in [1u32, 14, 42, 777, 2026, 328_923] {
            let state = make_old_world_with(
                seed,
                WorldGenerationOverrides {
                    target_cell_count: Some(4000),
                    template: Some(LandmassTemplate::OldWorld),
                    format_id: Some(format),
                    rotation_quarter_turns: Some(turns),
                    ..Default::default()
                },
            );
            assert_old_world_standard(seed, 4000, aspect, &state);
        }
    }
    // Native portrait across preview, standard, and full resolutions (1k–32k cells)
    for cells in [1000u32, 4000, 16000, 32000] {
        for seed in [42u32, 328_923] {
            let state = make_old_world(seed, cells, MapAspectId::R9x16);
            assert_old_world_standard(seed, cells, MapAspectId::R9x16, &state);
        }
    }
}

fn assert_locked_rotation_pair(
    seed: u32,
    ori: MapOrientation,
    native_turns: f64,
    rotated_turns: f64,
    native_aspect: MapAspectId,
) {
    let make = |turns: f64| {
        make_old_world_with(
            seed,
            WorldGenerationOverrides {
                target_cell_count: Some(4000),
                template: Some(LandmassTemplate::OldWorld),
                format_id: Some(MapFormatId::R16x9),
                rotation_quarter_turns: Some(turns),
                landmass_orientation: Some(ori),
                ..Default::default()
            },
        )
    };
    let s_native = make(native_turns);
    let s_rot = make(rotated_turns);
    assert_eq!(s_native.mesh.cell_count, s_rot.mesh.cell_count);
    assert_eq!(
        s_native.cells.elevation_meters, s_rot.cells.elevation_meters,
        "locked {ori:?} world must preserve identical elevations across 90° rotation"
    );
    assert_old_world_standard(seed, 4000, native_aspect, &s_native);
    let (su, sv) = screen_uv(&s_rot);
    let (_, _, n_frac, s_frac) = edge_fractions(&s_rot, &su, &sv);
    assert!(
        n_frac.max(s_frac) >= 0.90 && n_frac.min(s_frac) <= 0.02,
        "expected locked {ori:?} rotated 90° to anchor North/South, got N={n_frac:.3}, S={s_frac:.3}"
    );
}

#[test]
fn old_world_locked_rotation_preserves_exact_elevations_across_90_degree_turns() {
    assert_locked_rotation_pair(328_923, MapOrientation::Portrait, 1.0, 2.0, MapAspectId::R9x16);
    assert_locked_rotation_pair(328_923, MapOrientation::Landscape, 0.0, 1.0, MapAspectId::R16x9);
}

#[test]
fn old_world_portrait_preview_anchors_east_or_west_edge() {
    let (w, h) = (90u32, 160u32);
    let rgba = render_template_preview_rgba(LandmassTemplate::OldWorld, w, h, 328_923);
    // In preview_ramp.rs, ocean pixels are blue-dominant (b > g && b > r) whereas land is warm/green (g >= b || r >= b).
    let is_land_px = |px: u32, py: u32| -> bool {
        let o = ((py * w + px) * 4) as usize;
        let (r, g, b) = (rgba[o], rgba[o + 1], rgba[o + 2]);
        !(b > r && b > g)
    };
    let west_land = (0..h).filter(|&y| is_land_px(1, y)).count() as f64 / h as f64;
    let east_land = (0..h).filter(|&y| is_land_px(w - 2, y)).count() as f64 / h as f64;
    assert!(
        west_land.max(east_land) >= 0.85 && west_land.min(east_land) <= 0.05,
        "portrait Old World preview must anchor East or West side, got west={west_land:.3}, east={east_land:.3}"
    );
}
