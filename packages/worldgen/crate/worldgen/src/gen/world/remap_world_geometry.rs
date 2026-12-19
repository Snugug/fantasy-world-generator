//! Remap world geometry helpers (`initial_world_state`, `bounds_equal`, `remap_world_geometry`) for world.

use crate::core::{
    create_empty_world_cells, create_world_meta, GeoBounds, MeshGraph, River, WorldGenerationOverrides, WorldMeta, WorldState,
    EARTH_RADIUS_METERS,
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
        waterfalls: Some(Vec::new()),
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
        key_order: Vec::new(),
    }
}

pub fn bounds_equal(a: &GeoBounds, b: &GeoBounds) -> bool {
    a.min_lon == b.min_lon && a.min_lat == b.min_lat && a.max_lon == b.max_lon && a.max_lat == b.max_lat
}

/// Where a point of the old map sheet lands on the new one: at the same place within the sheet's
/// Mercator extent, with points on the old sheet's edges pinned to the new sheet's edges.
fn sheet_remap(old_bounds: &GeoBounds, new_bounds: &GeoBounds) -> impl Fn(f64, f64) -> [f64; 2] {
    use crate::core::lon_lat_to_mercator_normalized;
    use crate::gen::mesh::project_sheet_uv_to_bounds;

    let [old_nx_min, old_ny_south] = lon_lat_to_mercator_normalized(old_bounds.min_lon, old_bounds.min_lat);
    let [old_nx_max, old_ny_north] = lon_lat_to_mercator_normalized(old_bounds.max_lon, old_bounds.max_lat);
    let old_span_nx = old_nx_max - old_nx_min;
    let old_span_ny = old_ny_north - old_ny_south;

    let [new_nx_min, new_ny_south] = lon_lat_to_mercator_normalized(new_bounds.min_lon, new_bounds.min_lat);
    let [new_nx_max, new_ny_north] = lon_lat_to_mercator_normalized(new_bounds.max_lon, new_bounds.max_lat);
    let new_span_nx = new_nx_max - new_nx_min;
    let new_span_ny = new_ny_north - new_ny_south;

    let old_eps_lon = (old_bounds.max_lon - old_bounds.min_lon).abs() * 1e-5;
    let old_eps_lat = (old_bounds.max_lat - old_bounds.min_lat).abs() * 1e-5;

    let old_b = old_bounds.clone();
    let new_b = new_bounds.clone();
    move |lon: f64, lat: f64| -> [f64; 2] {
        let [nx, ny] = lon_lat_to_mercator_normalized(lon, lat);
        let mut su = if old_span_nx.abs() > 1e-12 { (nx - old_nx_min) / old_span_nx } else { 0.5 };
        let mut sv = if old_span_ny.abs() > 1e-12 { (ny - old_ny_south) / old_span_ny } else { 0.5 };

        if (lon - old_b.min_lon).abs() <= old_eps_lon {
            su = 0.0;
        } else if (lon - old_b.max_lon).abs() <= old_eps_lon {
            su = 1.0;
        }
        if (lat - old_b.min_lat).abs() <= old_eps_lat {
            sv = 0.0;
        } else if (lat - old_b.max_lat).abs() <= old_eps_lat {
            sv = 1.0;
        }

        project_sheet_uv_to_bounds(su, sv, &new_b, new_nx_min, new_ny_south, new_span_nx, new_span_ny)
    }
}

/// Remaps each `[lon, lat]` pair of a flat `f32` coordinate list in place.
fn remap_f32_pairs(coords: &mut [f32], remap_point: &impl Fn(f64, f64) -> [f64; 2]) {
    let mut i = 0usize;
    while i + 1 < coords.len() {
        let [lon, lat] = remap_point(coords[i] as f64, coords[i + 1] as f64);
        coords[i] = lon as f32;
        coords[i + 1] = lat as f32;
        i += 2;
    }
}

fn remap_mesh(mesh: &mut MeshGraph, remap_point: &impl Fn(f64, f64) -> [f64; 2]) {
    for c in 0..mesh.cell_count as usize {
        let [lon, lat] = remap_point(mesh.cell_lon[c] as f64, mesh.cell_lat[c] as f64);
        mesh.cell_lon[c] = lon as f32;
        mesh.cell_lat[c] = lat as f32;
    }
    mesh.sites_moved();

    for v in 0..mesh.vertex_count as usize {
        let [lon, lat] = remap_point(mesh.vertex_lon[v] as f64, mesh.vertex_lat[v] as f64);
        mesh.vertex_lon[v] = lon as f32;
        mesh.vertex_lat[v] = lat as f32;
    }
}

