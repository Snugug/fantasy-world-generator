//! Hydrologically clipped, river- and coast-integrated city moat builder derived directly from the
//! exact realized `outer_wall_ring` (zero double-jittered rings, zero `ctx.all_dry` contradiction).

use super::is_near_road_or_rail_corridor::WallsAndWaterIsNearRoadOrRailCorridor;
use crate::core::{
    encode_meter_polyline, ArchitecturalStyle, Biome, CityWaterKind, CityWaterLine, ManmadeWaterFeature,
};
use crate::gen::city::geom_helpers::{ensure_closed_unique_ring, ensure_winding, Pt};
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::style_profiles::WallShape;

/// Sweeps a dry centerline arc `[p0..pk]` into a smooth miter-clamped closed polygon of width
/// `moat_w` offset outward from `(cx, cy)`.
fn sweep_moat_arc_polygon(arc: &[Pt], moat_w: f64, cx: f64, cy: f64) -> Option<Vec<Pt>> {
    let n = arc.len();
    if n < 2 {
        return None;
    }
    let half_w = moat_w * 0.5;
    let mut inner: Vec<Pt> = Vec::with_capacity(n);
    let mut outer: Vec<Pt> = Vec::with_capacity(n);

    for i in 0..n {
        let p_prev = arc[i.saturating_sub(1)];
        let p_cur = arc[i];
        let p_next = arc[(i + 1).min(n - 1)];
        let mut nx = 0.0;
        let mut ny = 0.0;
        if i > 0 {
            let dx = p_cur[0] - p_prev[0];
            let dy = p_cur[1] - p_prev[1];
            let l = crate::math::len2(dx, dy).max(1e-4);
            nx += -dy / l;
            ny += dx / l;
        }
        if i + 1 < n {
            let dx = p_next[0] - p_cur[0];
            let dy = p_next[1] - p_cur[1];
            let l = crate::math::len2(dx, dy).max(1e-4);
            nx += -dy / l;
            ny += dx / l;
        }
        let nl = crate::math::len2(nx, ny);
        if nl < 1e-4 {
            let rx = p_cur[0] - cx;
            let ry = p_cur[1] - cy;
            let rl = crate::math::len2(rx, ry).max(1.0);
            nx = rx / rl;
            ny = ry / rl;
        } else {
            nx /= nl;
            ny /= nl;
            if nx * (p_cur[0] - cx) + ny * (p_cur[1] - cy) < 0.0 {
                nx = -nx;
                ny = -ny;
            }
        }
        inner.push([p_cur[0] - nx * half_w, p_cur[1] - ny * half_w]);
        outer.push([p_cur[0] + nx * half_w, p_cur[1] + ny * half_w]);
    }
    let mut ring = outer;
    inner.reverse();
    ring.extend(inner);
    ensure_closed_unique_ring(&ensure_winding(&ring, true), 12.0)
}

