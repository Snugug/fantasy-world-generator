//! Route-sampling, bank-parity, and straight-lead helpers split out of `rail_approach_solver.rs`.

use super::site_build::SiteBuild;
use super::get_world_water_index::HarborWaterfront;
use super::rail_approach_curve::ApproachObstacles;
use super::site_queries::SiteQueries;
use crate::core::RouteMedium;
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, Pt};

/// The tightest radius an acceptable approach curve may have, m.
pub(crate) const ACCEPTABLE_RADIUS_M: f64 = 135.0;

/// True if `(x, y)` lies inside or within `pad` of the harbor waterfront's shore arc or quay apron
/// rectangle (matching `walls_and_water/push_water_area.rs` harbor quay dimensions).
pub(crate) fn point_near_harbor_quay(hw: &HarborWaterfront, base_radius_m: f64, x: f64, y: f64, pad: f64) -> bool {
    let r2 = pad * pad;
    if (x - hw.anchor_point[0]).powi(2) + (y - hw.anchor_point[1]).powi(2) < r2 {
        return true;
    }
    if hw.shore_arc.windows(2).any(|w| dist_point_to_segment_sq(x, y, w[0][0], w[0][1], w[1][0], w[1][1]) < r2) {
        return true;
    }
    let quay_len = if hw.is_ocean {
        crate::math::clamp_nan_lo(base_radius_m * 0.36, 150.0, 440.0)
    } else {
        crate::math::clamp_nan_lo(base_radius_m * 0.18, 65.0, 160.0)
    };
    let quay_w = if hw.is_ocean { 22.0 } else { 11.0 };
    let [nx, ny] = hw.water_normal;
    let cx = hw.anchor_point[0] - nx * 4.0;
    let cy = hw.anchor_point[1] - ny * 4.0;
    let ux = hw.tangent_angle_rad.cos();
    let uy = hw.tangent_angle_rad.sin();
    let dx = x - cx;
    let dy = y - cy;
    let along = (dx * ux + dy * uy).abs();
    let across = (dx * (-uy) + dy * ux).abs();
    along < quay_len * 0.5 + 8.0 && across < quay_w * 0.5 + 8.0
}

/// True if the raw macro polyline prefix `pts` already crosses a local river channel (`>= 6 m` wet).
pub(crate) fn raw_prefix_crosses_river(q: &SiteQueries, pts: &[Pt]) -> bool {
    if q.local_river_runs.is_empty() && q.local_river_polys.is_empty() {
        return false;
    }
    let mut wet_run_m = 0.0;
    for w in pts.windows(2) {
        let len = crate::math::len2(w[1][0] - w[0][0], w[1][1] - w[0][1]);
        let steps = ((len / 12.0).ceil() as usize).clamp(1, 32);
        let step_m = len / steps as f64;
        for s in 0..steps {
            let t = (s as f64 + 0.5) / steps as f64;
            let x = w[0][0] + (w[1][0] - w[0][0]) * t;
            let y = w[0][1] + (w[1][1] - w[0][1]) * t;
            if q.is_in_river(x, y, 0.0) {
                wet_run_m += step_m;
                if wet_run_m >= 6.0 {
                    return true;
                }
            } else {
                wet_run_m = 0.0;
            }
        }
    }
    false
}

