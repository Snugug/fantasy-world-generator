//! City-local ocean, lake, harbor-quay, and civic-plaza spatial guard index matching
//! `build-city-local-water-index.ts` and `city-local-water-index.ts`.

use super::local_poly_geom::{
    dequantize_ring, dist_sq_point_to_interior_edges, dist_sq_point_to_segment, flat_ring_abs_area,
    is_clip_boundary_edge, make_local_poly, point_in_flat_poly, project_and_clip_ring, seg_seg_dist_sq,
    segment_near_ring_edges, LocalWaterPoly,
};
use super::macro_clip::point_in_ring;
use crate::core::city_geometry::{CityGroundKind, CityWaterKind, RealizedSettlementGeometry};
use crate::core::geo::{deg_to_rad, rad_to_deg};
use crate::core::{WaterbodyKind, WorldState};

#[derive(Clone, Debug)]
pub struct CityLocalWaterIndex {
    pub is_empty: bool,
    pub has_local_ocean: bool,
    pub clip_r: f64,
    pub land_polys: Vec<LocalWaterPoly>,
    pub lake_polys: Vec<LocalWaterPoly>,
    pub shore_edges: Vec<f64>,
    pub shore_min_x: f64,
    pub shore_min_y: f64,
    pub shore_max_x: f64,
    pub shore_max_y: f64,
    pub quay_polys: Vec<LocalWaterPoly>,
    pub plaza_polys: Vec<LocalWaterPoly>,
    pub station_outline: Option<LocalWaterPoly>,
}

fn ring_abs_area(ring: &[[f64; 2]]) -> f64 {
    let n = ring.len();
    if n < 3 { return 0.0; }
    let mut area = 0.0;
    let mut j = n - 1;
    for i in 0..n {
        area += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
        j = i;
    }
    area.abs() * 0.5
}

fn group_rings_into_polys(rings: &[Vec<[f64; 2]>]) -> Vec<Vec<Vec<[f64; 2]>>> {
    let mut indexed: Vec<(usize, f64)> = rings
        .iter()
        .enumerate()
        .filter(|(_, r)| r.len() >= 3)
        .map(|(i, r)| (i, ring_abs_area(r)))
        .filter(|(_, a)| *a > 1e-12)
        .collect();
    indexed.sort_by(|a, b| b.1.total_cmp(&a.1));
    let mut out: Vec<Vec<Vec<[f64; 2]>>> = Vec::new();
    let mut out_areas: Vec<f64> = Vec::new();
    for (idx, area) in indexed {
        let ring = &rings[idx];
        let pt = ring[0];
        let mut parent: Option<usize> = None;
        let mut best_area = f64::INFINITY;
        for (oi, poly) in out.iter().enumerate() {
            if out_areas[oi] > area && out_areas[oi] < best_area && point_in_ring(pt, &poly[0]) {
                let in_hole = poly[1..].iter().any(|h| point_in_ring(pt, h));
                if !in_hole {
                    best_area = out_areas[oi];
                    parent = Some(oi);
                }
            }
        }
        if let Some(p) = parent {
            out[p].push(ring.clone());
        } else {
            out.push(vec![ring.clone()]);
            out_areas.push(area);
        }
    }
    out
}

fn collect_shore_edges(polys: &[LocalWaterPoly], clip_r: f64, out: &mut Vec<f64>) {
    let mut push_ring = |ring: &[f64]| {
        let n = ring.len() >> 1;
        let mut j = n.saturating_sub(1);
        for i in 0..n {
            let (ax, ay, bx, by) = (ring[j * 2], ring[j * 2 + 1], ring[i * 2], ring[i * 2 + 1]);
            j = i;
            if !is_clip_boundary_edge(ax, ay, bx, by, clip_r) {
                out.extend_from_slice(&[ax, ay, bx, by]);
            }
        }
    };
    for p in polys {
        push_ring(&p.outer);
        for h in &p.holes { push_ring(h); }
    }
}

