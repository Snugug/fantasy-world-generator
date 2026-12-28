//! Structural, volcanic-entity, and geomorphological invariants for the `volcano` template (#62).

use fmg_worldgen::core::terrain_surface::volcanic_relief::{
    build_volcano_relief_field, evaluate_volcanic_relief_at_lon_lat,
};
use fmg_worldgen::core::{
    LandmassTemplate, MapAspectId, VolcanoActivity, VolcanoKind, VolcanoTectonicSetting, WorldGenerationOverrides,
    WorldState,
};
use fmg_worldgen::gen::topology::generate_topology::generate_topology;
use fmg_worldgen::gen::world::remap_world_geometry::initial_world_state;
use std::collections::HashSet;

const SEEDS: [u32; 20] = [1, 2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 37, 42, 77, 101, 256, 512, 777, 1337, 2026];

fn make_volcano_world(seed: u32, cells: u32, aspect: MapAspectId) -> WorldState {
    let mut state = initial_world_state(
        seed as f64,
        &WorldGenerationOverrides {
            target_cell_count: Some(cells),
            template: Some(LandmassTemplate::Volcano),
            aspect_preset: Some(aspect),
            ..Default::default()
        },
    );
    generate_topology(&mut state);
    state
}

fn land_component_sizes(state: &WorldState) -> Vec<usize> {
    let mesh = &state.mesh;
    let elev = &state.cells.elevation_meters;
    let n = mesh.cell_count as usize;
    let mut seen = vec![false; n];
    let mut comps = Vec::new();
    for c in 0..n {
        if seen[c] || elev[c] < 0.0 {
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
        comps.push(q.len());
    }
    comps.sort_by(|a, b| b.cmp(a));
    comps
}

fn assert_volcano_framing_and_tectonics(state: &WorldState, label: &str) {
    let mesh = &state.mesh;
    let elev = &state.cells.elevation_meters;
    let n = mesh.cell_count as usize;
    let cu = mesh.canonical_cell_u.as_ref().expect("canonical_cell_u");
    let cv = mesh.canonical_cell_v.as_ref().expect("canonical_cell_v");

    let (mut land, mut boundary_land, mut rim5_land) = (0usize, 0usize, 0usize);
    let mut max_elev = f32::NEG_INFINITY;
    let mut peak_seismic = 0u8;
    for c in 0..n {
        peak_seismic = peak_seismic.max(state.cells.seismic_hazard[c]);
        if elev[c] < 0.0 {
            continue;
        }
        land += 1;
        max_elev = max_elev.max(elev[c]);
        if mesh.cell_boundary_flags[c] == 1 {
            boundary_land += 1;
        }
        if cu[c].min(1.0 - cu[c]).min(cv[c]).min(1.0 - cv[c]) < 0.045 {
            rim5_land += 1;
        }
    }
    let land_frac = land as f64 / n as f64;
    assert!((0.10..=0.31).contains(&land_frac), "{label}: land_frac={land_frac:.3}");
    assert_eq!(boundary_land, 0, "{label}: boundary_land={boundary_land}");
    assert_eq!(rim5_land, 0, "{label}: rim5_land={rim5_land}");
    assert!(max_elev >= 1900.0, "{label}: max_elev={max_elev:.1}");
    assert!(state.tectonic_plates.len() >= 2, "{label}: plates={}", state.tectonic_plates.len());
    assert!(!state.tectonic_boundaries.is_empty(), "{label}: missing tectonic boundaries");
    assert!(peak_seismic >= 140, "{label}: peak_seismic={peak_seismic}");
}

fn assert_volcano_entities(state: &WorldState, label: &str) {
    let mesh = &state.mesh;
    let elev = &state.cells.elevation_meters;
    assert!(state.volcanoes.len() >= 3, "{label}: too few volcanoes ({})", state.volcanoes.len());
    assert!(
        state.volcanoes.iter().any(|v| v.activity == VolcanoActivity::Active),
        "{label}: expected at least one active volcano"
    );
    let field = build_volcano_relief_field(state);
    let mut seen_cells = HashSet::new();
    let mut max_volc_elev = 0.0_f64;
    for (idx, v) in state.volcanoes.iter().enumerate() {
        let cid = v.cell_id as usize;
        assert!(seen_cells.insert(cid), "{label}: duplicate volcano cell_id={cid}");
        assert_eq!(mesh.cell_boundary_flags[cid], 0, "{label}: volcano {} on map boundary", v.name);
        assert!(elev[cid] >= 280.0, "{label}: volcano {} on low cell elev={:.1}", v.name, elev[cid]);
        let min_summit = if v.kind == VolcanoKind::RiftFissure { 650.0 } else { 900.0 };
        assert!(v.elevation_meters >= min_summit, "{label}: volcano {} ({:?}) summit={:.1}", v.name, v.kind, v.elevation_meters);
        assert!(!v.name.is_empty(), "{label}: empty volcano name");
        let spec = &field.specs[idx];
        let center_relief = evaluate_volcanic_relief_at_lon_lat(&field, v.lon, v.lat);
        assert!(
            spec.rim_height_meters >= 350.0 && center_relief > 80.0,
            "{label}: volcano {} ({:?}) rim={:.1} center={center_relief:.1}",
            v.name, v.kind, spec.rim_height_meters
        );
        let min_seis = if v.activity == VolcanoActivity::Active { 185 } else { 120 };
        assert!(
            state.cells.seismic_hazard[cid] >= min_seis,
            "{label}: volcano {} ({:?}) seismic_hazard={}",
            v.name,
            v.activity,
            state.cells.seismic_hazard[cid]
        );
        max_volc_elev = max_volc_elev.max(v.elevation_meters);
    }
    assert!(max_volc_elev >= 1800.0, "{label}: max_volc_elev={max_volc_elev:.1}");
}

fn assert_volcano_world_invariants(state: &WorldState, label: &str) {
    assert_volcano_framing_and_tectonics(state, label);
    assert_volcano_entities(state, label);
}

#[test]
fn volcano_template_populates_authentic_volcanoes_and_diverse_island_geomorphology() {
    let mut seen_kinds = HashSet::new();
    let mut seen_settings = HashSet::new();
    let mut seen_activities = HashSet::new();
    let mut multi_island_seeds = 0usize;
    let mut dominant_island_seeds = 0usize;

    for seed in SEEDS {
        let state = make_volcano_world(seed, 4000, MapAspectId::R16x9);
        assert_volcano_world_invariants(&state, &format!("seed={seed} 16:9"));
        for v in &state.volcanoes {
            seen_kinds.insert(v.kind);
            seen_settings.insert(v.tectonic_setting);
            seen_activities.insert(v.activity);
        }
        let comps = land_component_sizes(&state);
        let land_total: usize = comps.iter().sum();
        let dom_frac = comps[0] as f64 / land_total.max(1) as f64;
        let significant = comps.iter().filter(|&&sz| sz >= 12).count();
        if dom_frac >= 0.72 {
            dominant_island_seeds += 1;
        }
        if significant >= 3 || dom_frac < 0.68 {
            multi_island_seeds += 1;
        }
    }

    assert!(seen_kinds.contains(&VolcanoKind::Stratovolcano), "missing Stratovolcano");
    assert!(seen_kinds.contains(&VolcanoKind::Caldera), "missing Caldera");
    assert!(seen_kinds.contains(&VolcanoKind::Shield), "missing Shield");
    assert!(seen_kinds.contains(&VolcanoKind::RiftFissure), "missing RiftFissure");
    assert!(seen_settings.contains(&VolcanoTectonicSetting::IslandArc), "missing IslandArc");
    assert!(seen_settings.contains(&VolcanoTectonicSetting::Hotspot), "missing Hotspot");
    assert!(seen_settings.contains(&VolcanoTectonicSetting::Rift), "missing Rift");
    assert!(seen_activities.contains(&VolcanoActivity::Active), "missing Active");
    assert!(seen_activities.contains(&VolcanoActivity::Dormant), "missing Dormant");
    assert!(dominant_island_seeds >= 4, "expected varied single-massif seeds, got {dominant_island_seeds}");
    assert!(multi_island_seeds >= 4, "expected varied multi-island/caldera-ring seeds, got {multi_island_seeds}");
}

#[test]
fn volcano_template_works_across_aspect_ratios_and_resolutions() {
    for aspect in [MapAspectId::R16x9, MapAspectId::R4x3, MapAspectId::R9x16, MapAspectId::R3x4] {
        for seed in [7, 42, 101, 2026] {
            let state = make_volcano_world(seed, 2500, aspect);
            assert_volcano_world_invariants(&state, &format!("seed={seed} aspect={aspect:?}"));
        }
    }
    for cells in [1000u32, 4000, 12000] {
        for seed in [2, 19, 2026] {
            let state = make_volcano_world(seed, cells, MapAspectId::R16x9);
            assert_volcano_world_invariants(&state, &format!("seed={seed} cells={cells}"));
        }
    }
}