fn remap_mouth_span(span: &mut Option<[[f64; 2]; 2]>, remap_point: &impl Fn(f64, f64) -> [f64; 2]) {
    if let Some(span) = span.as_mut() {
        span[0] = remap_point(span[0][0], span[0][1]);
        span[1] = remap_point(span[1][0], span[1][1]);
    }
}

/// Remaps a river's line, mouth opening, channels and water polygons.
fn remap_river(river: &mut River, remap_point: &impl Fn(f64, f64) -> [f64; 2]) {
    remap_f32_pairs(&mut river.coordinates, remap_point);
    remap_mouth_span(&mut river.mouth_opening_span, remap_point);
    if let Some(ref mut channels) = river.channels {
        for ch in channels.iter_mut() {
            remap_f32_pairs(&mut ch.coordinates, remap_point);
            remap_mouth_span(&mut ch.mouth_opening_span, remap_point);
        }
    }
    if let Some(ref mut polys) = river.water_polygons {
        for poly in polys.iter_mut() {
            remap_f32_pairs(&mut poly.outer_ring, remap_point);
            for isl in poly.islands.iter_mut() {
                remap_f32_pairs(isl, remap_point);
            }
        }
    }
}

/// Remaps land, lake and river outlines.
fn remap_land_and_water(state: &mut WorldState, remap_point: &impl Fn(f64, f64) -> [f64; 2]) {
    for ring in state.landmass_polygons.iter_mut() {
        for pt in ring.iter_mut() {
            *pt = remap_point(pt[0], pt[1]);
        }
    }

    for wb in state.waterbodies.iter_mut() {
        for ring in wb.polygon_rings.iter_mut() {
            for pt in ring.iter_mut() {
                *pt = remap_point(pt[0], pt[1]);
            }
        }
    }

    for river in state.rivers.iter_mut() {
        remap_river(river, remap_point);
    }
}

/// Remaps waterfalls, plate boundaries and volcanoes.
fn remap_natural_features(state: &mut WorldState, remap_point: &impl Fn(f64, f64) -> [f64; 2]) {
    if let Some(ref mut waterfalls) = state.waterfalls {
        for wf in waterfalls.iter_mut() {
            let [w_lon, w_lat] = remap_point(wf.lon, wf.lat);
            wf.lon = w_lon;
            wf.lat = w_lat;
        }
    }

    for boundary in state.tectonic_boundaries.iter_mut() {
        remap_f32_pairs(&mut boundary.coordinates, remap_point);
    }

    for volcano in state.volcanoes.iter_mut() {
        let [v_lon, v_lat] = remap_point(volcano.lon, volcano.lat);
        volcano.lon = v_lon;
        volcano.lat = v_lat;
    }
}

/// Remaps settlements (dropping unpinned city geometry) and routes (re-measuring their length).
fn remap_settlements_and_routes(state: &mut WorldState, remap_point: &impl Fn(f64, f64) -> [f64; 2]) {
    use crate::core::RouteKey;
    use crate::gen::routes::polyline_length_meters;

    for s in state.settlements.iter_mut() {
        let [s_lon, s_lat] = remap_point(s.lon, s.lat);
        s.lon = s_lon;
        s.lat = s_lat;
        if !s.pinned {
            s.realized_geometry = None;
        }
        for pt in s.boundary_polygon.iter_mut() {
            *pt = remap_point(pt[0], pt[1]);
        }
    }

    let radius = state.meta.planet_radius_meters;
    for route in state.routes.iter_mut() {
        remap_f32_pairs(&mut route.coordinates, remap_point);
        let had = route.length_meters.is_some();
        route.length_meters = Some(polyline_length_meters(&route.coordinates, radius));
        if !had {
            route.note_added(RouteKey::length_meters);
        }
    }
}

/// `remapWorldGeometry(state, oldBounds, newBounds)`.
pub fn remap_world_geometry(state: &mut WorldState, old_bounds: &GeoBounds, new_bounds: &GeoBounds) {
    use crate::gen::rural_economy::remap_rural_sites;

    let remap_point = sheet_remap(old_bounds, new_bounds);
    remap_mesh(&mut state.mesh, &remap_point);
    remap_land_and_water(state, &remap_point);
    remap_natural_features(state, &remap_point);
    remap_settlements_and_routes(state, &remap_point);
    remap_rural_sites(state, &remap_point);
    // `forgetGround(state)`, `forgetRailGround(state)`, `forgetLaidGround(state)`: the TS drops its
    // per-state ground caches (WeakMaps keyed by the state object). The port keeps no such caches
    // across calls, so there is nothing to forget.
}
