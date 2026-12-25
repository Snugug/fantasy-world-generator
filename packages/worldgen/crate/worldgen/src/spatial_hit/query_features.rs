//! Feature lookup helpers for `query_features_at` (cells, settlements, rivers, routes, markers,
//! rural sites, and continuous elevation).

use super::bbox_index::StaticBBoxIndex;
use super::deflected_rail::DeflectedRailHit;
use super::geom::{point_in_flat_ring, point_in_ring, point_to_segment_dist_sq};
use super::settlement_details::{hit_test_rural_site_shape, hit_test_settlement_details, SettlementDetailHits};
use super::{RouteRef, SpatialHitIndex};
use crate::core::{
    deg_to_rad, lon_lat_to_local_meters, Biome, River, Route, RouteMedium, RuralSite, WorldState,
};
use crate::loaded_world::LoadedWorld;

pub(crate) struct LineTolerances {
    pub cos_lat: f64,
    pub px_deg_lat: f64,
    pub line_tol_lat: f64,
    pub line_tol_lon: f64,
    pub line_tol_sq: f64,
    pub q_lon_scaled: f64,
    pub line_tol_meters: f64,
}

impl LineTolerances {
    pub(crate) fn compute(lon: f64, lat: f64, zoom: f64, radius_m: f64) -> Self {
        let cos_lat = deg_to_rad(lat).cos().max(0.1);
        let px_deg_lat = 360.0 / (512.0 * 2.0_f64.powf(zoom.max(1.0)));
        let line_tol_lat = (px_deg_lat * if zoom >= 12.0 { 4.0 } else { 6.0 }).max(1e-5);
        let line_tol_lon = line_tol_lat / cos_lat;
        let line_tol_sq = line_tol_lat * line_tol_lat;
        let q_lon_scaled = lon * cos_lat;
        let line_tol_meters = deg_to_rad(line_tol_lat) * radius_m;
        Self { cos_lat, px_deg_lat, line_tol_lat, line_tol_lon, line_tol_sq, q_lon_scaled, line_tol_meters }
    }
}

pub(crate) fn find_nearest_cell_mercator(index: &SpatialHitIndex, state: &WorldState, q_nx: f64, q_ny: f64) -> usize {
    let cell_count = state.mesh.cell_count as usize;
    let mut best_id = 0usize;
    let mut best_d = f64::INFINITY;
    let hits = index
        .mercator_grid
        .for_each_within(q_nx, q_ny, index.mercator_search_radius, |cid, d2| {
            if cid < cell_count && d2 < best_d {
                best_d = d2;
                best_id = cid;
            }
        });
    if hits > 0 {
        return best_id;
    }
    for cid in 0..cell_count {
        let (cx, cy) = index.mercator_grid.coords(cid);
        let d2 = (cx - q_nx).powi(2) + (cy - q_ny).powi(2);
        if d2 < best_d {
            best_d = d2;
            best_id = cid;
        }
    }
    best_id
}

pub(crate) fn find_hit_river<'a>(
    index: &SpatialHitIndex,
    state: &'a WorldState,
    lon: f64,
    lat: f64,
    tol: &LineTolerances,
) -> Option<&'a River> {
    let mut best_river: Option<&'a River> = None;
    let mut inside_dry_island = false;
    index.river_polygon_tree.search_each(lon, lat, lon, lat, |pref| {
        if best_river.is_some() {
            return;
        }
        let river = &state.rivers[pref.river_idx as usize];
        let poly = &river.water_polygons.as_deref().unwrap()[pref.poly_idx as usize];
        if !point_in_flat_ring(lon, lat, poly.outer_ring.as_slice()) {
            return;
        }
        let in_island = poly.islands.iter().any(|isl| point_in_flat_ring(lon, lat, isl.as_slice()));
        if in_island {
            inside_dry_island = true;
        } else {
            best_river = Some(river);
            inside_dry_island = false;
        }
    });
    if best_river.is_none() && !inside_dry_island {
        let mut best_d = tol.line_tol_sq;
        index.river_segment_tree.search_each(
            lon - tol.line_tol_lon,
            lat - tol.line_tol_lat,
            lon + tol.line_tol_lon,
            lat + tol.line_tol_lat,
            |seg| {
                let d = point_to_segment_dist_sq(
                    tol.q_lon_scaled,
                    lat,
                    seg.ax * tol.cos_lat,
                    seg.ay,
                    seg.bx * tol.cos_lat,
                    seg.by,
                );
                if d <= best_d {
                    best_d = d;
                    best_river = Some(&state.rivers[seg.river_idx as usize]);
                }
            },
        );
    }
    best_river
}

