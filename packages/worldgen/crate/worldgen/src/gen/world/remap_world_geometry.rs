//! Port of packages/generator/src/world/remap-world-geometry.ts.

use crate::core::{
    create_empty_world_cells, create_world_meta, GeoBounds, WorldGenerationOverrides, WorldMeta, WorldState, EARTH_RADIUS_METERS,
};
use crate::gen::mesh::build_mesh;
use crate::gen::namebases::clone_built_in_namebases;

/// The state `generateWorld` builds before its first stage: `createWorldMeta`, `buildMesh`, empty
/// cells and the built-in namebases (the `mesh` checkpoint).
pub fn initial_world_state(world_seed: f64, overrides: &WorldGenerationOverrides) -> WorldState {
    let meta: WorldMeta = create_world_meta(world_seed, overrides, EARTH_RADIUS_METERS);
    let mesh = build_mesh(&meta);
    let cells = create_empty_world_cells(mesh.cell_count as usize);
    WorldState {
        meta,
        mesh,
        cells,
        waterbodies: Vec::new(),
        landmass_polygons: Vec::new(),
        rivers: Vec::new(),
        architectural_spheres: Some(Vec::new()),
        tectonic_plates: Vec::new(),
        tectonic_boundaries: Vec::new(),
        volcanoes: Vec::new(),
        cultures: Vec::new(),
        languages: Vec::new(),
        religions: Vec::new(),
        namebases: clone_built_in_namebases(),
        polities: Vec::new(),
        provinces: Vec::new(),
        municipalities: Vec::new(),
        settlements: Vec::new(),
        routes: Vec::new(),
        rural_sites: Some(Vec::new()),
        rural_routes: None,
        rail_services: None,
    }
}

pub fn bounds_equal(a: &GeoBounds, b: &GeoBounds) -> bool {
    a.min_lon == b.min_lon && a.min_lat == b.min_lat && a.max_lon == b.max_lon && a.max_lat == b.max_lat
}
