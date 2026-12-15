//! Drowned-valley Ria coastal classification (requiring hilly/rugged coastal relief >= 65 m)
//! and dendritic lateral side-cove polygon synthesis along descending local terrain gullies.

use super::bank_polygons::sweep_river_ribbon;
use super::terrain_surface::HydroSurface;
use crate::core::{Prng, RiverWaterPolygon};
use crate::gen::spline::Point2D;

/// Computes local coastal terrain relief (`max_dry - min_dry`) within `radius_m` of `p`.
pub fn coastal_relief_near(surf: &HydroSurface<'_>, p: Point2D, radius_m: f64) -> f64 {
    let mesh = &surf.state.mesh;
    let cells = &surf.state.cells;
    let c0 = surf.nearest_cell(p[0], p[1], 0);
    let mut min_h = f64::INFINITY;
    let mut max_h = f64::NEG_INFINITY;
    let mut visited = vec![c0];
    let mut head = 0usize;
    let mut seen = rustc_hash::FxHashSet::default();
    seen.insert(c0);

    while head < visited.len() && visited.len() < 128 {
        let u = visited[head];
        head += 1;
        let up = [mesh.cell_lon[u] as f64, mesh.cell_lat[u] as f64];
        if surf.dist_m(p, up) > radius_m {
            continue;
        }
        if cells.waterbody_id[u] == -1 {
            let h = cells.elevation_meters[u] as f64;
            if h >= 0.0 {
                min_h = min_h.min(h);
                max_h = max_h.max(h);
            }
        }
        let s = mesh.cell_neighbor_offsets[u] as usize;
        let e = mesh.cell_neighbor_offsets[u + 1] as usize;
        for i in s..e {
            let nb = mesh.cell_neighbor_ids[i] as usize;
            if seen.insert(nb) {
                visited.push(nb);
            }
        }
    }
    if min_h.is_finite() && max_h.is_finite() {
        (max_h - min_h).max(0.0)
    } else {
        0.0
    }
}

/// Computes mean bathymetry elevation (negative meters) of adjacent ocean cells near coastal point `p`.
pub fn offshore_shelf_depth_near(surf: &HydroSurface<'_>, p: Point2D) -> f64 {
    let mesh = &surf.state.mesh;
    let cells = &surf.state.cells;
    let c0 = surf.nearest_cell(p[0], p[1], 0);
    let mut sum = 0.0;
    let mut cnt = 0usize;
    let mut queue = vec![c0];
    let mut seen = rustc_hash::FxHashSet::default();
    seen.insert(c0);
    let mut head = 0usize;

    let width_scale = (surf.map_width_km / 3200.0).clamp(0.4, 3.0);
    let max_r = (surf.avg_cell_spacing_m * 1.55).min(30_000.0 * width_scale);
    while head < queue.len() && queue.len() < 32 {
        let u = queue[head];
        head += 1;
        let up = [mesh.cell_lon[u] as f64, mesh.cell_lat[u] as f64];
        if surf.dist_m(p, up) > max_r {
            continue;
        }
        if cells.waterbody_id[u] == 0 {
            sum += cells.elevation_meters[u] as f64;
            cnt += 1;
        }
        let s = mesh.cell_neighbor_offsets[u] as usize;
        let e = mesh.cell_neighbor_offsets[u + 1] as usize;
        for i in s..e {
            let nb = mesh.cell_neighbor_ids[i] as usize;
            if seen.insert(nb) {
                queue.push(nb);
            }
        }
    }
    if cnt > 0 { sum / cnt as f64 } else { -120.0 }
}

