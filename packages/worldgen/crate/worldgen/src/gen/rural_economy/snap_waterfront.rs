//! Canonical waterfront snapping for rural `Watermill`, `TanneryDyeworks`, and `Saltworks`
//! complexes, plus truthful river proximity (`on_river`) and post-snap cell re-binding.
//!
//! Canonical orientation contract for ALL waterfront rural sites:
//!   `to_world(0, +1)` = `(-sin(orientation_rad), cos(orientation_rad))` ALWAYS points WATERWARD;
//!   `to_world(0, -1)` ALWAYS points LANDWARD (`orientation_rad = atan2(-water_nx, water_ny)`).

use super::route_clearance::{compound_clear_m, RouteClearanceIndex};
use crate::core::{compute_river_width_meters, RuralSiteKind, WorldState};
use crate::gen::polities::rendered_dry_land::near_any_waterfall;
use crate::gen::polities::rendered_dry_land_index::{get_rendered_dry_land_index, RenderedDryLandIndex};
use crate::gen::road_graph::river_crossing_index::{get_river_crossing_index, RiverCrossingIndex};
use std::f64::consts::PI;

const DEG_TO_RAD: f64 = PI / 180.0;

#[derive(Clone, Copy, Debug)]
pub struct WaterfrontSnap {
    pub lon: f64,
    pub lat: f64,
    pub orientation_rad: f64,
    pub on_coast: bool,
    pub on_river: bool,
}

/// Converts a unit waterward vector `(wx, wy)` in meter space into canonical `orientation_rad`
/// so that local `+y` (`(-sin a, cos a)`) aligns identically with `(wx, wy)`.
#[inline]
pub fn waterward_orientation(wx: f64, wy: f64) -> f64 {
    (-wx).atan2(wy)
}

/// True when the site center AND its dry landward compound core sit on rendered dry land
/// (not inside ocean, lakes, gravel bars, or any river polygon / channel).
pub(crate) fn waterfront_footprint_is_dry(
    state: &WorldState,
    river_idx: &RiverCrossingIndex,
    lon: f64,
    lat: f64,
    orientation_rad: f64,
    probes_local: &[[f64; 2]],
    m_lon: f64,
    m_lat: f64,
) -> bool {
    let dry_idx = get_rendered_dry_land_index(state);
    waterfront_footprint_is_dry_with(&dry_idx, river_idx, lon, lat, orientation_rad, probes_local, m_lon, m_lat)
}

fn waterfront_footprint_is_dry_with(
    dry_idx: &RenderedDryLandIndex,
    river_idx: &RiverCrossingIndex,
    lon: f64,
    lat: f64,
    orientation_rad: f64,
    probes_local: &[[f64; 2]],
    m_lon: f64,
    m_lat: f64,
) -> bool {
    let cos_a = orientation_rad.cos();
    let sin_a = orientation_rad.sin();
    for &[lx, ly] in probes_local {
        let dx = lx * cos_a - ly * sin_a;
        let dy = lx * sin_a + ly * cos_a;
        let px = lon + dx / m_lon;
        let py = lat + dy / m_lat;
        if !dry_idx.is_dry_land(px, py) {
            return false;
        }
        if river_idx.query_river_water(px, py, 3.0, 8.0).is_some() {
            return false;
        }
    }
    true
}

