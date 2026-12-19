//! The civic spring sanctuary: its stone terrace and curbed pool, and the subdivided,
//! stone-banked headwater canal that leaves it.

use super::is_near_road_or_rail_corridor::WallsAndWaterIsNearRoadOrRailCorridor;
use crate::core::{encode_meter_polyline, CityWaterKind, CityWaterLine, River};
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, regular_poly, Pt};
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::station_layout::on_station_footprint;

/// True if a spring basin at `(px, py)` with radius `clear_r` stays strictly clear of the
/// realized outer wall circuit, wall segments, deflected railway corridors, and station footprint.
fn spring_clear_of_wall_and_rail(
    part: &WallsAndWaterIsNearRoadOrRailCorridor<'_, '_>,
    ctx: &CitySiteContext,
    px: f64,
    py: f64,
    clear_r: f64,
) -> bool {
    let c2 = clear_r * clear_r;
    let ring = &part.outer_wall_ring;
    if ring.len() >= 3 {
        let n = ring.len();
        for i in 0..n {
            let a = ring[i];
            let b = ring[(i + 1) % n];
            if dist_point_to_segment_sq(px, py, a[0], a[1], b[0], b[1]) < c2 {
                return false;
            }
        }
    }
    for corr in &ctx.deflected_rail_corridors {
        for w in corr.windows(2) {
            if dist_point_to_segment_sq(px, py, w[0][0], w[0][1], w[1][0], w[1][1]) < c2 {
                return false;
            }
        }
    }
    if on_station_footprint(ctx.station.as_ref(), px, py, clear_r, false) {
        return false;
    }
    true
}

/// A small stone spring-head basin at the first non-lake river source inside the peri-urban
/// apron (`<= base_r * 2.5`) that is dry, on an allowed bank and clear of wall and rail.
fn emit_spring_head_basin(part: &mut WallsAndWaterIsNearRoadOrRailCorridor<'_, '_>, ctx: &CitySiteContext, m_per_deg_lon: f64, m_per_deg_lat: f64) {
    let max_peri_r = f64::min(3200.0, part.base_radius_m * 2.55);
    for rv in &ctx.state.rivers {
        if rv.coordinates.len() < 4 || rv.source_lake_waterbody_id.is_some() {
            continue;
        }
        let sx = (rv.coordinates[0] as f64 - part.settlement.lon) * m_per_deg_lon;
        let sy = (rv.coordinates[1] as f64 - part.settlement.lat) * m_per_deg_lat;
        let d = crate::math::len2(sx - part.cx, sy - part.cy);
        if d <= max_peri_r
            && !ctx.is_in_ocean_or_lake(sx, sy)
            && ctx.is_on_allowed_bank(sx, sy)
            && spring_clear_of_wall_and_rail(part, ctx, sx, sy, 32.0)
        {
            let apron = regular_poly(12.0, 22.0, part.primary_axis_rad, sx, sy);
            let pool = regular_poly(12.0, 14.0, part.primary_axis_rad, sx, sy);
            part.push_water_area(CityWaterKind::Quay, &apron, 10, Some(&pool));
            part.push_water_area(CityWaterKind::Pond, &pool, 9, None);
            break;
        }
    }
}

/// Realized jittered wall ring or rail sits too close: nudge cleanly outward or skip basin.
fn relocate_spring_clear(part: &WallsAndWaterIsNearRoadOrRailCorridor<'_, '_>, ctx: &CitySiteContext, [sx, sy]: Pt, clear_r: f64) -> Option<Pt> {
    let src_ang = f64::atan2(sy - part.cy, sx - part.cx);
    let mut relocated = None;
    for &dist in &[42.0_f64, 72.0, 108.0] {
        for &da in &[0.0_f64, 0.35, -0.35, 0.75, -0.75, std::f64::consts::PI] {
            let a = src_ang + da;
            let nx = sx + a.cos() * dist;
            let ny = sy + a.sin() * dist;
            if !ctx.is_in_ocean_or_lake(nx, ny)
                && ctx.is_on_allowed_bank(nx, ny)
                && spring_clear_of_wall_and_rail(part, ctx, nx, ny, clear_r)
            {
                relocated = Some([nx, ny]);
                break;
            }
        }
        if relocated.is_some() {
            break;
        }
    }
    relocated
}

/// The river's first vertices in local metres, out to just past the city's radius.
fn headwater_points(part: &WallsAndWaterIsNearRoadOrRailCorridor<'_, '_>, rv: &River, m_per_deg_lon: f64, m_per_deg_lat: f64) -> Vec<Pt> {
    let vc = rv.coordinates.len() >> 1;
    let mut raw: Vec<Pt> = Vec::new();
    for vi in 0..vc.min(18) {
        let px = (rv.coordinates[vi * 2] as f64 - part.settlement.lon) * m_per_deg_lon;
        let py = (rv.coordinates[vi * 2 + 1] as f64 - part.settlement.lat) * m_per_deg_lat;
        raw.push([px, py]);
        if vi >= 1 && crate::math::len2(px - part.cx, py - part.cy) > part.base_radius_m * 1.12 {
            break;
        }
    }
    raw
}

