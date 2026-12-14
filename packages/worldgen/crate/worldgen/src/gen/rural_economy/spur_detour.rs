//! Rural spur branch-off setback & compound-bypass detour helpers so sibling rural haulage roads
//! branch cleanly outside a site's compound and never slice through another rural site's pit/yard.

use super::route_clearance::compound_clear_m;
use crate::core::{RuralSite, WorldState};
use crate::gen::det_geo::haversine_meters;
use crate::gen::det_math::det_cos;
use crate::gen::polities::rendered_dry_land::is_on_rendered_dry_land;
use std::f64::consts::PI;

const DEG_TO_RAD: f64 = PI / 180.0;

/// Walks backward from the terminal end of `pts` by `back_m` meters along the polyline so a
/// sibling rural spur branches from a clean T-junction on the haulage road outside the compound
/// instead of originating at the site center `(0, 0)`.
pub fn step_back_along_polyline(pts: &[[f64; 2]], back_m: f64, planet_r: f64) -> [f64; 2] {
    if pts.len() < 2 {
        return pts.first().copied().unwrap_or([0.0, 0.0]);
    }
    let mut rem = back_m.max(0.0);
    for i in (1..pts.len()).rev() {
        let a = pts[i - 1];
        let b = pts[i];
        let seg = haversine_meters(a[0], a[1], b[0], b[1], planet_r);
        if seg >= rem && seg > 1e-6 {
            let t = (rem / seg).clamp(0.0, 1.0);
            return [b[0] + (a[0] - b[0]) * t, b[1] + (a[1] - b[1]) * t];
        }
        rem -= seg;
    }
    pts[0]
}

/// Deflects any segment of a rural spur polyline (`pts`) that would otherwise slice through
/// another rural site's compound (`other.id != self_site_id`), inserting clean dry-land shoulder
/// bypass waypoints around the compound perimeter.
pub fn deflect_spur_around_rural_sites(
    state: &WorldState,
    pts: &mut Vec<[f64; 2]>,
    rural_sites: &[RuralSite],
    self_site_id: u32,
) {
    if pts.len() < 2 || rural_sites.is_empty() {
        return;
    }
    let m_lat = state.meta.planet_radius_meters * DEG_TO_RAD;
    let mut out: Vec<[f64; 2]> = Vec::with_capacity(pts.len() + 4);
    out.push(pts[0]);

    for seg in pts.windows(2) {
        let a = seg[0];
        let b = seg[1];
        let mid_lat = (a[1] + b[1]) * 0.5;
        let m_lon = m_lat * det_cos(mid_lat * DEG_TO_RAD).max(0.15);
        let abx = (b[0] - a[0]) * m_lon;
        let aby = (b[1] - a[1]) * m_lat;
        let ab_len = abx.hypot(aby);
        if ab_len < 40.0 {
            out.push(b);
            continue;
        }
        let ux = abx / ab_len;
        let uy = aby / ab_len;
        let px = -uy;
        let py = ux;

        let mut hits: Vec<(f64, usize, f64)> = Vec::new();
        for (si, other) in rural_sites.iter().enumerate() {
            if other.id == self_site_id {
                continue;
            }
            let excl_r = compound_clear_m(other.kind) + 28.0;
            let acx = (other.lon - a[0]) * m_lon;
            let acy = (other.lat - a[1]) * m_lat;
            let proj = acx * ux + acy * uy;
            if proj < -excl_r || proj > ab_len + excl_r {
                continue;
            }
            let t = (proj / ab_len).clamp(0.0, 1.0);
            let dx = acx - abx * t;
            let dy = acy - aby * t;
            let d = dx.hypot(dy);
            if d < excl_r {
                hits.push((proj, si, excl_r));
            }
        }
        hits.sort_by(|x, y| x.0.total_cmp(&y.0));

        for (_, si, excl_r) in hits {
            let other = &rural_sites[si];
            let acx = (other.lon - a[0]) * m_lon;
            let acy = (other.lat - a[1]) * m_lat;
            let signed_off = -(acx * px + acy * py);
            let pref_sgn = if signed_off >= 0.0 { 1.0 } else { -1.0 };
            let r_off = excl_r + 18.0;
            let r_tan = r_off * 0.62;
            let r_lat = r_off * 1.12;
            let mut chosen: Option<([f64; 2], [f64; 2])> = None;
            for sgn in [pref_sgn, -pref_sgn] {
                let wp1 = [
                    other.lon + (-ux * r_tan + px * sgn * r_lat) / m_lon,
                    other.lat + (-uy * r_tan + py * sgn * r_lat) / m_lat,
                ];
                let wp2 = [
                    other.lon + (ux * r_tan + px * sgn * r_lat) / m_lon,
                    other.lat + (uy * r_tan + py * sgn * r_lat) / m_lat,
                ];
                if is_on_rendered_dry_land(state, wp1[0], wp1[1])
                    && is_on_rendered_dry_land(state, wp2[0], wp2[1])
                {
                    chosen = Some((wp1, wp2));
                    break;
                }
            }
            if let Some((wp1, wp2)) = chosen {
                out.push(wp1);
                out.push(wp2);
            }
        }
        out.push(b);
    }
    *pts = out;
}

/// The point of the polyline `pts` nearest `p` (planar in degrees, as the TS spur geometry is).
pub fn nearest_point_on(pts: &[[f64; 2]], p: [f64; 2]) -> [f64; 2] {
    let mut best = pts[0];
    let mut best_d = f64::INFINITY;
    for w in pts.windows(2) {
        let (a, b) = (w[0], w[1]);
        let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
        let l2 = dx * dx + dy * dy;
        let t = if l2 == 0.0 { 0.0 } else { (((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2).clamp(0.0, 1.0) };
        let q = [a[0] + t * dx, a[1] + t * dy];
        let d = (q[0] - p[0]) * (q[0] - p[0]) + (q[1] - p[1]) * (q[1] - p[1]);
        if d < best_d {
            best_d = d;
            best = q;
        }
    }
    best
}
