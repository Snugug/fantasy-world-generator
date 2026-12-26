//! City-local river guard spatial index matching `build-city-local-river-guard.ts` and
//! `city-local-river-index.ts`.

pub use super::rail_river_guard_water::{
    classify_point_in_ocean_or_lake, classify_point_in_poly, classify_point_in_poly_list,
    segment_hits_ocean_or_lake, segment_hits_poly_list, CityLocalWaterIndex,
};

use super::local_poly_geom::{
    clip_flat_ring_to_box, dist_sq_point_to_flat_ring, dist_sq_point_to_segment, point_in_flat_poly,
};
use super::rail_river_guard_water::build_city_local_water_index;
use crate::core::city_geometry::{lon_lat_to_local_meters, RealizedSettlementGeometry};
use crate::core::geo::{deg_to_rad, rad_to_deg};
use crate::core::river_width::compute_river_width_meters;
use crate::core::{RiverWaterPolygon, WorldState};
use rustc_hash::FxHashMap;

#[derive(Clone, Debug)]
pub struct LocalRiverSegment {
    pub river_id: u32,
    pub channel_idx: u32,
    pub ax: f64,
    pub ay: f64,
    pub bx: f64,
    pub by: f64,
    pub half_w: f64,
    pub min_x: f64,
    pub min_y: f64,
    pub max_x: f64,
    pub max_y: f64,
}

#[derive(Clone, Debug)]
pub struct LocalRiverPolygon {
    pub river_id: u32,
    pub outer: Vec<f64>,
    pub holes: Vec<Vec<f64>>,
    pub min_x: f64,
    pub min_y: f64,
    pub max_x: f64,
    pub max_y: f64,
}

#[derive(Clone, Debug)]
pub struct CityLocalRiverGuard {
    pub is_empty: bool,
    pub has_rivers: bool,
    pub river_min_x: f64,
    pub river_min_y: f64,
    pub river_max_x: f64,
    pub river_max_y: f64,
    pub segments: Vec<LocalRiverSegment>,
    pub polygons: Vec<LocalRiverPolygon>,
    pub main_endpoints: FxHashMap<u32, Vec<[f64; 2]>>,
    pub water: CityLocalWaterIndex,
}

struct RiverBuild {
    origin_lon: f64,
    origin_lat: f64,
    planet_r: f64,
    map_width_km: f64,
    limit: f64,
    segments: Vec<LocalRiverSegment>,
    polygons: Vec<LocalRiverPolygon>,
    main_endpoints: FxHashMap<u32, Vec<[f64; 2]>>,
    min_x: f64,
    min_y: f64,
    max_x: f64,
    max_y: f64,
}

impl RiverBuild {
    fn expand_box(&mut self, x0: f64, y0: f64, x1: f64, y1: f64) {
        self.min_x = self.min_x.min(x0);
        self.min_y = self.min_y.min(y0);
        self.max_x = self.max_x.max(x1);
        self.max_y = self.max_y.max(y1);
    }

    fn push_polyline(&mut self, river_id: u32, channel_idx: u32, coords: &[f32], widths: Option<&[f32]>, dis: &[f32]) {
        let n = coords.len() >> 1;
        if n < 2 { return; }
        let map_width_km = self.map_width_km;
        let width_at = |idx: usize| -> f64 {
            if let Some(w) = widths {
                if !w.is_empty() { return f64::from(w[idx.min(w.len() - 1)]); }
            }
            if !dis.is_empty() {
                return compute_river_width_meters(f64::from(dis[idx.min(dis.len() - 1)]), map_width_km);
            }
            12.0
        };
        let [mut ax, mut ay] = lon_lat_to_local_meters(
            self.origin_lon, self.origin_lat, f64::from(coords[0]), f64::from(coords[1]), self.planet_r,
        );
        let (start_x, start_y) = (ax, ay);
        let mut added = false;
        for i in 1..n {
            let [bx, by] = lon_lat_to_local_meters(
                self.origin_lon, self.origin_lat, f64::from(coords[i * 2]), f64::from(coords[i * 2 + 1]), self.planet_r,
            );
            let (min_x, max_x) = (ax.min(bx), ax.max(bx));
            let (min_y, max_y) = (ay.min(by), ay.max(by));
            let half_w = (0.25 * (width_at(i - 1) + width_at(i))).max(4.0);
            if max_x + half_w >= -self.limit && min_x - half_w <= self.limit
                && max_y + half_w >= -self.limit && min_y - half_w <= self.limit
            {
                self.segments.push(LocalRiverSegment {
                    river_id, channel_idx, ax, ay, bx, by, half_w, min_x, min_y, max_x, max_y,
                });
                self.expand_box(min_x - half_w, min_y - half_w, max_x + half_w, max_y + half_w);
                added = true;
            }
            ax = bx;
            ay = by;
        }
        if channel_idx == 0 && added {
            let inner = self.limit - 50.0;
            let mut eps = Vec::new();
            if start_x.abs() < inner && start_y.abs() < inner { eps.push([start_x, start_y]); }
            if ax.abs() < inner && ay.abs() < inner { eps.push([ax, ay]); }
            if !eps.is_empty() { self.main_endpoints.insert(river_id, eps); }
        }
    }

    fn clipped_ring(&self, raw: &[f32]) -> Option<Vec<f64>> {
        let n = raw.len() >> 1;
        if n < 3 { return None; }
        let mut pts = Vec::with_capacity(n * 2);
        for i in 0..n {
            let [xm, ym] = lon_lat_to_local_meters(
                self.origin_lon, self.origin_lat, f64::from(raw[i * 2]), f64::from(raw[i * 2 + 1]), self.planet_r,
            );
            pts.push(xm);
            pts.push(ym);
        }
        clip_flat_ring_to_box(&pts, self.limit + 200.0)
    }