/// Offsets `outer_wall_ring` smoothly outward by `offset_m` with clamped outward normals.
fn offset_wall_centerline(ring: &[Pt], offset_m: f64, closed: bool, cx: f64, cy: f64) -> Vec<Pt> {
    let n = ring.len();
    if n < 3 {
        return Vec::new();
    }
    let mut out = Vec::with_capacity(n + usize::from(closed));
    for i in 0..n {
        let p_prev = if i == 0 { if closed { ring[n - 1] } else { ring[0] } } else { ring[i - 1] };
        let p_cur = ring[i];
        let p_next = if i + 1 == n { if closed { ring[0] } else { ring[n - 1] } } else { ring[i + 1] };
        let e1x = p_cur[0] - p_prev[0];
        let e1y = p_cur[1] - p_prev[1];
        let l1 = crate::math::len2(e1x, e1y);
        let e2x = p_next[0] - p_cur[0];
        let e2y = p_next[1] - p_cur[1];
        let l2 = crate::math::len2(e2x, e2y);
        let mut nx = 0.0;
        let mut ny = 0.0;
        if l1 > 1e-4 {
            nx += -e1y / l1;
            ny += e1x / l1;
        }
        if l2 > 1e-4 {
            nx += -e2y / l2;
            ny += e2x / l2;
        }
        let nl = crate::math::len2(nx, ny);
        if nl < 1e-4 {
            let rx = p_cur[0] - cx;
            let ry = p_cur[1] - cy;
            let rl = crate::math::len2(rx, ry).max(1.0);
            nx = rx / rl;
            ny = ry / rl;
        } else {
            nx /= nl;
            ny /= nl;
            if nx * (p_cur[0] - cx) + ny * (p_cur[1] - cy) < 0.0 {
                nx = -nx;
                ny = -ny;
            }
        }
        // Miter clamp prevents sharp corner spikes while maintaining constant parallel offset.
        let miter = if l1 > 1e-4 && l2 > 1e-4 {
            let n1x = -e1y / l1;
            let n1y = e1x / l1;
            let dot = (nx * n1x + ny * n1y).abs().max(0.65);
            (1.0 / dot).min(1.45)
        } else {
            1.0
        };
        out.push([p_cur[0] + nx * offset_m * miter, p_cur[1] + ny * offset_m * miter]);
    }
    if closed && !out.is_empty() {
        out.push(out[0]);
    }
    out
}

