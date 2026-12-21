//! Spatial tree builders for `SpatialHitIndex` mirroring `build-spatial-trees.ts`.

use super::bbox_index::{IndexedItem, StaticBBoxIndex};
use super::point_grid::MercatorPointGrid;
use super::{RouteRef, RouteSegmentRef};
use crate::core::{deg_to_rad, lon_lat_to_mercator_normalized, rad_to_deg, Route, RuralSite, Settlement, WorldState};

pub(crate) fn build_mercator_grid(state: &WorldState) -> (MercatorPointGrid, f64) {
    let cell_count = state.mesh.cell_count as usize;
    let mut xs = Vec::with_capacity(cell_count);
    let mut ys = Vec::with_capacity(cell_count);
    for c in 0..cell_count {
        let [nx, ny] = lon_lat_to_mercator_normalized(
            state.mesh.cell_lon[c] as f64,
            state.mesh.cell_lat[c] as f64,
        );
        xs.push(nx);
        ys.push(ny);
    }
    let b = &state.meta.bounds;
    let [nx_min, ny_north] = lon_lat_to_mercator_normalized(b.min_lon, b.max_lat);
    let [nx_max, ny_south] = lon_lat_to_mercator_normalized(b.max_lon, b.min_lat);
    let merc_span = (nx_max - nx_min).abs().max((ny_south - ny_north).abs());
    let search_r = ((merc_span / (cell_count.max(1) as f64).sqrt()) * 2.8).max(1e-3);
    (MercatorPointGrid::build(xs, ys), search_r)
}

pub(crate) fn build_settlement_tree(settlements: &[Settlement], radius_m: f64) -> StaticBBoxIndex<u32> {
    let mut items = Vec::with_capacity(settlements.len());
    for (idx, s) in settlements.iter().enumerate() {
        let (mut max_lon_r, mut max_lat_r) = (0.0_f64, 0.0_f64);
        for &[x, y] in &s.boundary_polygon {
            max_lon_r = max_lon_r.max((x - s.lon).abs());
            max_lat_r = max_lat_r.max((y - s.lat).abs());
        }
        let cos_lat = deg_to_rad(s.lat).cos().max(0.05);
        let min_pad_lat = rad_to_deg(4_500.0 / radius_m);
        let min_pad_lon = rad_to_deg(4_500.0 / (radius_m * cos_lat));
        let pad_lon = 0.05_f64.max(max_lon_r * 3.5).max(min_pad_lon);
        let pad_lat = 0.05_f64.max(max_lat_r * 3.5).max(min_pad_lat);
        items.push(IndexedItem {
            min_x: s.lon - pad_lon,
            min_y: s.lat - pad_lat,
            max_x: s.lon + pad_lon,
            max_y: s.lat + pad_lat,
            value: idx as u32,
        });
    }
    StaticBBoxIndex::build(items)
}

pub(crate) fn build_rural_site_tree(sites: &[RuralSite], radius_m: f64) -> StaticBBoxIndex<u32> {
    let mut items = Vec::with_capacity(sites.len());
    for (idx, rs) in sites.iter().enumerate() {
        let cos_lat = deg_to_rad(rs.lat).cos().max(0.05);
        let pad_m = 350.0_f64.max(rs.radius_meters * 1.45);
        let pad_lat = rad_to_deg(pad_m / radius_m);
        let pad_lon = rad_to_deg(pad_m / (radius_m * cos_lat));
        items.push(IndexedItem {
            min_x: rs.lon - pad_lon,
            min_y: rs.lat - pad_lat,
            max_x: rs.lon + pad_lon,
            max_y: rs.lat + pad_lat,
            value: idx as u32,
        });
    }
    StaticBBoxIndex::build(items)
}

fn push_route_segments(out: &mut Vec<IndexedItem<RouteSegmentRef>>, routes: &[Route], is_rural: bool) {
    for (idx, route) in routes.iter().enumerate() {
        let coords = route.coordinates.as_slice();
        let route_ref = RouteRef { is_rural, idx: idx as u32 };
        let mut i = 0;
        while i + 3 < coords.len() {
            let (ax, ay) = (coords[i] as f64, coords[i + 1] as f64);
            let (bx, by) = (coords[i + 2] as f64, coords[i + 3] as f64);
            out.push(IndexedItem {
                min_x: ax.min(bx),
                min_y: ay.min(by),
                max_x: ax.max(bx),
                max_y: ay.max(by),
                value: RouteSegmentRef { route_ref, ax, ay, bx, by },
            });
            i += 2;
        }
    }
}

pub(crate) fn build_route_segment_tree(state: &WorldState) -> StaticBBoxIndex<RouteSegmentRef> {
    let mut items = Vec::new();
    push_route_segments(&mut items, &state.routes, false);
    if let Some(ref rural) = state.rural_routes {
        push_route_segments(&mut items, rural, true);
    }
    StaticBBoxIndex::build(items)
}

pub(crate) fn build_point_tree<T>(entities: &[T], coords_of: impl Fn(&T) -> (f64, f64)) -> StaticBBoxIndex<u32> {
    let items = entities
        .iter()
        .enumerate()
        .map(|(i, e)| {
            let (x, y) = coords_of(e);
            IndexedItem { min_x: x, min_y: y, max_x: x, max_y: y, value: i as u32 }
        })
        .collect();
    StaticBBoxIndex::build(items)
}