/// Subdivide long headwater chords every ~26 m with gentle natural curvature so urban spring
/// canals are never ruler-straight 2-vertex chords, and frame both banks with stone quays!
fn subdivide_with_meander(raw: &[Pt]) -> Vec<Pt> {
    let mut dense: Vec<Pt> = vec![raw[0]];
    for (seg_i, w) in raw.windows(2).enumerate() {
        let a = w[0];
        let b = w[1];
        let len = crate::math::len2(b[0] - a[0], b[1] - a[1]);
        let steps = ((len / 26.0).ceil() as usize).clamp(1, 24);
        let nx = if len > 1.0 { -(b[1] - a[1]) / len } else { 0.0 };
        let ny = if len > 1.0 { (b[0] - a[0]) / len } else { 0.0 };
        let sgn = if seg_i % 2 == 0 { 1.0 } else { -1.0 };
        for s in 1..=steps {
            let t = s as f64 / steps as f64;
            let wave = if s < steps {
                sgn * f64::sin(t * std::f64::consts::PI) * f64::min(11.0, len * 0.045)
            } else {
                0.0
            };
            dense.push([
                a[0] + (b[0] - a[0]) * t + nx * wave,
                a[1] + (b[1] - a[1]) * t + ny * wave,
            ]);
        }
    }
    dense
}

/// The spring canal along `dense`, with flanking stone canal embankments along both banks.
fn emit_spring_canal(part: &mut WallsAndWaterIsNearRoadOrRailCorridor<'_, '_>, dense: &[Pt]) {
    part.water_lines.push(CityWaterLine {
        id: part.water_line_id,
        kind: CityWaterKind::Canal,
        coords: encode_meter_polyline(dense),
        width_meters: 11.0,
        min_zoom: 9,
    });
    part.water_line_id += 1;

    // Flanking stone canal embankments along both banks of the urban spring canal.
    for sgn in [-1.0f64, 1.0] {
        let mut bank: Vec<Pt> = Vec::with_capacity(dense.len());
        for i in 0..dense.len() {
            let prev = dense[i.saturating_sub(1)];
            let next = dense[(i + 1).min(dense.len() - 1)];
            let l = crate::math::len2(next[0] - prev[0], next[1] - prev[1]).max(1.0);
            let nx = (-(next[1] - prev[1]) / l) * sgn;
            let ny = ((next[0] - prev[0]) / l) * sgn;
            bank.push([dense[i][0] + nx * 7.5, dense[i][1] + ny * 7.5]);
        }
        part.water_lines.push(CityWaterLine {
            id: part.water_line_id,
            kind: CityWaterKind::Quay,
            coords: encode_meter_polyline(&bank),
            width_meters: 3.5,
            min_zoom: 11,
        });
        part.water_line_id += 1;
    }
}

/// Emits the reserved Civic Spring Sanctuary (`ctx.spring_sanctuary`) with a stone terrace, curbed
/// spring pool, and subdivided stone-banked urban headwater canal — plus a small stone spring-head
/// basin whenever a non-lake river source sits inside the peri-urban apron (`<= base_r * 2.5`).
pub(crate) fn emit_reserved_spring_sanctuary(
    part: &mut WallsAndWaterIsNearRoadOrRailCorridor<'_, '_>,
    ctx: &CitySiteContext,
    m_per_deg_lon: f64,
    m_per_deg_lat: f64,
) {
    if ctx.spring_sanctuary.is_none() {
        emit_spring_head_basin(part, ctx, m_per_deg_lon, m_per_deg_lat);
        return;
    }
    let sp = ctx.spring_sanctuary.unwrap();
    let [mut sx, mut sy] = sp.center;
    let clear_r = sp.pool_radius_m + 14.0;
    if !spring_clear_of_wall_and_rail(part, ctx, sx, sy, clear_r) {
        let Some([rx, ry]) = relocate_spring_clear(part, ctx, [sx, sy], clear_r) else { return };
        sx = rx;
        sy = ry;
    }
    let apron = regular_poly(14.0, sp.apron_radius_m, part.primary_axis_rad, sx, sy);
    let pool = regular_poly(14.0, sp.pool_radius_m, part.primary_axis_rad, sx, sy);
    part.push_water_area(CityWaterKind::Quay, &apron, 9, Some(&pool));
    part.push_water_area(CityWaterKind::Pond, &pool, 8, None);

    let Some(rv) = ctx.state.rivers.iter().find(|r| r.id == sp.river_id) else { return };
    let raw = headwater_points(part, rv, m_per_deg_lon, m_per_deg_lat);
    if raw.len() < 2 {
        return;
    }

    let dense = subdivide_with_meander(&raw);
    emit_spring_canal(part, &dense);
}