/// Emits hydrologically supplied, river/coast-integrated city moats directly parallel to
/// `part.outer_wall_ring`, terminating flush into rivers/coasts and leaving clean gate causeways.
pub(crate) fn emit_river_integrated_moat(
    part: &mut WallsAndWaterIsNearRoadOrRailCorridor<'_, '_>,
    ctx: &CitySiteContext,
    wall_shape: WallShape,
    m_per_deg_lon: f64,
    m_per_deg_lat: f64,
) {
    if !part.allow_walls || part.outer_wall_ring.len() < 4 {
        return;
    }
    let wants_moat = part.water_features.contains(&ManmadeWaterFeature::Moat)
        || part.style == ArchitecturalStyle::SoutheastAsian;
    if !wants_moat {
        return;
    }

    let cell = part.settlement.cell_id as usize;
    let precip = ctx.state.cells.precip_mm.get(cell).copied().unwrap_or(0.0) as f64;
    let elev = ctx.state.cells.elevation_meters.get(cell).copied().unwrap_or(500.0) as f64;
    let is_wet_table = part.biome == Biome::Wetland
        || part.biome == Biome::TropicalRainforest
        || (precip > 850.0 && elev < 160.0);

    // Locate nearest external river vertex within 450 m of outer wall if no river runs inside city.
    let mut nearby_river_pt: Option<(f64, Pt)> = None;
    if !ctx.has_rivers() && !ctx.has_ocean_or_lake_water {
        let max_d = part.base_radius_m + 450.0;
        for rv in &ctx.state.rivers {
            let vc = rv.coordinates.len() >> 1;
            for vi in 0..vc {
                let rx = (rv.coordinates[vi * 2] as f64 - part.settlement.lon) * m_per_deg_lon;
                let ry = (rv.coordinates[vi * 2 + 1] as f64 - part.settlement.lat) * m_per_deg_lat;
                let d = crate::math::len2(rx - part.cx, ry - part.cy);
                if d <= max_d && nearby_river_pt.is_none_or(|(bd, _)| d < bd) {
                    nearby_river_pt = Some((d, [rx, ry]));
                }
            }
        }
    }

    let has_water_supply = ctx.has_rivers() || ctx.has_ocean_or_lake_water || nearby_river_pt.is_some() || is_wet_table;
    if !has_water_supply {
        return;
    }

    let closed = wall_shape != WallShape::Semicircle;
    let moat_w = 16.0;
    let wall_offset = part.outer_wall_thickness * 0.5 + 8.0 + moat_w * 0.5;
    let centerline = offset_wall_centerline(&part.outer_wall_ring, wall_offset, closed, part.cx, part.cy);
    if centerline.len() < 3 {
        return;
    }

    // Walk the moat centerline, terminating FLUSH into river/creek water (`is_in_river(..., 0.0)`)
    // rather than stopping early at dry bank margins or embankment stubs, while leaving clean gate
    // and rail causeways on dry land.
    let mut arcs: Vec<Vec<Pt>> = Vec::new();
    let mut cur: Vec<Pt> = Vec::new();
    let mut arc_len = 0.0;
    let mut prev_in_river = false;
    let mut prev_pt: Option<Pt> = None;
    for w in centerline.windows(2) {
        let a = w[0];
        let b = w[1];
        let seg_len = crate::math::len2(b[0] - a[0], b[1] - a[1]);
        let steps = ((seg_len / 14.0).ceil() as usize).clamp(1, 32);
        for s in 0..=steps {
            let t = s as f64 / steps as f64;
            let px = a[0] + (b[0] - a[0]) * t;
            let py = a[1] + (b[1] - a[1]) * t;
            let in_river = ctx.is_in_river(px, py, 0.0);
            let in_ocean_lake = ctx.is_in_ocean_or_lake(px, py);
            let allowed = ctx.is_on_allowed_bank(px, py);
            let near_corridor = part.is_near_road_or_rail_corridor(px, py, 14.0);
            let ok = !in_ocean_lake && !in_river && allowed && !near_corridor;
            if ok {
                // Emerging from river water: anchor arc start flush inside river bank!
                if cur.is_empty() && prev_in_river {
                    if let Some(rp) = prev_pt {
                        cur.push(rp);
                    }
                }
                if let Some(&prev) = cur.last() {
                    let step_d = crate::math::len2(px - prev[0], py - prev[1]);
                    if step_d >= 2.0 {
                        arc_len += step_d;
                        cur.push([px, py]);
                    }
                } else {
                    cur.push([px, py]);
                }
            } else {
                // Entering river water: extend arc endpoint flush into river water before flushing!
                if in_river && !cur.is_empty() {
                    if let Some(&prev) = cur.last() {
                        let step_d = crate::math::len2(px - prev[0], py - prev[1]);
                        arc_len += step_d;
                        cur.push([px, py]);
                    }
                }
                if cur.len() >= 2 && arc_len >= 24.0 {
                    arcs.push(std::mem::take(&mut cur));
                } else {
                    cur.clear();
                }
                arc_len = 0.0;
            }
            prev_in_river = in_river;
            prev_pt = Some([px, py]);
        }
    }
    if cur.len() >= 2 && arc_len >= 24.0 {
        arcs.push(cur);
    }

    let mut emitted_any = false;
    let mut closest_moat_pt: Option<(f64, Pt)> = None;
    for arc in &arcs {
        if let Some(poly) = sweep_moat_arc_polygon(arc, moat_w, part.cx, part.cy) {
            if let Some((_, r_pt)) = nearby_river_pt {
                for &pt in &poly {
                    let d = crate::math::len2(pt[0] - r_pt[0], pt[1] - r_pt[1]);
                    if closest_moat_pt.is_none_or(|(bd, _)| d < bd) {
                        closest_moat_pt = Some((d, pt));
                    }
                }
            }
            part.push_water_area(CityWaterKind::Moat, &poly, 10, None);
            emitted_any = true;
        }
    }

    // If fed by a nearby off-city river (<= 450 m), add a genuine dry bank-to-moat feeder leat.
    if emitted_any {
        if let (Some((_, r_pt)), Some((d_feed, m_pt))) = (nearby_river_pt, closest_moat_pt) {
            if (10.0..=450.0).contains(&d_feed) {
                part.water_lines.push(CityWaterLine {
                    id: part.water_line_id,
                    kind: CityWaterKind::Canal,
                    coords: encode_meter_polyline(&[m_pt, r_pt]),
                    width_meters: 9.0,
                    min_zoom: 10,
                });
                part.water_line_id += 1;
            }
        }
    }
}