pub(crate) fn points_same_bank(q: &SiteQueries, a: Pt, b: Pt, raw_prefix: &[Pt]) -> bool {
    if q.local_river_runs.is_empty() && q.local_river_polys.is_empty() {
        return false;
    }
    if let Some(ref bg) = q.bank_grid {
        let cb = bg.component_at(b[0], b[1]);
        if cb > 0 {
            let mut ca = bg.component_at(a[0], a[1]);
            if ca == 0 {
                // `a` (splice) can sit outside `bank_grid`; check the outermost dry point of
                // `raw_prefix` inside `bank_grid` so same-bank detection stays exact.
                for &p in raw_prefix.iter().rev() {
                    if !q.is_in_river(p[0], p[1], 5.0) {
                        let c = bg.component_at(p[0], p[1]);
                        if c > 0 {
                            ca = c;
                            break;
                        }
                    }
                }
            }
            if ca > 0 {
                return ca == cb;
            }
        }
    }
    if raw_prefix_crosses_river(q, raw_prefix) {
        return false;
    }
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    let l2 = dx * dx + dy * dy;
    if l2 < 1e-6 {
        return true;
    }
    let nx = -dy;
    let ny = dx;
    let mut cross = 0usize;
    for run in &q.local_river_runs {
        for w in run.pts.windows(2) {
            let da = (w[0][0] - a[0]) * nx + (w[0][1] - a[1]) * ny;
            let db = (w[1][0] - a[0]) * nx + (w[1][1] - a[1]) * ny;
            if (da > 0.0) != (db > 0.0) {
                let u = da / (da - db);
                let ix = w[0][0] + u * (w[1][0] - w[0][0]);
                let iy = w[0][1] + u * (w[1][1] - w[0][1]);
                let t = ((ix - a[0]) * dx + (iy - a[1]) * dy) / l2;
                if t > 0.0 && t < 1.0 {
                    cross += 1;
                }
            }
        }
    }
    cross.is_multiple_of(2)
}

pub(crate) fn route_local_from_station(b: &SiteBuild<'_>, route_id: u32, min_keep_m: f64) -> Option<(Vec<Pt>, f64)> {
    let sid = b.settlement.id as i32;
    let route = b.state.routes.iter().find(|r| r.id == route_id && r.medium == RouteMedium::Rail)?;
    let n = route.coordinates.len() >> 1;
    if n < 2 {
        return None;
    }
    let is_from = route.from_settlement_id == sid;
    let is_to = route.to_settlement_id == sid;
    if !is_from && !is_to {
        return None;
    }
    let to_m = |idx: usize| -> Pt {
        let lon = route.coordinates[idx * 2] as f64;
        let lat = route.coordinates[idx * 2 + 1] as f64;
        [(lon - b.settlement.lon) * b.m_per_deg_lon, (lat - b.settlement.lat) * b.m_per_deg_lat]
    };
    let mut total_m = 0.0;
    let mut prev = to_m(0);
    for i in 1..n {
        let cur = to_m(i);
        total_m += crate::math::len2(cur[0] - prev[0], cur[1] - prev[1]);
        prev = cur;
    }
    let max_keep_m = (b.clip_bound_m + 1_800.0).max(min_keep_m);
    let mut pts = Vec::new();
    let mut cum = 0.0;
    if is_from {
        pts.push(to_m(0));
        for i in 1..n {
            let p = to_m(i);
            cum += crate::math::len2(p[0] - pts.last().unwrap()[0], p[1] - pts.last().unwrap()[1]);
            pts.push(p);
            if cum > max_keep_m && crate::math::len2(p[0], p[1]) > b.clip_bound_m.max(min_keep_m * 0.7) {
                break;
            }
        }
    } else {
        pts.push(to_m(n - 1));
        for i in (0..n - 1).rev() {
            let p = to_m(i);
            cum += crate::math::len2(p[0] - pts.last().unwrap()[0], p[1] - pts.last().unwrap()[1]);
            pts.push(p);
            if cum > max_keep_m && crate::math::len2(p[0], p[1]) > b.clip_bound_m.max(min_keep_m * 0.7) {
                break;
            }
        }
    }
    Some((pts, total_m))
}

