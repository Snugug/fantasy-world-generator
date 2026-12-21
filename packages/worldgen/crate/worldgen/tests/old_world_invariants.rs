//! Structural and paleogeographic invariants for the `old-world` landmass template (#57).

use fmg_worldgen::core::{LandmassTemplate, MapAspectId, TectonicBoundaryKind, WorldGenerationOverrides, WorldState};
use fmg_worldgen::gen::topology::generate_topology::generate_topology;
use fmg_worldgen::gen::world::remap_world_geometry::initial_world_state;

const SEEDS: [u32; 15] = [1, 2, 3, 7, 13, 14, 21, 41, 42, 77, 99, 101, 256, 777, 2026];

fn make_old_world(seed: u32, cells: u32, aspect: MapAspectId) -> WorldState {
    let overrides = WorldGenerationOverrides {
        target_cell_count: Some(cells),
        template: Some(LandmassTemplate::OldWorld),
        aspect_preset: Some(aspect),
        ..Default::default()
    };
    let mut state = initial_world_state(seed as f64, &overrides);
    generate_topology(&mut state);
    state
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
    lowland_frac: f64,
    mountain_frac: f64,
    max_elev: f32,
}

fn edge_fractions(state: &WorldState) -> (Vec<(f32, bool, usize)>, Vec<(f32, bool, usize)>, f64, f64) {
    let mesh = &state.mesh;
    let cu = mesh.canonical_cell_u.as_ref().expect("canonical_cell_u");
    let cv = mesh.canonical_cell_v.as_ref().expect("canonical_cell_v");
    let elev = &state.cells.elevation_meters;
    let (mut west, mut east) = (Vec::new(), Vec::new());
    let (mut n_tot, mut n_land, mut s_tot, mut s_land) = (0usize, 0usize, 0usize, 0usize);
    for c in 0..mesh.cell_count as usize {
        if mesh.cell_boundary_flags[c] != 1 {
            continue;
        }
        let (u, v, is_land) = (cu[c], cv[c], elev[c] >= 0.0);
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

fn dominant_component(state: &WorldState) -> (Vec<i32>, i32, usize) {
    let mesh = &state.mesh;
    let n = mesh.cell_count as usize;
    let elev = &state.cells.elevation_meters;
    let mut comp = vec![-1i32; n];
    let (mut best_id, mut best_size, mut next_id) = (-1i32, 0usize, 0i32);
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
        if q.len() > best_size {
            best_size = q.len();
            best_id = cid;
        }
    }
    (comp, best_id, best_size)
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

fn measure_old_world(state: &WorldState) -> OldWorldMetrics {
    let n = state.mesh.cell_count as usize;
    let cu = state.mesh.canonical_cell_u.as_ref().expect("canonical_cell_u");
    let elev = &state.cells.elevation_meters;
    let (mut land, mut lowland, mut mountain, mut max_elev) = (0usize, 0usize, 0usize, f32::NEG_INFINITY);
    let (mut w10_n, mut w10_l, mut e10_n, mut e10_l) = (0usize, 0usize, 0usize, 0usize);
    let (mut w5_n, mut w5_l, mut e5_n, mut e5_l) = (0usize, 0usize, 0usize, 0usize);
    for c in 0..n {
        let (u, e, is_land) = (cu[c], elev[c], elev[c] >= 0.0);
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
    let (mut west, mut east, north_edge_land_frac, south_edge_land_frac) = edge_fractions(state);
    let frac = |xs: &[(f32, bool, usize)]| xs.iter().filter(|x| x.1).count() as f64 / xs.len().max(1) as f64;
    let (anchor_cells, ocean_cells, anchored_strip5_land_frac, ocean_strip10_land_frac) = if anchor_east {
        (&mut east, &west, e5_l as f64 / e5_n.max(1) as f64, w10_l as f64 / w10_n.max(1) as f64)
    } else {
        (&mut west, &east, w5_l as f64 / w5_n.max(1) as f64, e10_l as f64 / e10_n.max(1) as f64)
    };
    let anchored_edge_land_frac = frac(anchor_cells);
    let ocean_edge_land_frac = frac(ocean_cells);
    let anchored_edge_max_gap_frac = max_interior_water_gap(anchor_cells);
    let (comp, dom_id, dom_size) = dominant_component(state);
    let dominant_touches_anchor = anchor_cells.iter().any(|&(_, is_land, c)| is_land && comp[c] == dom_id);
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
        lowland_frac: lowland as f64 / land.max(1) as f64,
        mountain_frac: mountain as f64 / land.max(1) as f64,
        max_elev,
    }
}

fn assert_old_world_standard(seed: u32, cells: u32, aspect: MapAspectId, state: &WorldState) {
    let m = measure_old_world(state);
    let ctx = format!("seed={seed} cells={cells} aspect={aspect:?} metrics={m:?}");
    assert!((0.44..=0.64).contains(&m.land_frac), "land_frac out of range: {ctx}");
    assert!(m.anchored_edge_land_frac >= 0.90, "anchored edge has water gap: {ctx}");
    assert!(m.anchored_strip5_land_frac >= 0.92, "anchored 5% strip has water gap: {ctx}");
    assert!(m.anchored_edge_max_gap_frac <= 0.08, "contiguous water gap on anchored edge: {ctx}");
    assert!(m.ocean_edge_land_frac <= 0.02, "opposite ocean edge has stray land: {ctx}");
    assert!(m.ocean_strip10_land_frac <= 0.06, "opposite ocean margin not open: {ctx}");
    assert!(m.north_edge_land_frac >= 0.30, "northern continental flank fails to reach edge: {ctx}");
    assert!(m.south_edge_land_frac >= 0.30, "southern continental flank fails to reach edge: {ctx}");
    assert!(m.dominant_touches_anchor, "main continent does not touch anchored edge: {ctx}");
    assert!(m.dominant_comp_frac >= 0.85, "main continent fragmented: {ctx}");
    assert!(m.lowland_frac >= 0.45, "expected broad continental lowlands: {ctx}");
    assert!(m.mountain_frac >= 0.01 && m.mountain_frac <= 0.30, "mountain relief out of band: {ctx}");
    assert!(m.max_elev >= 1400.0, "expected alpine collisional relief: {ctx}");
}

#[test]
fn old_world_meets_open_boundary_standard_across_seeds() {
    for seed in SEEDS {
        let state = make_old_world(seed, 4000, MapAspectId::R16x9);
        assert_old_world_standard(seed, 4000, MapAspectId::R16x9, &state);
        assert!(state.tectonic_plates.len() >= 6, "seed={seed}: expected >=6 plates");
        let has_collision = state.tectonic_boundaries.iter().any(|b| b.kind == TectonicBoundaryKind::ConvergentCollision);
        assert!(has_collision, "seed={seed}: expected interior continent-continent collision suture");
        assert!(state.volcanoes.len() >= 6, "seed={seed}: expected >=6 volcanoes, got {}", state.volcanoes.len());
    }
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
    for aspect in [MapAspectId::R4x3, MapAspectId::R9x16, MapAspectId::A4Portrait] {
        for seed in [1u32, 14, 42, 777, 2026] {
            let state = make_old_world(seed, 4000, aspect);
            assert_old_world_standard(seed, 4000, aspect, &state);
        }
    }
}