    fn push_water_poly(&mut self, river_id: u32, poly: &RiverWaterPolygon) {
        let Some(outer) = self.clipped_ring(&poly.outer_ring[..]) else { return };
        let (mut min_x, mut min_y, mut max_x, mut max_y) =
            (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
        for pair in outer.as_chunks::<2>().0 {
            min_x = min_x.min(pair[0]); min_y = min_y.min(pair[1]);
            max_x = max_x.max(pair[0]); max_y = max_y.max(pair[1]);
        }
        let holes: Vec<Vec<f64>> = poly.islands.iter().filter_map(|h| self.clipped_ring(&h[..])).collect();
        self.polygons.push(LocalRiverPolygon { river_id, outer, holes, min_x, min_y, max_x, max_y });
        self.expand_box(min_x, min_y, max_x, max_y);
    }
}

/// Builds a city's local river, ocean, lake, harbor-quay, and civic-plaza guard.
pub fn build_city_local_river_guard(
    state: &WorldState,
    origin_lon: f64,
    origin_lat: f64,
    radius_m: f64,
    geom: Option<&RealizedSettlementGeometry>,
) -> CityLocalRiverGuard {
    let limit = radius_m.max(1_250.0) + 250.0;
    let planet_r = state.meta.planet_radius_meters;
    let map_width_km = state.meta.params.map_width_km.unwrap_or(3200.0);
    let cos_lat = deg_to_rad(origin_lat).cos().max(0.05);
    let pad_lat = rad_to_deg((limit + 300.0) / planet_r);
    let pad_lon = rad_to_deg((limit + 300.0) / (planet_r * cos_lat));
    let (min_lon_q, max_lon_q) = (origin_lon - pad_lon, origin_lon + pad_lon);
    let (min_lat_q, max_lat_q) = (origin_lat - pad_lat, origin_lat + pad_lat);

    let mut build = RiverBuild {
        origin_lon, origin_lat, planet_r, map_width_km, limit,
        segments: Vec::new(), polygons: Vec::new(), main_endpoints: FxHashMap::default(),
        min_x: f64::INFINITY, min_y: f64::INFINITY, max_x: f64::NEG_INFINITY, max_y: f64::NEG_INFINITY,
    };
    for river in &state.rivers {
        let touches = river.coordinates[..].as_chunks::<2>().0.iter().any(|c| {
            let (x, y) = (f64::from(c[0]), f64::from(c[1]));
            x >= min_lon_q && x <= max_lon_q && y >= min_lat_q && y <= max_lat_q
        }) || river.water_polygons.as_deref().unwrap_or(&[]).iter().any(|p| {
            p.outer_ring[..].as_chunks::<2>().0.iter().any(|c| {
                let (x, y) = (f64::from(c[0]), f64::from(c[1]));
                x >= min_lon_q && x <= max_lon_q && y >= min_lat_q && y <= max_lat_q
            })
        });
        if !touches { continue; }
        build.push_polyline(
            river.id, 0, &river.coordinates[..],
            river.width_meters_at_vertex.as_ref().map(|a| &a[..]),
            &river.discharge_at_vertex[..],
        );
        for (ci, ch) in river.channels.as_deref().unwrap_or(&[]).iter().enumerate() {
            build.push_polyline(
                river.id, ci as u32 + 1, &ch.coordinates[..],
                Some(&ch.width_meters_at_vertex[..]),
                &ch.discharge_at_vertex[..],
            );
        }
        for poly in river.water_polygons.as_deref().unwrap_or(&[]) {
            build.push_water_poly(river.id, poly);
        }
    }
    let water = build_city_local_water_index(state, origin_lon, origin_lat, limit, geom);
    let has_rivers = !build.segments.is_empty() || !build.polygons.is_empty();
    CityLocalRiverGuard {
        is_empty: !has_rivers && water.is_empty,
        has_rivers,
        river_min_x: build.min_x, river_min_y: build.min_y,
        river_max_x: build.max_x, river_max_y: build.max_y,
        segments: build.segments,
        polygons: build.polygons,
        main_endpoints: build.main_endpoints,
        water,
    }
}

pub fn classify_point_in_river(guard: &CityLocalRiverGuard, x_m: f64, y_m: f64, pad_m: f64) -> (bool, Option<u32>) {
    if !guard.has_rivers
        || x_m < guard.river_min_x - pad_m || x_m > guard.river_max_x + pad_m
        || y_m < guard.river_min_y - pad_m || y_m > guard.river_max_y + pad_m
    {
        return (false, None);
    }
    let pad2 = pad_m * pad_m;
    for p in &guard.polygons {
        if x_m < p.min_x - pad_m || x_m > p.max_x + pad_m || y_m < p.min_y - pad_m || y_m > p.max_y + pad_m {
            continue;
        }
        if point_in_flat_poly(x_m, y_m, &p.outer) && !p.holes.iter().any(|h| point_in_flat_poly(x_m, y_m, h)) {
            return (true, Some(p.river_id));
        }
        if pad_m > 0.0 && dist_sq_point_to_flat_ring(x_m, y_m, &p.outer) < pad2 {
            return (true, Some(p.river_id));
        }
    }
    for s in &guard.segments {
        let r = s.half_w + pad_m;
        if x_m < s.min_x - r || x_m > s.max_x + r || y_m < s.min_y - r || y_m > s.max_y + r { continue; }
        if dist_sq_point_to_segment(x_m, y_m, s.ax, s.ay, s.bx, s.by) < r * r {
            return (true, Some(s.river_id));
        }
    }
    (false, None)
}