/// Samples point `p` at arc-length `s` and computes its inward unit tangent strictly from the
/// **OUTER** remaining portion of `pts` (`s + 45 m -> s`) so the C1 splice join has zero kink.
pub(crate) fn sample_at_arc(pts: &[Pt], cum: &[f64], s: f64) -> (Pt, Pt, usize) {
    let total = *cum.last().unwrap_or(&0.0);
    let target = s.clamp(0.0, total);
    let mut seg = 0usize;
    while seg + 1 < cum.len() - 1 && cum[seg + 1] < target {
        seg += 1;
    }
    let s0 = cum[seg];
    let s1 = cum[seg + 1];
    let t = if s1 > s0 + 1e-9 { ((target - s0) / (s1 - s0)).clamp(0.0, 1.0) } else { 0.0 };
    let a = pts[seg];
    let b = pts[seg + 1];
    let p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

    let s_out = (target + 45.0).min(total);
    let mut oseg = seg;
    while oseg + 1 < cum.len() - 1 && cum[oseg + 1] < s_out {
        oseg += 1;
    }
    let os0 = cum[oseg];
    let os1 = cum[oseg + 1];
    let ot = if os1 > os0 + 1e-9 { ((s_out - os0) / (os1 - os0)).clamp(0.0, 1.0) } else { 0.0 };
    let p_out = [
        pts[oseg][0] + (pts[oseg + 1][0] - pts[oseg][0]) * ot,
        pts[oseg][1] + (pts[oseg + 1][1] - pts[oseg][1]) * ot,
    ];
    let dx = p[0] - p_out[0];
    let dy = p[1] - p_out[1];
    let l = crate::math::len2(dx, dy);
    let tang = if l > 1e-4 {
        [dx / l, dy / l]
    } else {
        let sdx = a[0] - b[0];
        let sdy = a[1] - b[1];
        let sl = crate::math::len2(sdx, sdy).max(1e-6);
        [sdx / sl, sdy / sl]
    };
    (p, tang, seg)
}

pub(crate) fn append_straight_lead(pts: &mut Vec<Pt>, lead_pt: Pt, throat_pt: Pt) {
    let d = crate::math::len2(throat_pt[0] - lead_pt[0], throat_pt[1] - lead_pt[1]);
    let steps = ((d / 20.0).ceil() as usize).clamp(2, 6);
    for s in 1..=steps {
        let t = s as f64 / steps as f64;
        pts.push([
            lead_pt[0] + (throat_pt[0] - lead_pt[0]) * t,
            lead_pt[1] + (throat_pt[1] - lead_pt[1]) * t,
        ]);
    }
}

