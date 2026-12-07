//! Port of packages/generator/src/routes/find-nearest-drawn-coast-point.ts.

use super::land_clearance_at::{clamp_floor, segments_touch_or_cross_2d, LandmassPolygonIndex, OceanClearance, OCEAN_CLEARANCE_GRID};
use super::landmass_index_of::is_inside_drawn_landmass;
use crate::core::{GeoBounds, WorldState};
use crate::gen::road_graph::{get_route_spatial_cache, is_ocean_cell, RouteSpatialCache};
use crate::gen::spline::Point2D;
use std::cell::RefCell;
use std::rc::Rc;

pub fn segment_crosses_drawn_coast(idx: &LandmassPolygonIndex, ax: f64, ay: f64, bx: f64, by: f64) -> bool {
    if idx.empty {
        return false;
    }
    let size = idx.size;
    let clamp_b = |v: f64| -> usize {
        if v < 0.0 {
            0
        } else if v >= size as f64 {
            size - 1
        } else {
            v as usize
        }
    };
    let pad = 1e-6;
    let x0 = clamp_b(((fmg_js::min(ax, bx) - pad - idx.min_lon) * idx.inv_step_lon).floor());
    let x1 = clamp_b(((fmg_js::max(ax, bx) + pad - idx.min_lon) * idx.inv_step_lon).floor());
    let y0 = clamp_b(((fmg_js::min(ay, by) - pad - idx.min_lat) * idx.inv_step_lat).floor());
    let y1 = clamp_b(((fmg_js::max(ay, by) + pad - idx.min_lat) * idx.inv_step_lat).floor());
    for by_cell in y0..=y1 {
        let row = by_cell * size;
        for bx_cell in x0..=x1 {
            let b = row + bx_cell;
            for k in idx.bucket_offsets[b] as usize..idx.bucket_offsets[b + 1] as usize {
                let ei = idx.bucket_edges[k] as usize;
                if segments_touch_or_cross_2d(ax, ay, bx, by, idx.edge_ax[ei], idx.edge_ay[ei], idx.edge_bx[ei], idx.edge_by[ei]) {
                    return true;
                }
            }
        }
    }
    false
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DrawnCoastPoint {
    pub pt: Point2D,
    pub outward_normal: Point2D,
    pub dist_deg: f64,
}

pub fn find_nearest_drawn_coast_point(
    idx: &LandmassPolygonIndex,
    lon: f64,
    lat: f64,
    max_radius_deg: f64,
    bounds: &GeoBounds,
) -> Option<DrawnCoastPoint> {
    if idx.empty {
        return None;
    }
    let size = idx.size as i64;
    let bx = clamp_floor((lon - idx.min_lon) * idx.inv_step_lon, idx.size);
    let by = clamp_floor((lat - idx.min_lat) * idx.inv_step_lat, idx.size);
    let max_rings = fmg_js::min(size as f64, (max_radius_deg / fmg_js::max(1e-6, idx.step_deg)).ceil() + 2.0);
    let eps_bound_lon = fmg_js::max(1e-5, (bounds.max_lon - bounds.min_lon) * 1e-4);
    let eps_bound_lat = fmg_js::max(1e-5, (bounds.max_lat - bounds.min_lat) * 1e-4);

    let is_map_frame_edge = |ax: f64, ay: f64, ex: f64, ey: f64| -> bool {
        ((ax - bounds.min_lon).abs() <= eps_bound_lon && (ex - bounds.min_lon).abs() <= eps_bound_lon)
            || ((ax - bounds.max_lon).abs() <= eps_bound_lon && (ex - bounds.max_lon).abs() <= eps_bound_lon)
            || ((ay - bounds.min_lat).abs() <= eps_bound_lat && (ey - bounds.min_lat).abs() <= eps_bound_lat)
            || ((ay - bounds.max_lat).abs() <= eps_bound_lat && (ey - bounds.max_lat).abs() <= eps_bound_lat)
    };

    let mut best_d2 = max_radius_deg * max_radius_deg;
    let mut best_cx = 0.0;
    let mut best_cy = 0.0;
    let mut best_edge_idx: i64 = -1;

    let mut ring: i64 = 0;
    while (ring as f64) <= max_rings {
        for y in by - ring..=by + ring {
            if y < 0 || y >= size {
                continue;
            }
            let edge_row = y == by - ring || y == by + ring;
            let mut x = bx - ring;
            while x <= bx + ring {
                if x >= 0 && x < size {
                    let b = (y * size + x) as usize;
                    for k in idx.bucket_offsets[b] as usize..idx.bucket_offsets[b + 1] as usize {
                        let ei = idx.bucket_edges[k] as usize;
                        let ax = idx.edge_ax[ei];
                        let ay = idx.edge_ay[ei];
                        let ex = idx.edge_bx[ei];
                        let ey = idx.edge_by[ei];
                        if is_map_frame_edge(ax, ay, ex, ey) {
                            continue;
                        }
                        let dx = ex - ax;
                        let dy = ey - ay;
                        let l2 = dx * dx + dy * dy;
                        let t = if l2 > 1e-18 { fmg_js::max(0.0, fmg_js::min(1.0, ((lon - ax) * dx + (lat - ay) * dy) / l2)) } else { 0.0 };
                        let cx = ax + dx * t;
                        let cy = ay + dy * t;
                        let d2 = (lon - cx) * (lon - cx) + (lat - cy) * (lat - cy);
                        if d2 < best_d2 {
                            best_d2 = d2;
                            best_cx = cx;
                            best_cy = cy;
                            best_edge_idx = ei as i64;
                        }
                    }
                }
                if ring == 0 {
                    break;
                }
                x += if edge_row { 1 } else { 2 * ring };
            }
        }
        let ruled_out = (ring - 1).max(0) as f64 * idx.step_deg;
        if best_edge_idx >= 0 && best_d2 <= ruled_out * ruled_out {
            break;
        }
        ring += 1;
    }

    if best_edge_idx < 0 {
        return None;
    }
    let bi = best_edge_idx as usize;
    let dx = idx.edge_bx[bi] - idx.edge_ax[bi];
    let dy = idx.edge_by[bi] - idx.edge_ay[bi];
    let len = {
        let h = fmg_js::math::hypot2(dx, dy);
        if fmg_js::truthy(h) {
            h
        } else {
            1.0
        }
    };
    let mut nx = -dy / len;
    let mut ny = dx / len;
    let probe = 1.5e-4;
    let pos_in = is_inside_drawn_landmass(idx, best_cx + nx * probe, best_cy + ny * probe);
    let neg_in = is_inside_drawn_landmass(idx, best_cx - nx * probe, best_cy - ny * probe);
    if pos_in && !neg_in {
        nx = -nx;
        ny = -ny;
    } else if pos_in == neg_in && nx * (best_cx - lon) + ny * (best_cy - lat) < 0.0 {
        nx = -nx;
        ny = -ny;
    }
    Some(DrawnCoastPoint { pt: [best_cx, best_cy], outward_normal: [nx, ny], dist_deg: best_d2.sqrt() })
}

thread_local! {
    /// `oceanClearanceCache`, keyed by the route spatial cache object.
    static OCEAN_CLEARANCE_CACHE: RefCell<Option<(Rc<RouteSpatialCache>, Rc<OceanClearance>)>> = const { RefCell::new(None) };
}

pub fn ocean_clearance_of(state: &WorldState) -> Rc<OceanClearance> {
    let owner = get_route_spatial_cache(state);
    if let Some(had) = OCEAN_CLEARANCE_CACHE.with(|c| c.borrow().as_ref().filter(|(o, _)| Rc::ptr_eq(o, &owner)).map(|(_, v)| v.clone())) {
        return had;
    }
    let mesh = &state.mesh;
    let n = mesh.cell_count as usize;
    let size = OCEAN_CLEARANCE_GRID;
    let mut min_lon = f64::INFINITY;
    let mut max_lon = f64::NEG_INFINITY;
    let mut min_lat = f64::INFINITY;
    let mut max_lat = f64::NEG_INFINITY;
    for c in 0..n {
        let x = mesh.cell_lon[c] as f64;
        let y = mesh.cell_lat[c] as f64;
        if x < min_lon {
            min_lon = x;
        }
        if x > max_lon {
            max_lon = x;
        }
        if y < min_lat {
            min_lat = y;
        }
        if y > max_lat {
            max_lat = y;
        }
    }
    let step_lon = fmg_js::max(1e-6, max_lon - min_lon) / size as f64;
    let step_lat = fmg_js::max(1e-6, max_lat - min_lat) / size as f64;
    let inv_step_lon = 1.0 / step_lon;
    let inv_step_lat = 1.0 / step_lat;
    let mut rings = vec![-1i32; size * size];
    let mut frontier: Vec<usize> = Vec::new();
    let mut square_of = vec![-1i64; n];
    let mut land_offsets = vec![0u32; size * size + 1];
    for c in 0..n {
        if is_ocean_cell(state, c) {
            continue;
        }
        let bx = clamp_floor((mesh.cell_lon[c] as f64 - min_lon) * inv_step_lon, size) as usize;
        let by = clamp_floor((mesh.cell_lat[c] as f64 - min_lat) * inv_step_lat, size) as usize;
        square_of[c] = (by * size + bx) as i64;
        land_offsets[by * size + bx + 1] += 1;
        if rings[by * size + bx] != 0 {
            rings[by * size + bx] = 0;
            frontier.push(by * size + bx);
        }
    }
    for b in 0..size * size {
        land_offsets[b + 1] += land_offsets[b];
    }
    let mut land_cells = vec![0u32; land_offsets[size * size] as usize];
    {
        let mut cursor = land_offsets.clone();
        for c in 0..n {
            if square_of[c] >= 0 {
                let sq = square_of[c] as usize;
                land_cells[cursor[sq] as usize] = c as u32;
                cursor[sq] += 1;
            }
        }
    }
    let mut ring = 1;
    while !frontier.is_empty() {
        let mut next: Vec<usize> = Vec::new();
        for &b in &frontier {
            let bx = (b % size) as i64;
            let by = ((b - b % size) / size) as i64;
            for dy in -1..=1i64 {
                for dx in -1..=1i64 {
                    let x = bx + dx;
                    let y = by + dy;
                    if x < 0 || y < 0 || x >= size as i64 || y >= size as i64 {
                        continue;
                    }
                    let idx = (y as usize) * size + x as usize;
                    if rings[idx] != -1 {
                        continue;
                    }
                    rings[idx] = ring;
                    next.push(idx);
                }
            }
        }
        frontier = next;
        ring += 1;
    }
    let step = fmg_js::min(step_lon, step_lat);
    let clear_deg: Vec<f32> = rings.iter().map(|&r| if r < 0 { 1e9 } else { ((r - 2).max(0) as f64 * step) as f32 }).collect();
    let built = Rc::new(OceanClearance {
        min_lon,
        min_lat,
        inv_step_lon,
        inv_step_lat,
        size,
        clear_deg,
        step_deg: step,
        land_offsets,
        land_cells,
    });
    OCEAN_CLEARANCE_CACHE.with(|c| *c.borrow_mut() = Some((owner, built.clone())));
    built
}