/// Generates 2–5 drowned dendritic lateral valley side-cove polygons branching off a Ria's
/// inundated lower reach, following local lower-elevation side gullies on `TerrainGround`.
#[allow(clippy::too_many_arguments)]
pub fn build_ria_drowned_coves(
    surf: &HydroSurface<'_>,
    pts: &[Point2D],
    left_hw: &[f64],
    right_hw: &[f64],
    dist_from_mouth: &[f64],
    mouth_blends: &[f64],
    lb: f64,
    mouth_target: u8,
    rng: &mut Prng,
) -> Vec<RiverWaterPolygon> {
    let n = pts.len();
    if n < 8 {
        return Vec::new();
    }
    let reach_limit = (lb * 1.45).max(3200.0);
    let mut candidate_stations: Vec<(usize, f64)> = Vec::new();
    let mut last_d = -1.0_f64;
    for i in (2..n.saturating_sub(2)).rev() {
        let d = dist_from_mouth[i];
        if d < 400.0 || d > reach_limit {
            continue;
        }
        if last_d >= 0.0 && (d - last_d).abs() < 1200.0 {
            continue;
        }
        candidate_stations.push((i, d));
        last_d = d;
    }

    let target_coves = (2 + (rng.next() * 3.5).floor() as usize).clamp(2, 5);
    let mut cove_polys: Vec<RiverWaterPolygon> = Vec::new();
    let mut used_stations: Vec<usize> = Vec::new();

    for &(st, d_shore) in &candidate_stations {
        if cove_polys.len() >= target_coves {
            break;
        }
        let m_lon = surf.m_per_deg_lon(pts[st][1]);
        let p_prev = pts[st.saturating_sub(1)];
        let p_next = pts[(st + 1).min(n - 1)];
        let tx = (p_next[0] - p_prev[0]) * m_lon;
        let ty = (p_next[1] - p_prev[1]) * surf.m_per_deg_lat;
        let tl = (tx * tx + ty * ty).sqrt().max(1.0);
        let ux = tx / tl;
        let uy = ty / tl;
        let nx = -uy;
        let ny = ux;

        // Pick bank side with lower terrain gully (or alternate sides across stations).
        let prefer_left = if used_stations.len() % 2 == 0 {
            let pl = surf.offset_m(pts[st], nx * 1200.0, ny * 1200.0);
            let pr = surf.offset_m(pts[st], -nx * 1200.0, -ny * 1200.0);
            surf.sample_elev(pl[0], pl[1]) <= surf.sample_elev(pr[0], pr[1])
        } else {
            let pl = surf.offset_m(pts[st], nx * 1200.0, ny * 1200.0);
            let pr = surf.offset_m(pts[st], -nx * 1200.0, -ny * 1200.0);
            surf.sample_elev(pl[0], pl[1]) < surf.sample_elev(pr[0], pr[1]) + 15.0
        };

        for &side in if prefer_left { &[1.0_f64, -1.0_f64] } else { &[-1.0_f64, 1.0_f64] } {
            let decay = (1.0 - d_shore / (reach_limit * 1.15)).clamp(0.30, 1.0);
            let base_hw = if side > 0.0 { left_hw[st] } else { right_hw[st] };
            let cove_w0 = (base_hw * (0.50 + 0.25 * rng.next())).clamp(60.0, 260.0);
            let cove_len = (cove_w0 * (2.2 + 1.6 * rng.next()) * decay).clamp(420.0, 1350.0);

            // Angle cove gently upstream-and-outward (dendritic tributary angle ~45..78 deg from upstream).
            let side_angle = (side * ny).atan2(side * nx);
            let upstream_bias = side * (0.28 + 0.30 * rng.next());
            let mut dir_ang = side_angle + upstream_bias;

            let steps = ((cove_len / 220.0).round() as usize).clamp(5, 14);
            let step_m = cove_len / steps as f64;
            let mut cove_pts = Vec::with_capacity(steps + 2);
            // Start slightly inside the ria trunk so the cove welds monolithically with zero gap!
            let start_pt = surf.offset_m(pts[st], side * nx * (base_hw * 0.35), side * ny * (base_hw * 0.35));
            cove_pts.push(start_pt);
            let mut cur = start_pt;
            let mut valid_steps = 0usize;

            for s in 1..=steps {
                // Probe 3 slightly steered directions and follow the lowest-elevation terrain gully.
                let mut best_p = None;
                let mut best_h = f64::INFINITY;
                let mut best_a = dir_ang;
                for &da in &[-0.26_f64, 0.0, 0.26] {
                    let a = dir_ang + da;
                    let cand = surf.offset_m(cur, a.cos() * step_m, a.sin() * step_m);
                    let hint = surf.nearest_cell(cand[0], cand[1], 0);
                    if s > 1
                        && (!surf.is_strictly_inland(cand, hint)
                            || (surf.is_near_ocean_cell(hint)
                                && surf.water_boundary.has_shoreline_within(cand, (cove_w0 * 0.65).max(75.0), 0)))
                    {
                        continue;
                    }
                    let h = surf.sample_elev(cand[0], cand[1]);
                    if h < best_h {
                        best_h = h;
                        best_p = Some(cand);
                        best_a = a;
                    }
                }
                let Some(next_p) = best_p else { break };
                dir_ang = best_a + 0.14 * surf.bank_roughness(next_p[0], next_p[1], 900.0, st as f64 * 3.7);
                cove_pts.push(next_p);
                cur = next_p;
                valid_steps += 1;
            }

            if valid_steps < 3 {
                continue;
            }
            let m = cove_pts.len();
            let mut lhw = Vec::with_capacity(m);
            let mut blends = Vec::with_capacity(m);
            let b0 = mouth_blends[st];
            for k in 0..m {
                let u = k as f64 / (m - 1) as f64;
                // Smooth V-shaped drowned fjord inlet (broad mouth tapering cleanly without hairline needles).
                let taper = (1.0 - u).powf(0.68);
                lhw.push((cove_w0 * 0.5 * taper).max(16.0));
                blends.push((b0 * (1.0 - 0.55 * u)).clamp(0.0, 1.0));
            }
            if let Some(poly) = sweep_river_ribbon(surf, &cove_pts, &lhw, &lhw, &blends, mouth_target, Vec::new()) {
                cove_polys.push(poly);
                used_stations.push(st);
                break;
            }
        }
    }

    cove_polys
}