fn project_grouped_polys(
    rings: &[Vec<[f64; 2]>],
    origin_lon: f64,
    origin_lat: f64,
    planet_r: f64,
    clip_r: f64,
    bounds_q: [f64; 4],
    check_full_cover: bool,
) -> Option<Vec<LocalWaterPoly>> {
    let full_area = 4.0 * clip_r * clip_r;
    let mut out = Vec::new();
    for poly in group_rings_into_polys(rings) {
        let Some(outer_geo) = poly.first() else { continue };
        let (mut x0, mut y0, mut x1, mut y1) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
        for &[lon, lat] in outer_geo {
            x0 = x0.min(lon); y0 = y0.min(lat); x1 = x1.max(lon); y1 = y1.max(lat);
        }
        if x1 < bounds_q[0] || x0 > bounds_q[2] || y1 < bounds_q[1] || y0 > bounds_q[3] { continue; }
        let Some(outer) = project_and_clip_ring(outer_geo, origin_lon, origin_lat, planet_r, clip_r) else { continue };
        let holes: Vec<Vec<f64>> = poly[1..]
            .iter()
            .filter_map(|h| project_and_clip_ring(h, origin_lon, origin_lat, planet_r, clip_r))
            .collect();
        if check_full_cover && holes.is_empty() && flat_ring_abs_area(&outer) >= full_area - 1.0 {
            return None;
        }
        out.push(make_local_poly(outer, holes));
    }
    Some(out)
}

fn city_quays_plazas_and_station(
    geom: Option<&RealizedSettlementGeometry>,
) -> (Vec<LocalWaterPoly>, Vec<LocalWaterPoly>, Option<LocalWaterPoly>) {
    let (mut quays, mut plazas, mut station) = (Vec::new(), Vec::new(), None);
    let Some(g) = geom else { return (quays, plazas, station) };
    for wa in &g.water_areas {
        if wa.kind == CityWaterKind::Quay {
            if let Some(p) = dequantize_ring(&wa.ring[..]) { quays.push(p); }
        }
    }
    for ga in &g.ground_areas {
        if ga.kind == CityGroundKind::Plaza {
            if let Some(p) = dequantize_ring(&ga.ring[..]) { plazas.push(p); }
        }
    }
    if let Some(Some(ref outline)) = g.transit_hubs.as_ref().and_then(|h| h.rail_station_outline_m.as_ref()) {
        if outline.len() >= 3 {
            let flat: Vec<f64> = outline.iter().flat_map(|&[x, y]| [x, y]).collect();
            station = Some(make_local_poly(flat, Vec::new()));
        }
    }
    (quays, plazas, station)
}

pub fn build_city_local_water_index(
    state: &WorldState,
    origin_lon: f64,
    origin_lat: f64,
    limit: f64,
    geom: Option<&RealizedSettlementGeometry>,
) -> CityLocalWaterIndex {
    let planet_r = state.meta.planet_radius_meters;
    let clip_r = limit + 600.0;
    let cos_lat = deg_to_rad(origin_lat).cos().max(0.05);
    let pad_lat = rad_to_deg((clip_r + 200.0) / planet_r);
    let pad_lon = rad_to_deg((clip_r + 200.0) / (planet_r * cos_lat));
    let bq = [origin_lon - pad_lon, origin_lat - pad_lat, origin_lon + pad_lon, origin_lat + pad_lat];

    let land = if state.landmass_polygons.is_empty() {
        None
    } else {
        project_grouped_polys(&state.landmass_polygons, origin_lon, origin_lat, planet_r, clip_r, bq, true)
    };
    let has_local_ocean = land.is_some();
    let land_polys = land.unwrap_or_default();
    let mut lake_polys = Vec::new();
    for wb in &state.waterbodies {
        if wb.id < 1 || wb.kind == WaterbodyKind::Ocean || wb.polygon_rings.is_empty() { continue; }
        if let Some(ps) = project_grouped_polys(&wb.polygon_rings, origin_lon, origin_lat, planet_r, clip_r, bq, false) {
            lake_polys.extend(ps);
        }
    }
    let mut shore_edges = Vec::new();
    if has_local_ocean { collect_shore_edges(&land_polys, clip_r, &mut shore_edges); }
    if !lake_polys.is_empty() { collect_shore_edges(&lake_polys, clip_r, &mut shore_edges); }
    let (mut sx0, mut sy0, mut sx1, mut sy1) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for pair in shore_edges.as_chunks::<2>().0 {
        sx0 = sx0.min(pair[0]); sy0 = sy0.min(pair[1]); sx1 = sx1.max(pair[0]); sy1 = sy1.max(pair[1]);
    }
    let (quay_polys, plaza_polys, station_outline) = city_quays_plazas_and_station(geom);
    let is_empty = !has_local_ocean && lake_polys.is_empty() && quay_polys.is_empty() && plaza_polys.is_empty();
    CityLocalWaterIndex {
        is_empty, has_local_ocean, clip_r, land_polys, lake_polys, shore_edges,
        shore_min_x: sx0, shore_min_y: sy0, shore_max_x: sx1, shore_max_y: sy1,
        quay_polys, plaza_polys, station_outline,
    }
}