fn resolve_route(state: &WorldState, rref: RouteRef) -> &Route {
    if rref.is_rural {
        &state.rural_routes.as_deref().unwrap()[rref.idx as usize]
    } else {
        &state.routes[rref.idx as usize]
    }
}

pub(crate) fn find_best_route<'a>(
    index: &SpatialHitIndex,
    state: &'a WorldState,
    lon: f64,
    lat: f64,
    tol: &LineTolerances,
    deflected: &DeflectedRailHit,
) -> Option<&'a Route> {
    let radius_m = state.meta.planet_radius_meters;
    let mut best_route = deflected.best_rail_idx.map(|i| &state.routes[i]);
    let mut best_d = if deflected.best_rail_idx.is_some() {
        let deg = (deflected.best_dist_sq_m.sqrt() / radius_m) * (180.0 / std::f64::consts::PI);
        deg * deg
    } else {
        tol.line_tol_sq
    };
    index.route_segment_tree.search_each(
        lon - tol.line_tol_lon,
        lat - tol.line_tol_lat,
        lon + tol.line_tol_lon,
        lat + tol.line_tol_lat,
        |seg| {
            let route = resolve_route(state, seg.route_ref);
            if route.medium == RouteMedium::Rail && deflected.suppressed_rail_ids.contains(&route.id) {
                return;
            }
            if route.medium == RouteMedium::Land && !deflected.suppressed_land_cities.is_empty() {
                for sc in &deflected.suppressed_land_cities {
                    let [lx, ly] = lon_lat_to_local_meters(sc.lon, sc.lat, lon, lat, radius_m);
                    let lim = (sc.hand_off_r - 10.0).max(0.0);
                    if lx * lx + ly * ly < lim * lim {
                        return;
                    }
                }
            }
            let d = point_to_segment_dist_sq(
                tol.q_lon_scaled,
                lat,
                seg.ax * tol.cos_lat,
                seg.ay,
                seg.bx * tol.cos_lat,
                seg.by,
            );
            if d <= best_d {
                best_d = d;
                best_route = Some(route);
            }
        },
    );
    best_route
}

/// How far from a point marker a hit may land: in degrees of longitude and latitude, and the
/// latitude reach squared.
#[derive(Clone, Copy)]
pub(crate) struct MarkerTolerance {
    pub lon: f64,
    pub lat: f64,
    pub sq: f64,
}

pub(crate) fn find_closest_marker<F>(
    tree: &StaticBBoxIndex<u32>,
    lon: f64,
    lat: f64,
    tol: &LineTolerances,
    marker_tol: MarkerTolerance,
    coords_of: F,
) -> Option<usize>
where
    F: Fn(usize) -> (f64, f64),
{
    let MarkerTolerance { lon: marker_tol_lon, lat: marker_tol_lat, sq: marker_tol_sq } = marker_tol;
    let mut best: Option<usize> = None;
    let mut best_d = marker_tol_sq;
    tree.search_each(
        lon - marker_tol_lon,
        lat - marker_tol_lat,
        lon + marker_tol_lon,
        lat + marker_tol_lat,
        |&idx_u32| {
            let idx = idx_u32 as usize;
            let (ex, ey) = coords_of(idx);
            let d = (ex * tol.cos_lat - tol.q_lon_scaled).powi(2) + (ey - lat).powi(2);
            if d <= best_d {
                best_d = d;
                best = Some(idx);
            }
        },
    );
    best
}

/// Where the map was hit and at what zoom.
#[derive(Clone, Copy)]
pub(crate) struct HitPoint {
    pub(crate) lon: f64,
    pub(crate) lat: f64,
    pub(crate) zoom: f64,
}

