//! Local meter-space clipping and bank-margin queries for `River.channels` and `River.water_polygons`
//! inside `CitySiteContext`, keeping dry mid-river islands buildable and curving banks exact.

use super::clip_world_ring_to_local_box::{clip_coords_to_local_runs, point_in_ring_with_bbox};
use super::get_world_water_index::{CachedWorldWaterIndex, LocalRiverRun, MeterRingWithBbox};
use crate::core::{compute_river_half_width_m, Settlement, WorldState};
use crate::gen::city::geom_helpers::{clip_ring_to_square_box, dist_point_to_segment_sq, ring_bbox, Pt};

#[derive(Clone, Debug)]
pub struct LocalRiverWaterPoly {
    pub river_id: u32,
    pub outer: MeterRingWithBbox,
    pub islands: Vec<MeterRingWithBbox>,
}

fn clip_flat_f32_ring_to_local(
    flat: &[f32],
    origin_lon: f64,
    origin_lat: f64,
    m_per_deg_lon: f64,
    m_per_deg_lat: f64,
    clip_bound_m: f64,
) -> Option<Vec<Pt>> {
    let n = flat.len() >> 1;
    if n < 3 {
        return None;
    }
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    let mut pts = Vec::with_capacity(n);
    for i in 0..n {
        let x = (flat[i * 2] as f64 - origin_lon) * m_per_deg_lon;
        let y = (flat[i * 2 + 1] as f64 - origin_lat) * m_per_deg_lat;
        if x < min_x { min_x = x; }
        if y < min_y { min_y = y; }
        if x > max_x { max_x = x; }
        if y > max_y { max_y = y; }
        pts.push([x, y]);
    }
    if max_x < -clip_bound_m || min_x > clip_bound_m || max_y < -clip_bound_m || min_y > clip_bound_m {
        return None;
    }
    let clipped = clip_ring_to_square_box(&pts, clip_bound_m);
    if clipped.len() >= 3 { Some(clipped) } else { None }
}

/// Clips all nearby river main stems, secondary `channels`, and `water_polygons` into local city meters.
#[allow(clippy::too_many_arguments)]
pub(crate) fn extract_local_rivers_and_polys(
    state: &WorldState,
    water_idx: &CachedWorldWaterIndex,
    settlement: &Settlement,
    m_per_deg_lon: f64,
    m_per_deg_lat: f64,
    river_limit: f64,
    q_min_lon: f64,
    q_max_lon: f64,
    q_min_lat: f64,
    q_max_lat: f64,
) -> (Vec<LocalRiverRun>, Vec<LocalRiverWaterPoly>) {
    let map_width_km = state.meta.params.map_width_km.unwrap_or(3200.0);
    let mut local_river_runs: Vec<LocalRiverRun> = Vec::new();
    let mut local_river_polys: Vec<LocalRiverWaterPoly> = Vec::new();

    for r in &water_idx.rivers {
        if r.max_lon < q_min_lon || r.min_lon > q_max_lon || r.max_lat < q_min_lat || r.min_lat > q_max_lat {
            continue;
        }
        let river = &state.rivers[r.river];
        let mut push_line = |coords: &[f32], discharges: &[f32], widths: Option<&[f32]>| {
            let runs = clip_coords_to_local_runs(coords, settlement.lon, settlement.lat, m_per_deg_lon, m_per_deg_lat, river_limit);
            if runs.is_empty() {
                return;
            }
            let count = coords.len() >> 1;
            // Measure local river width & flux strictly at the NEAREST vertex to the settlement
            // (never `max_w` across 5 km, which grabbed wide downstream estuary mouths and inflated
            // upstream city river width into a phantom 500 m water barrier!).
            let mut best_d_sq = f64::INFINITY;
            let mut local_q = 0.6_f64;
            let mut local_w = 0.0_f64;
            for i in 0..count {
                let rx = (coords[i * 2] as f64 - settlement.lon) * m_per_deg_lon;
                let ry = (coords[i * 2 + 1] as f64 - settlement.lat) * m_per_deg_lat;
                let d_sq = rx * rx + ry * ry;
                if d_sq < best_d_sq {
                    best_d_sq = d_sq;
                    local_q = discharges.get(i).map(|&v| v as f64).unwrap_or(0.6);
                    local_w = widths.and_then(|w| w.get(i).copied()).map_or(0.0, |v| v as f64);
                }
            }
            let half_width_m = if local_w > 0.0 {
                local_w * 0.5
            } else {
                compute_river_half_width_m(local_q, map_width_km)
            };
            for pts in runs {
                let bbox = ring_bbox(&pts);
                local_river_runs.push(LocalRiverRun {
                    river_id: river.id,
                    name: river.name.clone(),
                    pts,
                    half_width_m,
                    discharge: local_q,
                    bbox,
                });
            }
        };

        // Main stem (only add centerline run if no water_polygons cover this river, or as slim reference)
        push_line(
            &river.coordinates,
            &river.discharge_at_vertex,
            river.width_meters_at_vertex.as_deref().map(|v| &**v),
        );
        if let Some(ref channels) = river.channels {
            for ch in channels {
                push_line(&ch.coordinates, &ch.discharge_at_vertex, Some(&ch.width_meters_at_vertex));
            }
        }
        if let Some(ref polys) = river.water_polygons {
            for poly in polys {
                let Some(outer_m) = clip_flat_f32_ring_to_local(
                    &poly.outer_ring,
                    settlement.lon,
                    settlement.lat,
                    m_per_deg_lon,
                    m_per_deg_lat,
                    river_limit,
                ) else {
                    continue;
                };
                let outer = MeterRingWithBbox { bbox: ring_bbox(&outer_m), ring: outer_m };
                let mut islands = Vec::new();
                for isl in &poly.islands {
                    if let Some(isl_m) = clip_flat_f32_ring_to_local(
                        isl,
                        settlement.lon,
                        settlement.lat,
                        m_per_deg_lon,
                        m_per_deg_lat,
                        river_limit,
                    ) {
                        islands.push(MeterRingWithBbox { bbox: ring_bbox(&isl_m), ring: isl_m });
                    }
                }
                local_river_polys.push(LocalRiverWaterPoly { river_id: river.id, outer, islands });
            }
        }
    }

    (local_river_runs, local_river_polys)
}

