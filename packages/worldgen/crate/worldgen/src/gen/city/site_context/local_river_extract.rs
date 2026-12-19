//! Clips the world's rivers into local city metres: their water polygons with islands, and
//! their main stems and secondary channels as centreline runs with widths and coverage.

use super::clip_world_ring_to_local_box::point_in_ring_with_bbox;
use super::get_world_water_index::{CachedWorldWaterIndex, LocalRiverRun, MeterRingWithBbox};
use super::river_line_clip::clip_river_line_with_attrs;
use super::river_polygons::{poly_area_abs, LocalRiverWaterPoly};
use crate::core::{compute_river_half_width_m, River, RiverIslandKind, RiverWaterPolygon, Settlement, WorldState};
use crate::gen::city::geom_helpers::{clip_ring_to_square_box, ring_bbox, Pt};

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

/// The local frame rivers are clipped into: the origin, metres per degree and the box half-size.
struct RiverClipFrame {
    map_width_km: f64,
    origin_lon: f64,
    origin_lat: f64,
    m_per_deg_lon: f64,
    m_per_deg_lat: f64,
    river_limit: f64,
}

/// One centreline of a river (its main stem or a secondary channel) with per-vertex attributes.
struct RiverLine<'a> {
    coords: &'a [f32],
    discharges: &'a [f32],
    widths: Option<&'a [f32]>,
    blends: Option<&'a [f32]>,
}

/// A water polygon's islands that reach into the local box, with their kinds and habitability.
struct ClippedIslands {
    islands: Vec<MeterRingWithBbox>,
    island_kinds: Vec<RiverIslandKind>,
    island_habitable: Vec<bool>,
}

/// Per-segment polygon coverage: ONLY skip centerline segments strictly covered by
/// a rendered `water_polygon` of the same river (fixes Pelusiun's 30 m gap!).
fn segments_covered_by_polys(pts: &[Pt], river_polys_slice: &[LocalRiverWaterPoly]) -> Vec<bool> {
    pts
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
        .collect()
}

impl RiverClipFrame {
    /// Clips a flat lon/lat ring into the local box.
    fn clip_ring(&self, flat: &[f32]) -> Option<Vec<Pt>> {
        clip_flat_f32_ring_to_local(
            flat,
            self.origin_lon,
            self.origin_lat,
            self.m_per_deg_lon,
            self.m_per_deg_lat,
            self.river_limit,
        )
    }

    /// Compute `max_mouth_blend` STRICTLY over vertices inside the local city box
    /// (`[-river_limit, +river_limit]`) — NEVER folding over the full 300 km world river
    /// polygon (whose ocean mouth 200 km downstream has mouth_blend = 1.0)!
    fn local_max_mouth_blend(&self, poly: &RiverWaterPolygon) -> f64 {
        let (origin_lon, origin_lat, m_per_deg_lon, m_per_deg_lat, river_limit) =
            (self.origin_lon, self.origin_lat, self.m_per_deg_lon, self.m_per_deg_lat, self.river_limit);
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
        max_mouth_blend
    }

