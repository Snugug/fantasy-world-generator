//! Deflected city railway & station rail-spur hit-testing mirroring
//! `packages/tiles/src/spatial-index/hit-test-deflected-rail.ts`.

use super::geom::point_to_segment_dist_sq;
use super::SpatialHitIndex;
use crate::core::{
    lon_lat_to_local_meters, CityStreetTier, CityTransitHubs, RealizedSettlementGeometry, Route,
    RouteMedium, Settlement, CITY_METER_SCALE,
};
use crate::loaded_world::LoadedWorld;
use std::collections::HashSet;

#[derive(Clone, Copy)]
pub struct SuppressedLandCity {
    pub lon: f64,
    pub lat: f64,
    pub hand_off_r: f64,
}

struct RailDeflectionContext {
    node_x: f64,
    node_y: f64,
    hx: f64,
    hy: f64,
    sx: f64,
    sy: f64,
    bell_r: f64,
    la: f64,
    lb: f64,
    has_throat: bool,
    lead: f64,
    bend: f64,
    reach: f64,
    ux: f64,
    uy: f64,
    influence_r: f64,
}

fn build_rail_deflection_context(
    cand: &Settlement,
    first_rt: &Route,
    hubs: &CityTransitHubs,
    hub_meters: [f64; 2],
    radius_m: f64,
) -> Option<RailDeflectionContext> {
    let fc = first_rt.coordinates.as_slice();
    if fc.len() < 4 {
        return None;
    }
    let (node_lon, node_lat) = if first_rt.from_settlement_id == cand.id as i32 {
        (fc[0] as f64, fc[1] as f64)
    } else {
        (fc[fc.len() - 2] as f64, fc[fc.len() - 1] as f64)
    };
    let [node_x, node_y] = lon_lat_to_local_meters(cand.lon, cand.lat, node_lon, node_lat, radius_m);
    let [hx, hy] = hub_meters;
    let (sx, sy) = (hx - node_x, hy - node_y);
    let bell_r = hubs.rail_deflect_radius_m.max(2.5 * (sx * sx + sy * sy).sqrt());
    let la = hubs.rail_throat_ends_m.a.max(0.0);
    let lb = hubs.rail_throat_ends_m.b.max(0.0);
    let has_throat = la > 0.0 || lb > 0.0;
    let lead = 60.0;
    let bend = 320.0_f64.max(1.5 * la.max(lb));
    let reach = la.max(lb) + lead + bend;
    let (ux, uy) = (hubs.rail_axis_rad.cos(), hubs.rail_axis_rad.sin());
    let influence_r = bell_r.max(reach) + 120.0;
    Some(RailDeflectionContext {
        node_x, node_y, hx, hy, sx, sy, bell_r, la, lb, has_throat, lead, bend, reach, ux, uy, influence_r,
    })
}

fn map_deflected_rail_point(ctx: &RailDeflectionContext, px: f64, py: f64) -> [f64; 2] {
    let (mut x, mut y) = (px, py);
    let (dx_b, dy_b) = (x - ctx.node_x, y - ctx.node_y);
    let r_bell = (dx_b * dx_b + dy_b * dy_b).sqrt();
    if r_bell < ctx.bell_r {
        let w = 0.5 * (1.0 + ((std::f64::consts::PI * r_bell) / ctx.bell_r).cos());
        x += w * ctx.sx;
        y += w * ctx.sy;
    }
    if ctx.has_throat {
        let (rdx, rdy) = (x - ctx.hx, y - ctx.hy);
        let r = (rdx * rdx + rdy * rdy).sqrt();
        if r > 0.0 && r < ctx.reach {
            let side = if ctx.la > 0.0 && ctx.lb > 0.0 {
                if rdx * ctx.ux + rdy * ctx.uy >= 0.0 { 1.0 } else { -1.0 }
            } else if ctx.la > 0.0 {
                1.0
            } else {
                -1.0
            };
            let (ex, ey) = (ctx.ux * side, ctx.uy * side);
            let inner = (if side > 0.0 { ctx.la } else { ctx.lb }) + ctx.lead;
            if r <= inner {
                x = ctx.hx + ex * r;
                y = ctx.hy + ey * r;
            } else if r < inner + ctx.bend {
                let g = 0.5 * (1.0 + ((std::f64::consts::PI * (r - inner)) / ctx.bend).cos());
                let phi = (ex * rdy - ey * rdx).atan2(ex * rdx + ey * rdy) * (1.0 - g);
                let (c, s) = (phi.cos(), phi.sin());
                x = ctx.hx + r * (c * ex - s * ey);
                y = ctx.hy + r * (c * ey + s * ex);
            }
        }
    }
    [x, y]
}

