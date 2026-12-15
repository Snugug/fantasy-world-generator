//! Local meter-space clipping and bank-margin queries for `River.channels` and `River.water_polygons`
//! inside `CitySiteContext`, preserving island kinds (excluding floodable gravel bars / estuary
//! shoals) and computing per-segment polygon coverage + per-vertex tapered half-widths.

use super::clip_world_ring_to_local_box::point_in_ring_with_bbox;
use super::get_world_water_index::{CachedWorldWaterIndex, LocalRiverRun, MeterRingWithBbox};
use super::river_line_clip::clip_river_line_with_attrs;
use crate::core::{compute_river_half_width_m, RiverIslandKind, Settlement, WorldState};
use crate::gen::city::geom_helpers::{clip_ring_to_square_box, dist_point_to_segment_sq, ring_bbox, Pt};

#[derive(Clone, Debug)]
pub struct LocalRiverWaterPoly {
    pub river_id: u32,
    pub outer: MeterRingWithBbox,
    pub islands: Vec<MeterRingWithBbox>,
    pub island_kinds: Vec<RiverIslandKind>,
    /// True only for permanent habitable islands (excludes `GravelBar` and small tidal estuary shoals).
    pub island_habitable: Vec<bool>,
    pub max_mouth_blend: f64,
}

