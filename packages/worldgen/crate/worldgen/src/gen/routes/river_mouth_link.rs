//! Continuous mouth-to-harbor estuary connectors with smooth offshore mouth seams.

use super::build_safe_sea_coordinates::build_safe_sea_coordinates_with_tangent;
use super::emit_sea_route::RoutesEmitSeaRoute;
use super::find_sea_path::find_sea_path;
use super::land_clearance_at::DEG_TO_RAD;
use super::resolve_river_mouth_exit_2::RiverMouthExit;
pub use super::river_thalweg::{append_river_span_thalweg, push_dedup_f32};
use super::sea_loop_prune::{eliminate_offshore_hairpins, prune_sea_self_crossings};
use super::sea_smooth::{pick_tangent_lead_to_target, turn_angle_deg};
use super::segment_stays_ocean::{segment_stays_ocean, ResolvedHarbor};
use crate::core::{River, Settlement, WorldState};
use crate::core::geo::haversine_meters;
use crate::gen::spline::Point2D;

/// Smooths the river-to-ocean junction around `seam_idx` (vertex index in `coords`), verifying
/// offshore segments remain in drawn ocean, pruning any self-crossings, and eliminating `> 88°` hairpins.
pub fn smooth_mouth_seam(state: &WorldState, coords: &mut Vec<f32>, seam_idx: usize, ocean_hint: usize) {
    let n = coords.len() / 2;
    if n < 4 || seam_idx == 0 || seam_idx + 1 >= n {
        return;
    }
    let lo = seam_idx.saturating_sub(1).max(1);
    let hi = (seam_idx + 2).min(n - 2);
    for _pass in 0..2 {
        for idx in lo..=hi {
            let a: Point2D = [coords[(idx - 1) * 2] as f64, coords[(idx - 1) * 2 + 1] as f64];
            let b: Point2D = [coords[idx * 2] as f64, coords[idx * 2 + 1] as f64];
            let c: Point2D = [coords[(idx + 1) * 2] as f64, coords[(idx + 1) * 2 + 1] as f64];
            let cand: Point2D = [
                ((a[0] * 0.25 + b[0] * 0.5 + c[0] * 0.25) as f32 as f64),
                ((a[1] * 0.25 + b[1] * 0.5 + c[1] * 0.25) as f32 as f64),
            ];
            let ok = if idx >= seam_idx {
                segment_stays_ocean(state, a, cand, ocean_hint)
                    && segment_stays_ocean(state, cand, c, ocean_hint)
            } else {
                true
            };
            if ok {
                coords[idx * 2] = cand[0] as f32;
                coords[idx * 2 + 1] = cand[1] as f32;
            }
        }
    }
    sanitize_offshore_tail_f32(state, coords, seam_idx, ocean_hint);
}