/// Probes outward along unit normal `(nx, ny)` from a river centerline point `(rx, ry)` to find
/// the exact rendered dry bank edge (no arbitrary 260 m cap!), then steps `setback_m` inland.
#[allow(clippy::too_many_arguments)]
fn probe_exact_river_bank(
    dry_idx: &RenderedDryLandIndex,
    river_idx: &RiverCrossingIndex,
    rx: f64,
    ry: f64,
    nx: f64,
    ny: f64,
    initial_half_w: f64,
    setback_m: f64,
    m_lon: f64,
    m_lat: f64,
) -> Option<(f64, f64)> {
    let is_wet = |d: f64| -> bool {
        let px = rx + (nx * d) / m_lon;
        let py = ry + (ny * d) / m_lat;
        !dry_idx.is_dry_land(px, py) || river_idx.query_river_water(px, py, 1.0, 8.0).is_some()
    };

    let mut d = (initial_half_w * 0.65).max(4.0);
    let max_probe = (initial_half_w * 2.5 + 360.0).min(1200.0);
    // Find first dry point outside the exact rendered bank polygon/channel.
    let mut lo_wet = 0.0;
    let mut hi_dry: Option<f64> = None;
    while d <= max_probe {
        if !is_wet(d) {
            hi_dry = Some(d);
            break;
        }
        lo_wet = d;
        d += 14.0;
    }
    let mut hi = hi_dry?;
    let mut lo = lo_wet;
    for _ in 0..5 {
        let mid = (lo + hi) * 0.5;
        if is_wet(mid) {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    let bank_edge_d = hi;
    let center_d = bank_edge_d + setback_m;
    Some((rx + (nx * center_d) / m_lon, ry + (ny * center_d) / m_lat))
}

/// Snaps a `Watermill` (strict flowing reach `8..=95 m`, non-estuary, non-waterfall) or
/// `TanneryDyeworks` (`<= 220 m` flowing reach) onto an exact rendered dry riverbank, oriented
/// with `+y` pointing directly riverward and clear of passing highways & junctions.
pub fn snap_to_flowing_river_bank(
    state: &WorldState,
    routes: &RouteClearanceIndex,
    lon: f64,
    lat: f64,
    max_dist_m: f64,
    is_watermill: bool,
) -> Option<WaterfrontSnap> {
    let river_idx = get_river_crossing_index(state);
    if !river_idx.bbox_has_hydro([lon, lat], [lon, lat], max_dist_m) {
        return None;
    }
    let dry_idx = get_rendered_dry_land_index(state);
    let map_width_km = state.meta.params.map_width_km.unwrap_or(3200.0);
    let m_lat = state.meta.planet_radius_meters * DEG_TO_RAD;
    let m_lon = m_lat * f64::cos(lat * DEG_TO_RAD).max(0.15);
    let clear_m = compound_clear_m(if is_watermill { RuralSiteKind::Watermill } else { RuralSiteKind::TanneryDyeworks });
    let setback_m = if is_watermill { 44.0 } else { 48.0 };
    let max_w_m = if is_watermill { 95.0 } else { 220.0 };
    let min_q = if is_watermill { 10.0 } else { 4.0 };
    let footprint_probes: &[[f64; 2]] = if is_watermill {
        &[[0.0, 0.0], [0.0, 14.0], [-28.0, -28.0], [32.0, -28.0], [-48.0, -86.0], [48.0, -86.0]]
    } else {
        &[[0.0, 0.0], [-45.0, -10.0], [45.0, -10.0], [-52.0, -45.0], [52.0, -45.0], [0.0, -68.0]]
    };

    let mut best: Option<(f64, WaterfrontSnap)> = None;

    let mut scan_polyline = |coords: &[f32],
                             discharges: &[f32],
                             widths: Option<&[f32]>,
                             mouth_blends: Option<&[f32]>,
                             is_main: bool| {
        let vc = coords.len() >> 1;
        if vc < 6 {
            return;
        }
        let start_vi = if is_main { (vc / 14).clamp(4, 14).min(vc.saturating_sub(2)) } else { 1 };
        let end_vi = vc.saturating_sub(1);
        for vi in start_vi..end_vi {
            let rx = coords[vi * 2] as f64;
            let ry = coords[vi * 2 + 1] as f64;
            let dy = (ry - lat) * m_lat;
            let lim = best.map_or(max_dist_m, |(bd, _)| bd.min(max_dist_m));
            if dy.abs() >= lim {
                continue;
            }
            let dx = (rx - lon) * m_lon;
            if dx.abs() >= lim {
                continue;
            }
            let d = crate::math::len2(dx, dy);
            if d > max_dist_m || best.is_some_and(|(bd, _)| d >= bd) {
                continue;
            }
            let q = discharges.get(vi).copied().unwrap_or(0.0) as f64;
            if q < min_q {
                continue;
            }
            let w_m = widths
                .and_then(|w| w.get(vi).copied())
                .map_or_else(|| compute_river_width_meters(q, map_width_km), |v| v as f64);
            if w_m < 8.0 || w_m > max_w_m {
                continue;
            }
            let mb = mouth_blends.and_then(|m| m.get(vi).copied()).map_or(0.0, |v| v as f64);
            if is_watermill && mb >= 0.25 {
                continue;
            }
            if near_any_waterfall(state, rx, ry, 260.0, m_lat) {
                continue;
            }
            let px_p = coords[(vi - 1) * 2] as f64;
            let py_p = coords[(vi - 1) * 2 + 1] as f64;
            let nx_p = coords[(vi + 1) * 2] as f64;
            let ny_p = coords[(vi + 1) * 2 + 1] as f64;
            let tx = (nx_p - px_p) * m_lon;
            let ty = (ny_p - py_p) * m_lat;
            let tl = crate::math::len2(tx, ty).max(1e-6);
            let ux = tx / tl;
            let uy = ty / tl;
            let pref_side = if -uy * (-dx) + ux * (-dy) >= 0.0 { 1.0 } else { -1.0 };

            for side in [pref_side, -pref_side] {
                // Outward normal from river toward chosen bank = (-uy * side, ux * side).
                let bank_nx = -uy * side;
                let bank_ny = ux * side;
                let Some((bx, by)) = probe_exact_river_bank(
                    &dry_idx,
                    &river_idx,
                    rx,
                    ry,
                    bank_nx,
                    bank_ny,
                    w_m * 0.5,
                    setback_m,
                    m_lon,
                    m_lat,
                ) else {
                    continue;
                };
                // Waterward vector points FROM bank BACK toward the river: (-bank_nx, -bank_ny).
                let orient = waterward_orientation(-bank_nx, -bank_ny);
                if !routes.is_clear_of_routes(bx, by, clear_m) {
                    continue;
                }
                // Guarantee the snapped site unambiguously faces its nearest flowing river (no
                // squeezed two-channel ambiguity) and keep watermills out of wide-trunk aprons.
                let nearest_hit = river_idx.query_river_water(bx, by, 240.0, if is_watermill { 6.0 } else { 4.0 });
                let Some(nh) = nearest_hit else {
                    continue;
                };
                if is_watermill && nh.width_m > 105.0 {
                    continue;
                }
                let to_x = (nh.axis_pt[0] - bx) * m_lon;
                let to_y = (nh.axis_pt[1] - by) * m_lat;
                let to_l = crate::math::len2(to_x, to_y).max(1e-6);
                let align_dot = (to_x / to_l) * (-bank_nx) + (to_y / to_l) * (-bank_ny);
                if align_dot < 0.72 {
                    continue;
                }
                if !waterfront_footprint_is_dry_with(&dry_idx, &river_idx, bx, by, orient, footprint_probes, m_lon, m_lat) {
                    continue;
                }
                // Slight tie-break penalty when choosing opposite bank.
                let score_d = d + if side == pref_side { 0.0 } else { 90.0 };
                if best.is_none_or(|(bd, _)| score_d < bd) {
                    best = Some((
                        score_d,
                        WaterfrontSnap { lon: bx, lat: by, orientation_rad: orient, on_coast: false, on_river: true },
                    ));
                }
                break;
            }
        }
    };

    for rv in &state.rivers {
        scan_polyline(
            &rv.coordinates,
            &rv.discharge_at_vertex,
            rv.width_meters_at_vertex.as_deref().map(|v| &**v),
            rv.mouth_blend_at_vertex.as_deref().map(|v| &**v),
            true,
        );
        if let Some(ref channels) = rv.channels {
            for ch in channels {
                scan_polyline(
                    &ch.coordinates,
                    &ch.discharge_at_vertex,
                    Some(&ch.width_meters_at_vertex),
                    ch.mouth_blend_at_vertex.as_deref().map(|v| &**v),
                    false,
                );
            }
        }
    }

    best.map(|(_, s)| s)
}