pub(crate) fn resample_uniform(pts: &[Pt], step_m: f64) -> Vec<Pt> {
    if pts.len() < 2 {
        return pts.to_vec();
    }
    let mut cum = Vec::with_capacity(pts.len());
    cum.push(0.0);
    for w in pts.windows(2) {
        cum.push(cum.last().copied().unwrap_or(0.0) + crate::math::len2(w[1][0] - w[0][0], w[1][1] - w[0][1]));
    }
    let total = *cum.last().unwrap_or(&0.0);
    if total < step_m {
        return vec![pts[0], *pts.last().unwrap()];
    }
    let n = (total / step_m).round().max(2.0) as usize;
    let mut out = Vec::with_capacity(n + 1);
    let mut seg = 0usize;
    for i in 0..=n {
        let target = total * (i as f64 / n as f64);
        while seg + 1 < cum.len() - 1 && cum[seg + 1] < target {
            seg += 1;
        }
        let s0 = cum[seg];
        let s1 = cum[seg + 1];
        let t = if s1 > s0 + 1e-9 { ((target - s0) / (s1 - s0)).clamp(0.0, 1.0) } else { 0.0 };
        let a = pts[seg];
        let b = pts[seg + 1];
        out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
    out
}

pub(crate) fn cum_arc(pts: &[Pt]) -> Vec<f64> {
    let mut cum = Vec::with_capacity(pts.len());
    cum.push(0.0);
    for w in pts.windows(2) {
        cum.push(cum.last().copied().unwrap_or(0.0) + crate::math::len2(w[1][0] - w[0][0], w[1][1] - w[0][1]));
    }
    cum
}

/// Checks if a corridor's `reach_m` boundary and station `throat_pt` share the same `bank_grid`
/// component, and returns `(sb_comp, min_dry_splice_s)` where `min_dry_splice_s` is the arc length
/// just past any raw ocean/lake graze (or same-bank river dip / wrong-bank vertex) inside `reach_m + 120 m`.
pub(crate) fn corridor_bank_info(
    obs: &ApproachObstacles<'_>,
    pts: &[Pt],
    cum: &[f64],
    hub: Pt,
    throat_pt: Pt,
    reach_m: f64,
) -> (Option<u16>, Option<f64>) {
    let q = obs.q;
    let mut r_idx = pts.len().saturating_sub(1);
    for (k, &p) in pts.iter().enumerate().skip(1) {
        if crate::math::len2(p[0] - hub[0], p[1] - hub[1]) >= reach_m && !q.is_in_river(p[0], p[1], 5.0) {
            r_idx = k;
            break;
        }
    }
    let sb_comp = if let (false, Some(bg)) = (q.local_river_runs.is_empty() && q.local_river_polys.is_empty(), &q.bank_grid) {
        let ct = bg.component_at(throat_pt[0], throat_pt[1]);
        let ct = if ct > 0 { ct } else { bg.component_at(hub[0], hub[1]) };
        let mut cr = bg.component_at(pts[r_idx][0], pts[r_idx][1]);
        if cr == 0 {
            cr = pts[..=r_idx]
                .iter()
                .rev()
                .filter(|p| !q.is_in_river(p[0], p[1], 5.0))
                .map(|p| bg.component_at(p[0], p[1]))
                .find(|&c| c > 0)
                .unwrap_or(0);
        }
        (ct > 0 && cr == ct).then_some(ct)
    } else {
        None
    };
    let seg_hits_oc = |a: Pt, b: Pt| -> bool {
        let steps = ((crate::math::len2(b[0] - a[0], b[1] - a[1]) / 15.0).ceil() as usize).clamp(1, 64);
        (1..=steps).any(|s| {
            let t = s as f64 / steps as f64;
            obs.is_ocean_or_lake_world(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)
        })
    };
    let mut last_bad: Option<usize> = None;
    for k in 1..=r_idx {
        let p = pts[k];
        let prev = pts[k - 1];
        if crate::math::len2(prev[0] - hub[0], prev[1] - hub[1]) <= reach_m + 120.0
            || crate::math::len2(p[0] - hub[0], p[1] - hub[1]) <= reach_m + 120.0
        {
            let bad_river = sb_comp.is_some_and(|ct| {
                let ck = q.bank_grid.as_ref().map_or(0, |bg| bg.component_at(p[0], p[1]));
                q.is_in_river(p[0], p[1], 5.0) || (ck > 0 && ck != ct)
            });
            if bad_river || seg_hits_oc(prev, p) {
                last_bad = Some(k);
            }
        }
    }
    let min_dry_s = last_bad.and_then(|bi| {
        (bi..pts.len()).find_map(|k| {
            let p = pts[k];
            let ok_river = sb_comp.is_none_or(|ct| {
                let ck = q.bank_grid.as_ref().map_or(0, |bg| bg.component_at(p[0], p[1]));
                !q.is_in_river(p[0], p[1], 5.5) && (ck == 0 || ck == ct)
            });
            (ok_river && !obs.is_ocean_or_lake_world(p[0], p[1])).then_some(cum[k])
        })
    });
    (sb_comp, min_dry_s)
}

pub(crate) fn splice_wrong_bank(q: &SiteQueries, sp_pt: Pt, sb_comp: Option<u16>) -> bool {
    let Some(c) = sb_comp else {
        return false;
    };
    q.bank_grid.as_ref().is_some_and(|bg| {
        let cs = bg.component_at(sp_pt[0], sp_pt[1]);
        cs > 0 && cs != c
    })
}