/// Appends a continuous, gap-free estuary-to-sea connector from a river route ending at `dock_vi`
/// (on `mouth_rv`) through `mouth_exit.river_end_idx -> mouth_exit.mouth_sea_pt -> harbor.sea_pt`.
pub fn append_mouth_to_harbor_connector<'s>(
    state: &'s WorldState,
    part: &mut RoutesEmitSeaRoute<'s>,
    mouth_rv: &River,
    dock_vi: usize,
    mouth_exit: &RiverMouthExit,
    mouth_port: &'s Settlement,
    port_harbor: &ResolvedHarbor,
    coords: &mut Vec<f32>,
) {
    let r = state.meta.planet_radius_meters;
    let end_vi = mouth_exit.river_end_idx.min((mouth_rv.coordinates.len() / 2).saturating_sub(1));
    if dock_vi < end_vi {
        append_river_span_thalweg(mouth_rv, dock_vi, end_vi, r, coords);
    }
    let seam_idx = (coords.len() / 2).saturating_sub(1);
    let river_end: Point2D = [coords[seam_idx * 2] as f64, coords[seam_idx * 2 + 1] as f64];
    let d_sea = haversine_meters(
        mouth_exit.mouth_sea_pt[0],
        mouth_exit.mouth_sea_pt[1],
        port_harbor.sea_pt[0],
        port_harbor.sea_pt[1],
        r,
    );
    // When `port_harbor.sea_pt` is already right at the river mouth (`<= 450 m`) and detouring via
    // `mouth_sea_pt` would create a sharp lateral L-hook (`> 80°`), link directly to `port_harbor.sea_pt`!
    if d_sea <= 20.0
        || (d_sea <= 450.0
            && turn_angle_deg(river_end, mouth_exit.mouth_sea_pt, port_harbor.sea_pt) > 80.0)
    {
        push_dedup_f32(coords, port_harbor.sea_pt);
        smooth_mouth_seam(state, coords, seam_idx, mouth_exit.mouth_ocean_cell);
        return;
    }
    push_dedup_f32(coords, mouth_exit.mouth_sea_pt);

    let cos_lat = f64::cos(mouth_exit.mouth_sea_pt[1] * DEG_TO_RAD).max(0.15);
    let m_per_deg = std::f64::consts::PI * r / 180.0;
    let dx = (port_harbor.sea_pt[0] - mouth_exit.mouth_sea_pt[0]) * cos_lat;
    let dy = port_harbor.sea_pt[1] - mouth_exit.mouth_sea_pt[1];
    let dl = crate::math::len2(dx, dy).max(1e-9);
    let to_harbor = [dx / dl, dy / dl];
    let forward_dot = mouth_exit.exit_dir[0] * to_harbor[0] + mouth_exit.exit_dir[1] * to_harbor[1];

    if segment_stays_ocean(state, mouth_exit.mouth_sea_pt, port_harbor.sea_pt, mouth_exit.mouth_ocean_cell) {
        if forward_dot > 0.15 {
            let lead_m = (d_sea * 0.35).clamp(120.0, 900.0);
            let p_lead: Point2D = [
                ((mouth_exit.mouth_sea_pt[0] + (mouth_exit.exit_dir[0] * lead_m) / (m_per_deg * cos_lat)) as f32 as f64),
                ((mouth_exit.mouth_sea_pt[1] + (mouth_exit.exit_dir[1] * lead_m) / m_per_deg) as f32 as f64),
            ];
            if segment_stays_ocean(state, mouth_exit.mouth_sea_pt, p_lead, mouth_exit.mouth_ocean_cell)
                && segment_stays_ocean(state, p_lead, port_harbor.sea_pt, mouth_exit.mouth_ocean_cell)
                && turn_angle_deg(mouth_exit.mouth_sea_pt, p_lead, port_harbor.sea_pt) <= 85.0
            {
                push_dedup_f32(coords, p_lead);
            }
        } else if let Some(p_arc) = pick_tangent_lead_to_target(
            state,
            mouth_exit.mouth_sea_pt,
            mouth_exit.exit_dir,
            port_harbor.sea_pt,
            mouth_exit.mouth_ocean_cell,
        ) {
            push_dedup_f32(coords, p_arc);
        }
        push_dedup_f32(coords, port_harbor.sea_pt);
        smooth_mouth_seam(state, coords, seam_idx, mouth_exit.mouth_ocean_cell);
        return;
    }

    // Try a direct ocean-safe coastal arc waypoint BEFORE falling back to coarse Voronoi `find_sea_path`.
    if let Some(p_arc) = pick_tangent_lead_to_target(
        state,
        mouth_exit.mouth_sea_pt,
        mouth_exit.exit_dir,
        port_harbor.sea_pt,
        mouth_exit.mouth_ocean_cell,
    ) {
        push_dedup_f32(coords, p_arc);
        push_dedup_f32(coords, port_harbor.sea_pt);
        smooth_mouth_seam(state, coords, seam_idx, mouth_exit.mouth_ocean_cell);
        return;
    }

    let mut virtual_mouth = mouth_port.clone();
    virtual_mouth.cell_id = mouth_exit.mouth_cell as u32;
    virtual_mouth.lon = mouth_exit.mouth_sea_pt[0];
    virtual_mouth.lat = mouth_exit.mouth_sea_pt[1];
    if let Some(sea_leg) = find_sea_path(
        state,
        &virtual_mouth,
        mouth_port,
        &part.existing_sea_edges,
        d_sea.max(5_000.0) * 4.5,
        Some(&mut part.route_scratch),
        Some(&[mouth_exit.mouth_ocean_cell]),
        Some(&port_harbor.ocean_cells),
        Some(&mut part.harbor_cache),
    ) {
        if !sea_leg.ocean_path.is_empty() {
            let sea_coords = build_safe_sea_coordinates_with_tangent(
                state,
                &sea_leg.ocean_path,
                &virtual_mouth,
                mouth_port,
                Some(mouth_exit.mouth_sea_pt),
                Some(port_harbor.sea_pt),
                Some(&mut part.harbor_cache),
                Some(mouth_exit.exit_dir),
            );
            let mut k = 0usize;
            while k + 1 < sea_coords.len() {
                push_dedup_f32(coords, [sea_coords[k] as f64, sea_coords[k + 1] as f64]);
                k += 2;
            }
            if coords.len() >= 2 {
                let end_pt = [coords[coords.len() - 2] as f64, coords[coords.len() - 1] as f64];
                if haversine_meters(end_pt[0], end_pt[1], port_harbor.sea_pt[0], port_harbor.sea_pt[1], r) > 20.0 {
                    push_dedup_f32(coords, port_harbor.sea_pt);
                }
            }
            smooth_mouth_seam(state, coords, seam_idx, mouth_exit.mouth_ocean_cell);
            return;
        }
    }
    push_dedup_f32(coords, port_harbor.sea_pt);
    smooth_mouth_seam(state, coords, seam_idx, mouth_exit.mouth_ocean_cell);
}