fn min_station_rail_spur_dist_sq(geom: &RealizedSettlementGeometry, dx_m: f64, dy_m: f64) -> f64 {
    let mut best = f64::INFINITY;
    for st in &geom.streets {
        if st.tier != CityStreetTier::RailSpur {
            continue;
        }
        let coords = st.coords.as_slice();
        let n_pts = coords.len() >> 1;
        for k in 0..n_pts.saturating_sub(1) {
            let ax = coords[k * 2] as f64 / CITY_METER_SCALE;
            let ay = coords[k * 2 + 1] as f64 / CITY_METER_SCALE;
            let bx = coords[(k + 1) * 2] as f64 / CITY_METER_SCALE;
            let by = coords[(k + 1) * 2 + 1] as f64 / CITY_METER_SCALE;
            let d2 = point_to_segment_dist_sq(dx_m, dy_m, ax, ay, bx, by);
            if d2 < best {
                best = d2;
            }
        }
    }
    best
}

/// The nearest rail route found so far and its squared distance, updated in place.
struct BestRail<'p> {
    best_rail: &'p mut Option<usize>,
    best_dist_sq_m: &'p mut f64,
}

fn hit_test_deflected_route(
    cand: &Settlement,
    rt_idx: usize,
    rt: &Route,
    ctx: &RailDeflectionContext,
    [dx_m, dy_m]: [f64; 2],
    radius_m: f64,
    best: BestRail<'_>,
) {
    let BestRail { best_rail, best_dist_sq_m } = best;
    let c = rt.coordinates.as_slice();
    let pt_count = c.len() >> 1;
    for k in 0..pt_count.saturating_sub(1) {
        let [ax0, ay0] = lon_lat_to_local_meters(cand.lon, cand.lat, c[k * 2] as f64, c[k * 2 + 1] as f64, radius_m);
        let [bx0, by0] = lon_lat_to_local_meters(
            cand.lon,
            cand.lat,
            c[(k + 1) * 2] as f64,
            c[(k + 1) * 2 + 1] as f64,
            radius_m,
        );
        let pad = ctx.influence_r + 250.0;
        if ax0.max(bx0) < -pad || ax0.min(bx0) > pad || ay0.max(by0) < -pad || ay0.min(by0) > pad {
            continue;
        }
        let (sdx, sdy) = (bx0 - ax0, by0 - ay0);
        let seg_len = (sdx * sdx + sdy * sdy).sqrt();
        let steps = ((seg_len / 40.0).ceil() as usize).clamp(1, 48);
        let mut prev = map_deflected_rail_point(ctx, ax0, ay0);
        for s_idx in 1..=steps {
            let t = s_idx as f64 / steps as f64;
            let cur = map_deflected_rail_point(ctx, ax0 + (bx0 - ax0) * t, ay0 + (by0 - ay0) * t);
            let d2 = point_to_segment_dist_sq(dx_m, dy_m, prev[0], prev[1], cur[0], cur[1]);
            if d2 <= *best_dist_sq_m {
                let mx = (prev[0] + cur[0]) * 0.5 - ctx.hx;
                let my = (prev[1] + cur[1]) * 0.5 - ctx.hy;
                let side = if ctx.la > 0.0 && ctx.lb > 0.0 {
                    if mx * ctx.ux + my * ctx.uy >= 0.0 { 1.0 } else { -1.0 }
                } else if ctx.la > 0.0 {
                    1.0
                } else {
                    -1.0
                };
                let t_len = if side > 0.0 { ctx.la } else { ctx.lb };
                if !ctx.has_throat || mx * mx + my * my >= t_len * t_len {
                    *best_dist_sq_m = d2;
                    *best_rail = Some(rt_idx);
                }
            }
            prev = cur;
        }
    }
}