pub(crate) fn find_best_rural_site<'a>(
    index: &SpatialHitIndex,
    world: &'a LoadedWorld,
    at: HitPoint,
    tol: &LineTolerances,
    marker_tol: MarkerTolerance,
    has_settlement: bool,
    details: &mut SettlementDetailHits,
) -> Option<&'a RuralSite> {
    let MarkerTolerance { lon: marker_tol_lon, lat: marker_tol_lat, sq: marker_tol_sq } = marker_tol;
    let HitPoint { lon, lat, zoom } = at;
    let sites = world.state.rural_sites.as_deref()?;
    if sites.is_empty() || has_settlement {
        return None;
    }
    let radius_m = world.state.meta.planet_radius_meters;
    let mut rs_hits = Vec::new();
    index.rural_site_tree.search_each(
        lon - marker_tol_lon,
        lat - marker_tol_lat,
        lon + marker_tol_lon,
        lat + marker_tol_lat,
        |&idx| rs_hits.push(idx as usize),
    );
    let mut best_site: Option<&'a RuralSite> = None;
    let mut best_d = f64::INFINITY;
    for idx in rs_hits {
        let rs = &sites[idx];
        let d = (rs.lon * tol.cos_lat - tol.q_lon_scaled).powi(2) + (rs.lat - lat).powi(2);
        if zoom >= 10.0 {
            let [dx_m, dy_m] = lon_lat_to_local_meters(rs.lon, rs.lat, lon, lat, radius_m);
            if let Some(r_geom) = index.resolve_rural_site_geom(world, idx) {
                if hit_test_rural_site_shape(r_geom, dx_m, dy_m, details) {
                    return Some(rs);
                }
            }
        }
        if d <= marker_tol_sq && d < best_d {
            best_d = d;
            best_site = Some(rs);
        }
    }
    best_site
}

pub(crate) fn resolve_hit_elevation(
    index: &SpatialHitIndex,
    state: &WorldState,
    cell_id: usize,
    lon: f64,
    lat: f64,
    resolved_biome: Biome,
    surface_override_biome: Option<Biome>,
) -> f64 {
    let raw_cell_elev = state.cells.elevation_meters[cell_id] as f64;
    if surface_override_biome == Some(Biome::Ocean) {
        return (-50.0_f64).min(raw_cell_elev);
    }
    if matches!(resolved_biome, Biome::Ocean | Biome::Lake) || raw_cell_elev < 0.0 {
        return raw_cell_elev;
    }
    let smooth = index.surface_cache(state).sample_elevation(state, cell_id, lon, lat);
    if smooth >= 0.0 { smooth } else { 0.5_f64.max(raw_cell_elev) }
}

pub(crate) fn find_settlement_hit(
    index: &SpatialHitIndex,
    world: &LoadedWorld,
    lon: f64,
    lat: f64,
    zoom: f64,
    deg_tol: f64,
) -> (Vec<u32>, Option<usize>, SettlementDetailHits) {
    let mut s_hits = Vec::new();
    index.settlement_tree.search_each(
        lon - deg_tol,
        lat - deg_tol,
        lon + deg_tol,
        lat + deg_tol,
        |&idx| s_hits.push(idx),
    );
    let tol_sq = deg_tol * deg_tol;
    let mut best_settlement: Option<usize> = None;
    let mut best_s_dist = f64::INFINITY;
    for &idx_u32 in &s_hits {
        let idx = idx_u32 as usize;
        let s = &world.state.settlements[idx];
        let d = (s.lon - lon).powi(2) + (s.lat - lat).powi(2);
        if (d <= tol_sq || point_in_ring(lon, lat, &s.boundary_polygon)) && d <= best_s_dist {
            best_s_dist = d;
            best_settlement = Some(idx);
        }
    }
    let mut details = SettlementDetailHits::default();
    if zoom >= 11.0 && !s_hits.is_empty() {
        hit_test_settlement_details(index, world, &s_hits, lon, lat, &mut best_settlement, &mut details);
    }
    (s_hits, best_settlement, details)
}