/// Sanitizes the offshore tail (`seam_idx..`) of a combined river-to-sea `Vec<f32>` route so
/// river-to-sea connectors have 0 self-crossings and 0 offshore `> 90°` hairpins while preserving
/// the inland thalweg and exact final harbor anchor.
fn sanitize_offshore_tail_f32(state: &WorldState, coords: &mut Vec<f32>, seam_idx: usize, ocean_hint: usize) {
    let n = coords.len() / 2;
    if n < 4 || seam_idx >= n.saturating_sub(1) {
        return;
    }
    let start_i = seam_idx.saturating_sub(2);
    let seam_off = seam_idx - start_i;
    let mut tail_pts: Vec<Point2D> = (start_i..n)
        .map(|k| [coords[k * 2] as f64, coords[k * 2 + 1] as f64])
        .collect();
    let mut tail_hints = vec![ocean_hint; tail_pts.len()];

    let mut changed = prune_sea_self_crossings(state, &mut tail_pts, &mut tail_hints);
    let sea_start = (seam_off + 1).min(tail_pts.len());
    if tail_pts.len().saturating_sub(sea_start) >= 3 {
        let mut sea_sub = tail_pts[sea_start..].to_vec();
        let mut sea_hints = tail_hints[sea_start..].to_vec();
        if eliminate_offshore_hairpins(state, &mut sea_sub, &mut sea_hints, 85.0) {
            tail_pts.truncate(sea_start);
            tail_pts.extend(sea_sub);
            tail_hints.truncate(sea_start);
            tail_hints.extend(sea_hints);
            changed = true;
        }
    }
    // Smooth any shoreline-transition hairpin (`seam_off - 1 ..= seam_off + 2`) AFTER offshore pruning!
    for _pass in 0..4 {
        let mut local = false;
        let max_idx = (seam_off + 2).min(tail_pts.len().saturating_sub(2));
        let mut idx = seam_off.saturating_sub(1).max(1);
        while idx <= max_idx && idx + 1 < tail_pts.len() {
            let (a, b, c) = (tail_pts[idx - 1], tail_pts[idx], tail_pts[idx + 1]);
            let ang = turn_angle_deg(a, b, c);
            if ang <= 85.0 {
                idx += 1;
                continue;
            }
            let mid = [0.5 * (a[0] + c[0]), 0.5 * (a[1] + c[1])];
            let mut fixed = false;
            for &w in &[0.90_f64, 0.70, 0.50, 0.30] {
                let cand = [((b[0] * (1.0 - w) + mid[0] * w) as f32 as f64), ((b[1] * (1.0 - w) + mid[1] * w) as f32 as f64)];
                let out_ok = idx <= seam_off
                    || segment_stays_ocean(state, cand, c, ocean_hint)
                    || (idx + 2 == tail_pts.len() && crate::math::len2(cand[0] - c[0], cand[1] - c[1]) < 0.012);
                if out_ok && turn_angle_deg(a, cand, c) < ang - 5.0 {
                    tail_pts[idx] = cand;
                    local = true;
                    changed = true;
                    fixed = true;
                    break;
                }
            }
            if !fixed && idx >= seam_off && tail_pts.len() >= 4 {
                let cos_lat = f64::cos(b[1] * DEG_TO_RAD).max(0.15);
                let la = crate::math::len2((a[0] - b[0]) * cos_lat, a[1] - b[1]);
                let lb = crate::math::len2((c[0] - b[0]) * cos_lat, c[1] - b[1]);
                let min_l = la.min(lb);
                let mut beveled = false;
                if min_l > 1e-6 {
                    for &frac in &[0.38_f64, 0.25, 0.14] {
                        let fa = (min_l * frac / la).min(0.45);
                        let fb = (min_l * frac / lb).min(0.45);
                        let q = [((b[0] + (a[0] - b[0]) * fa) as f32 as f64), ((b[1] + (a[1] - b[1]) * fa) as f32 as f64)];
                        let r = [((b[0] + (c[0] - b[0]) * fb) as f32 as f64), ((b[1] + (c[1] - b[1]) * fb) as f32 as f64)];
                        if turn_angle_deg(a, q, r) <= 85.0
                            && turn_angle_deg(q, r, c) <= 85.0
                            && (idx == seam_off || segment_stays_ocean(state, r, c, ocean_hint))
                        {
                            tail_pts[idx] = q;
                            tail_pts.insert(idx + 1, r);
                            tail_hints.insert(idx + 1, ocean_hint);
                            local = true;
                            changed = true;
                            beveled = true;
                            idx += 1;
                            break;
                        }
                    }
                }
                if !beveled
                    && crate::math::len2(a[0] - b[0], a[1] - b[1]) < 0.020
                    && (idx < 2 || turn_angle_deg(tail_pts[idx - 2], a, c) <= 85.0)
                {
                    tail_pts.remove(idx);
                    tail_hints.remove(idx);
                    local = true;
                    changed = true;
                    continue;
                }
            }
            idx += 1;
        }
        if !local {
            break;
        }
    }
    if prune_sea_self_crossings(state, &mut tail_pts, &mut tail_hints) {
        changed = true;
    }
    if changed {
        coords.truncate(start_i * 2);
        for p in tail_pts {
            coords.push(p[0] as f32);
            coords.push(p[1] as f32);
        }
    }
}