fn near_ring_edges(ring: &[Pt], x: f64, y: f64, margin_sq: f64) -> bool {
    let n = ring.len();
    if n < 2 {
        return false;
    }
    for i in 0..n {
        let a = ring[i];
        let b = ring[(i + 1) % n];
        if dist_point_to_segment_sq(x, y, a[0], a[1], b[0], b[1]) <= margin_sq {
            return true;
        }
    }
    false
}

/// True if `(x, y)` lies inside a clipped river water polygon (excluding dry island holes) OR
/// within `extra_margin_m` of any river bank / island shore edge.
pub fn point_in_local_river_polys(polys: &[LocalRiverWaterPoly], x: f64, y: f64, extra_margin_m: f64) -> bool {
    let margin = extra_margin_m.max(0.0);
    let margin_sq = margin * margin;
    for p in polys {
        let [bx0, by0, bx1, by1] = p.outer.bbox;
        if x < bx0 - margin || x > bx1 + margin || y < by0 - margin || y > by1 + margin {
            continue;
        }
        let in_outer = point_in_ring_with_bbox(x, y, &p.outer);
        if in_outer {
            let mut in_island = false;
            for isl in &p.islands {
                if point_in_ring_with_bbox(x, y, isl) {
                    in_island = true;
                    if margin > 0.0 && near_ring_edges(&isl.ring, x, y, margin_sq) {
                        return true;
                    }
                    break;
                }
            }
            if !in_island {
                return true;
            }
        } else if margin > 0.0 && near_ring_edges(&p.outer.ring, x, y, margin_sq) {
            return true;
        }
    }
    false
}

pub fn box_near_local_river_polys(
    polys: &[LocalRiverWaterPoly],
    min_x: f64,
    min_y: f64,
    max_x: f64,
    max_y: f64,
    extra_margin_m: f64,
) -> bool {
    let margin = extra_margin_m.max(0.0);
    for p in polys {
        let [bx0, by0, bx1, by1] = p.outer.bbox;
        if max_x >= bx0 - margin && min_x <= bx1 + margin && max_y >= by0 - margin && min_y <= by1 + margin {
            return true;
        }
    }
    false
}