pub fn classify_point_in_poly(poly: &LocalWaterPoly, x_m: f64, y_m: f64, pad_m: f64, clip_r: f64) -> bool {
    if x_m < poly.min_x - pad_m || x_m > poly.max_x + pad_m || y_m < poly.min_y - pad_m || y_m > poly.max_y + pad_m {
        return false;
    }
    if point_in_flat_poly(x_m, y_m, &poly.outer) {
        for h in &poly.holes {
            if point_in_flat_poly(x_m, y_m, h) {
                return pad_m > 0.0 && dist_sq_point_to_interior_edges(x_m, y_m, h, clip_r) < pad_m * pad_m;
            }
        }
        return true;
    }
    pad_m > 0.0 && dist_sq_point_to_interior_edges(x_m, y_m, &poly.outer, clip_r) < pad_m * pad_m
}

pub fn classify_point_in_ocean_or_lake(water: &CityLocalWaterIndex, x_m: f64, y_m: f64, pad_m: f64) -> bool {
    if water.has_local_ocean {
        let on_land = water.land_polys.iter().any(|lp| {
            x_m >= lp.min_x && x_m <= lp.max_x && y_m >= lp.min_y && y_m <= lp.max_y
                && point_in_flat_poly(x_m, y_m, &lp.outer)
                && !lp.holes.iter().any(|h| point_in_flat_poly(x_m, y_m, h))
        });
        if !on_land { return true; }
    }
    if water.lake_polys.iter().any(|p| classify_point_in_poly(p, x_m, y_m, 0.0, water.clip_r)) { return true; }
    if pad_m > 0.0 && !water.shore_edges.is_empty()
        && x_m >= water.shore_min_x - pad_m && x_m <= water.shore_max_x + pad_m
        && y_m >= water.shore_min_y - pad_m && y_m <= water.shore_max_y + pad_m
    {
        let pad2 = pad_m * pad_m;
        for e in water.shore_edges.as_chunks::<4>().0 {
            if dist_sq_point_to_segment(x_m, y_m, e[0], e[1], e[2], e[3]) < pad2 { return true; }
        }
    }
    false
}

pub fn segment_hits_ocean_or_lake(water: &CityLocalWaterIndex, ax: f64, ay: f64, bx: f64, by: f64, pad_m: f64) -> bool {
    let (s_min_x, s_max_x) = (ax.min(bx) - pad_m, ax.max(bx) + pad_m);
    let (s_min_y, s_max_y) = (ay.min(by) - pad_m, ay.max(by) + pad_m);
    if !water.shore_edges.is_empty()
        && water.shore_max_x >= s_min_x && water.shore_min_x <= s_max_x
        && water.shore_max_y >= s_min_y && water.shore_min_y <= s_max_y
    {
        let pad2 = pad_m * pad_m;
        for e in water.shore_edges.as_chunks::<4>().0 {
            if e[0].max(e[2]) < s_min_x || e[0].min(e[2]) > s_max_x { continue; }
            if e[1].max(e[3]) < s_min_y || e[1].min(e[3]) > s_max_y { continue; }
            let d2 = seg_seg_dist_sq([ax, ay], [bx, by], [e[0], e[1]], [e[2], e[3]]);
            if if pad_m > 0.0 { d2 < pad2 } else { d2 <= 1e-12 } { return true; }
        }
    }
    classify_point_in_ocean_or_lake(water, bx, by, pad_m)
}

pub fn classify_point_in_poly_list(polys: &[LocalWaterPoly], x_m: f64, y_m: f64, pad_m: f64) -> bool {
    polys.iter().any(|p| classify_point_in_poly(p, x_m, y_m, pad_m, 0.0))
}

pub fn segment_hits_poly_list(polys: &[LocalWaterPoly], ax: f64, ay: f64, bx: f64, by: f64, pad_m: f64) -> bool {
    polys.iter().any(|p| {
        classify_point_in_poly(p, bx, by, pad_m, 0.0) || segment_near_ring_edges(ax, ay, bx, by, &p.outer, pad_m, 0.0)
    })
}