pub struct DeflectedRailHit {
    pub best_rail_idx: Option<usize>,
    pub best_dist_sq_m: f64,
    pub suppressed_rail_ids: HashSet<u32>,
    pub suppressed_land_cities: Vec<SuppressedLandCity>,
}

#[inline]
fn within_rail_influence(ctx: &RailDeflectionContext, dx_m: f64, dy_m: f64) -> bool {
    let (n_dx, n_dy) = (dx_m - ctx.node_x, dy_m - ctx.node_y);
    let (h_dx, h_dy) = (dx_m - ctx.hx, dy_m - ctx.hy);
    let inf_r2 = ctx.influence_r * ctx.influence_r;
    n_dx * n_dx + n_dy * n_dy <= inf_r2 || h_dx * h_dx + h_dy * h_dy <= inf_r2
}

fn hit_test_city_rail_candidate(
    index: &SpatialHitIndex,
    world: &LoadedWorld,
    s_idx: usize,
    lon: f64,
    lat: f64,
    hit: &mut DeflectedRailHit,
) {
    let radius_m = world.state.meta.planet_radius_meters;
    let cand = &world.state.settlements[s_idx];
    let Some((geom, _)) = index.resolve_settlement_geom(world, s_idx) else { return };
    let Some(ref hubs) = geom.transit_hubs else { return };
    let [dx_m, dy_m] = lon_lat_to_local_meters(cand.lon, cand.lat, lon, lat, radius_m);
    if hubs.road_hand_off_radius_m > 20.0 {
        hit.suppressed_land_cities.push(SuppressedLandCity {
            lon: cand.lon,
            lat: cand.lat,
            hand_off_r: hubs.road_hand_off_radius_m,
        });
    }
    let Some(hub_meters) = hubs.rail_hub_meters else { return };
    if hubs.rail_deflect_radius_m <= 0.0 {
        return;
    }
    let city_rail_indices: Vec<usize> = world
        .state
        .routes
        .iter()
        .enumerate()
        .filter(|(_, r)| {
            r.medium == RouteMedium::Rail
                && (r.from_settlement_id == cand.id as i32 || r.to_settlement_id == cand.id as i32)
        })
        .map(|(i, _)| i)
        .collect();
    if city_rail_indices.is_empty() {
        return;
    }
    let first_idx = city_rail_indices[0];
    let first_rt = &world.state.routes[first_idx];
    let Some(ctx) = build_rail_deflection_context(cand, first_rt, hubs, hub_meters, radius_m) else {
        return;
    };
    if !within_rail_influence(&ctx, dx_m, dy_m) {
        return;
    }
    let spur_d2 = min_station_rail_spur_dist_sq(geom, dx_m, dy_m);
    if spur_d2 <= hit.best_dist_sq_m {
        hit.best_dist_sq_m = spur_d2;
        hit.best_rail_idx = Some(first_idx);
    }
    for rt_idx in city_rail_indices {
        let rt = &world.state.routes[rt_idx];
        hit.suppressed_rail_ids.insert(rt.id);
        hit_test_deflected_route(cand, rt_idx, rt, &ctx, [dx_m, dy_m], radius_m, BestRail {
            best_rail: &mut hit.best_rail_idx, best_dist_sq_m: &mut hit.best_dist_sq_m,
        });
    }
}

pub fn hit_test_deflected_city_rail(
    index: &SpatialHitIndex,
    world: &LoadedWorld,
    s_hits: &[u32],
    lon: f64,
    lat: f64,
    line_tol_meters: f64,
) -> DeflectedRailHit {
    let mut hit = DeflectedRailHit {
        best_rail_idx: None,
        best_dist_sq_m: line_tol_meters * line_tol_meters,
        suppressed_rail_ids: HashSet::new(),
        suppressed_land_cities: Vec::new(),
    };
    for &s_idx_u32 in s_hits {
        hit_test_city_rail_candidate(index, world, s_idx_u32 as usize, lon, lat, &mut hit);
    }
    hit
}