fn poly_area_abs(ring: &[Pt]) -> f64 {
    let n = ring.len();
    if n < 3 {
        return 0.0;
    }
    let mut sum = 0.0;
    for i in 0..n {
        let a = ring[i];
        let b = ring[(i + 1) % n];
        sum += a[0] * b[1] - b[0] * a[1];
    }
    (sum * 0.5).abs()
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
    extract_local_rivers_and_polys_at(
        state,
        water_idx,
        settlement.lon,
        settlement.lat,
        m_per_deg_lon,
        m_per_deg_lat,
        river_limit,
        q_min_lon,
        q_max_lon,
        q_min_lat,
        q_max_lat,
    )
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn extract_local_rivers_and_polys_at(
    state: &WorldState,
    water_idx: &CachedWorldWaterIndex,
    origin_lon: f64,
    origin_lat: f64,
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
        let poly_start = local_river_polys.len();
        if let Some(ref polys) = river.water_polygons {
            for poly in polys {
                let Some(outer_m) = clip_flat_f32_ring_to_local(
                    &poly.outer_ring,
                    origin_lon,
                    origin_lat,
                    m_per_deg_lon,
                    m_per_deg_lat,
                    river_limit,
                ) else {
                    continue;
                };
                // Compute `max_mouth_blend` STRICTLY over vertices inside the local city box
                // (`[-river_limit, +river_limit]`) — NEVER folding over the full 300 km world river
                // polygon (whose ocean mouth 200 km downstream has mouth_blend = 1.0)!
                let mut max_mouth_blend = 0.0f64;
                let n_v = poly.outer_ring.len() >> 1;
                for vi in 0..n_v {
                    let vx = (poly.outer_ring[vi * 2] as f64 - origin_lon) * m_per_deg_lon;
                    let vy = (poly.outer_ring[vi * 2 + 1] as f64 - origin_lat) * m_per_deg_lat;
                    if vx.abs() <= river_limit && vy.abs() <= river_limit {
                        let mb = poly.outer_mouth_blend.get(vi).copied().unwrap_or(0.0) as f64;
                        if mb > max_mouth_blend {
                            max_mouth_blend = mb;
                        }
                    }
                }
                let outer = MeterRingWithBbox { bbox: ring_bbox(&outer_m), ring: outer_m };
                let mut islands = Vec::new();
                let mut island_kinds = Vec::new();
                let mut island_habitable = Vec::new();
                for (ii, isl) in poly.islands.iter().enumerate() {
                    if let Some(isl_m) = clip_flat_f32_ring_to_local(
                        isl,
                        origin_lon,
                        origin_lat,
                        m_per_deg_lon,
                        m_per_deg_lat,
                        river_limit,
                    ) {
                        let kind = poly.island_kinds.get(ii).copied().unwrap_or(RiverIslandKind::Alluvial);
                        let area = poly_area_abs(&isl_m);
                        // Exclude floodable gravel bars and small tidal estuary shoals from buildable dry land.
                        let habitable = kind != RiverIslandKind::GravelBar
                            && !(max_mouth_blend >= 0.35 && area < 25_000.0);
                        islands.push(MeterRingWithBbox { bbox: ring_bbox(&isl_m), ring: isl_m });
                        island_kinds.push(kind);
                        island_habitable.push(habitable);
                    }
                }
                local_river_polys.push(LocalRiverWaterPoly {
                    river_id: river.id,
                    outer,
                    islands,
                    island_kinds,
                    island_habitable,
                    max_mouth_blend,
                });
            }
        }
        let river_polys_slice = &local_river_polys[poly_start..];

        let mut push_line = |coords: &[f32], discharges: &[f32], widths: Option<&[f32]>, blends: Option<&[f32]>| {
            let runs = clip_river_line_with_attrs(
                coords,
                discharges,
                widths,
                blends,
                map_width_km,
                origin_lon,
                origin_lat,
                m_per_deg_lon,
                m_per_deg_lat,
                river_limit,
            );
            if runs.is_empty() {
                return;
            }
            let count = coords.len() >> 1;
            let mut best_d_sq = f64::INFINITY;
            let mut local_q = 0.6_f64;
            let mut local_w = 0.0_f64;
            for i in 0..count {
                let rx = (coords[i * 2] as f64 - origin_lon) * m_per_deg_lon;
                let ry = (coords[i * 2 + 1] as f64 - origin_lat) * m_per_deg_lat;
                let d_sq = rx * rx + ry * ry;
                if d_sq < best_d_sq {
                    best_d_sq = d_sq;
                    local_q = discharges.get(i).map(|&v| v as f64).unwrap_or(0.6);
                    local_w = widths.and_then(|w| w.get(i).copied()).map_or(0.0, |v| v as f64);
                }
            }
            let half_width_m = if local_w > 0.0 { local_w * 0.5 } else { compute_river_half_width_m(local_q, map_width_km) };
            for (pts, half_widths_m, mouth_blends) in runs {
                let bbox = ring_bbox(&pts);
                // Per-segment polygon coverage: ONLY skip centerline segments strictly covered by
                // a rendered `water_polygon` of the same river (fixes Pelusiun's 30 m gap!).
                let seg_covered_by_poly: Vec<bool> = pts
                    .windows(2)
                    .map(|w| {
                        if river_polys_slice.is_empty() {
                            return false;
                        }
                        let mid = [(w[0][0] + w[1][0]) * 0.5, (w[0][1] + w[1][1]) * 0.5];
                        river_polys_slice.iter().any(|p| {
                            point_in_ring_with_bbox(w[0][0], w[0][1], &p.outer)
                                && point_in_ring_with_bbox(mid[0], mid[1], &p.outer)
                                && point_in_ring_with_bbox(w[1][0], w[1][1], &p.outer)
                        })
                    })
                    .collect();
                local_river_runs.push(LocalRiverRun {
                    river_id: river.id,
                    name: river.name.clone(),
                    pts,
                    half_width_m,
                    half_widths_m,
                    mouth_blends,
                    seg_covered_by_poly,
                    discharge: local_q,
                    bbox,
                });
            }
        };

        push_line(
            &river.coordinates,
            &river.discharge_at_vertex,
            river.width_meters_at_vertex.as_deref().map(|v| &**v),
            river.mouth_blend_at_vertex.as_deref().map(|v| &**v),
        );
        if let Some(ref channels) = river.channels {
            for ch in channels {
                push_line(
                    &ch.coordinates,
                    &ch.discharge_at_vertex,
                    Some(&ch.width_meters_at_vertex),
                    ch.mouth_blend_at_vertex.as_deref().map(|v| &**v),
                );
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

/// True if `(x, y)` lies inside a clipped river water polygon (excluding habitable non-shoal
/// island holes) OR within `extra_margin_m` of any river bank / habitable island shore edge.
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
            let mut in_habitable_island = false;
            for (ii, isl) in p.islands.iter().enumerate() {
                if !p.island_habitable.get(ii).copied().unwrap_or(true) {
                    continue;
                }
                if point_in_ring_with_bbox(x, y, isl) {
                    in_habitable_island = true;
                    if margin > 0.0 && near_ring_edges(&isl.ring, x, y, margin_sq) {
                        return true;
                    }
                    break;
                }
            }
            if !in_habitable_island {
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