    /// The polygon's islands clipped into the local box.
    fn clip_islands(&self, poly: &RiverWaterPolygon, max_mouth_blend: f64) -> ClippedIslands {
        let mut islands = Vec::new();
        let mut island_kinds = Vec::new();
        let mut island_habitable = Vec::new();
        for (ii, isl) in poly.islands.iter().enumerate() {
            if let Some(isl_m) = self.clip_ring(isl) {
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
        ClippedIslands { islands, island_kinds, island_habitable }
    }

    /// One water polygon in local metres, if its outer ring reaches into the box.
    fn clip_water_poly(&self, river_id: u32, poly: &RiverWaterPolygon) -> Option<LocalRiverWaterPoly> {
        let outer_m = self.clip_ring(&poly.outer_ring)?;
        let max_mouth_blend = self.local_max_mouth_blend(poly);
        let outer = MeterRingWithBbox { bbox: ring_bbox(&outer_m), ring: outer_m };
        let ClippedIslands { islands, island_kinds, island_habitable } = self.clip_islands(poly, max_mouth_blend);
        Some(LocalRiverWaterPoly {
            river_id,
            outer,
            islands,
            island_kinds,
            island_habitable,
            max_mouth_blend,
        })
    }

    /// The discharge and width at the line vertex nearest the origin.
    fn flow_nearest_origin(&self, line: &RiverLine<'_>) -> (f64, f64) {
        let (origin_lon, origin_lat, m_per_deg_lon, m_per_deg_lat) =
            (self.origin_lon, self.origin_lat, self.m_per_deg_lon, self.m_per_deg_lat);
        let RiverLine { coords, discharges, widths, .. } = *line;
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
        (local_q, local_w)
    }

    /// Clips one centreline into runs and pushes them with their widths and polygon coverage.
    fn push_line(&self, river: &River, line: &RiverLine<'_>, river_polys_slice: &[LocalRiverWaterPoly], local_river_runs: &mut Vec<LocalRiverRun>) {
        let map_width_km = self.map_width_km;
        let runs = clip_river_line_with_attrs(
            line.coords,
            line.discharges,
            line.widths,
            line.blends,
            map_width_km,
            self.origin_lon,
            self.origin_lat,
            self.m_per_deg_lon,
            self.m_per_deg_lat,
            self.river_limit,
        );
        if runs.is_empty() {
            return;
        }
        let (local_q, local_w) = self.flow_nearest_origin(line);
        let half_width_m = if local_w > 0.0 { local_w * 0.5 } else { compute_river_half_width_m(local_q, map_width_km) };
        for (pts, half_widths_m, mouth_blends) in runs {
            let bbox = ring_bbox(&pts);
            let seg_covered_by_poly: Vec<bool> = segments_covered_by_polys(&pts, river_polys_slice);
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
    }

    /// Everything one river contributes: its polygons first, then its stem and channels.
    fn push_river(&self, river: &River, local_river_runs: &mut Vec<LocalRiverRun>, local_river_polys: &mut Vec<LocalRiverWaterPoly>) {
        let poly_start = local_river_polys.len();
        if let Some(ref polys) = river.water_polygons {
            for poly in polys {
                if let Some(local_poly) = self.clip_water_poly(river.id, poly) {
                    local_river_polys.push(local_poly);
                }
            }
        }
        let river_polys_slice = &local_river_polys[poly_start..];

        let stem = RiverLine {
            coords: &river.coordinates,
            discharges: &river.discharge_at_vertex,
            widths: river.width_meters_at_vertex.as_deref().map(|v| &**v),
            blends: river.mouth_blend_at_vertex.as_deref().map(|v| &**v),
        };
        self.push_line(river, &stem, river_polys_slice, local_river_runs);
        if let Some(ref channels) = river.channels {
            for ch in channels {
                let channel = RiverLine {
                    coords: &ch.coordinates,
                    discharges: &ch.discharge_at_vertex,
                    widths: Some(&ch.width_meters_at_vertex),
                    blends: ch.mouth_blend_at_vertex.as_deref().map(|v| &**v),
                };
                self.push_line(river, &channel, river_polys_slice, local_river_runs);
            }
        }
    }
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
    let frame = RiverClipFrame {
        map_width_km: state.meta.params.map_width_km.unwrap_or(3200.0),
        origin_lon,
        origin_lat,
        m_per_deg_lon,
        m_per_deg_lat,
        river_limit,
    };
    let mut local_river_runs: Vec<LocalRiverRun> = Vec::new();
    let mut local_river_polys: Vec<LocalRiverWaterPoly> = Vec::new();

    for r in &water_idx.rivers {
        if r.max_lon < q_min_lon || r.min_lon > q_max_lon || r.max_lat < q_min_lat || r.min_lat > q_max_lat {
            continue;
        }
        frame.push_river(&state.rivers[r.river], &mut local_river_runs, &mut local_river_polys);
    }

    (local_river_runs, local_river_polys)
}
