//! Post-sanitization open-country rail junction turnout fairing: ensures every branch departing
//! a degree >= 3 mainline junction leaves strictly tangent (`0 deg`) to the trunk axis before
//! curving smoothly away (`R >= 180 m`), forming realistic double-track flat junctions.

use super::rail_bridge_spans::{
    apply_sanitized_route_output, collect_rail_junction_vertices, quant_pt_bits, spans_to_seg_flags, QuantPt,
};
use super::rail_hydro_deflect::{DEG_TO_RAD, RAIL_MIN_BRIDGE_W_M};
use crate::core::{Route, RouteMedium};
use crate::core::geo::haversine_meters;
use crate::gen::polities::rendered_dry_land_index::RenderedDryLandIndex;
use crate::gen::road_graph::lake_dry_index::LakePolygonIndex;
use crate::gen::road_graph::river_crossing_index::RiverCrossingIndex;
use crate::gen::spline::Point2D;
use rustc_hash::{FxHashMap, FxHashSet};

const MIN_KINK_DEG: f64 = 1.5;
const MAX_KINK_DEG: f64 = 42.0;

fn unit_vec_m(a: Point2D, b: Point2D, m_per_deg: f64) -> Option<([f64; 2], f64)> {
    let cos_lat = libm::cos(a[1] * DEG_TO_RAD).max(0.15);
    let dx = (b[0] - a[0]) * m_per_deg * cos_lat;
    let dy = (b[1] - a[1]) * m_per_deg;
    let len = dx.hypot(dy);
    if len < 1e-4 {
        None
    } else {
        Some(([dx / len, dy / len], len))
    }
}

/// Computes the primary through-running trunk unit tangent at each degree >= 3 junction vertex.
fn compute_junction_trunk_axes(
    routes: &[Route],
    junctions: &FxHashSet<QuantPt>,
    m_per_deg: f64,
) -> FxHashMap<QuantPt, [f64; 2]> {
    let mut best_axis: FxHashMap<QuantPt, (f64, [f64; 2])> = FxHashMap::default();
    for route in routes {
        if route.medium != RouteMedium::Rail || route.coordinates.len() < 6 {
            continue;
        }
        let n = route.coordinates.len() >> 1;
        for i in 1..n - 1 {
            let p = [route.coordinates[i * 2] as f64, route.coordinates[i * 2 + 1] as f64];
            let q = quant_pt_bits(p);
            if !junctions.contains(&q) {
                continue;
            }
            let prev = [route.coordinates[(i - 1) * 2] as f64, route.coordinates[(i - 1) * 2 + 1] as f64];
            let next = [route.coordinates[(i + 1) * 2] as f64, route.coordinates[(i + 1) * 2 + 1] as f64];
            let (Some((vin, _)), Some((vout, _))) = (unit_vec_m(prev, p, m_per_deg), unit_vec_m(p, next, m_per_deg)) else {
                continue;
            };
            let align = vin[0] * vout[0] + vin[1] * vout[1];
            // A through-running trunk passes smoothly through J (< 25 deg bend)
            if align >= 0.906 {
                let tx = vin[0] + vout[0];
                let ty = vin[1] + vout[1];
                let tl = tx.hypot(ty);
                if tl > 1e-6 && best_axis.get(&q).is_none_or(|(ba, _)| align > *ba) {
                    best_axis.insert(q, (align, [tx / tl, ty / tl]));
                }
            }
        }
    }
    best_axis.into_iter().map(|(k, (_, v))| (k, v)).collect()
}

/// Builds a C1 cubic Hermite turnout arc in geographic coordinates starting strictly tangent
/// to `t_start` at `p0` and rejoining `(p_end, t_end)` smoothly.
pub(crate) fn build_tangent_turnout_arc(
    p0: Point2D,
    t_start: [f64; 2],
    p_end: Point2D,
    t_end: [f64; 2],
    m_per_deg: f64,
) -> Vec<Point2D> {
    let cos_lat = libm::cos(p0[1] * DEG_TO_RAD).max(0.15);
    let m_lon = m_per_deg * cos_lat;
    let ex = (p_end[0] - p0[0]) * m_lon;
    let ey = (p_end[1] - p0[1]) * m_per_deg;
    let chord = ex.hypot(ey).max(1.0);
    // Real-world turnout: straight tangent switch blade (~14 m) followed by C1 cubic Hermite closure curve.
    let blade_m = (chord * 0.20).clamp(12.0, 18.0);
    let bx = t_start[0] * blade_m;
    let by = t_start[1] * blade_m;
    let p_blade = [((p0[0] + bx / m_lon) as f32 as f64), ((p0[1] + by / m_per_deg) as f32 as f64)];
    let rem_x = ex - bx;
    let rem_y = ey - by;
    let rem_chord = rem_x.hypot(rem_y).max(1.0);
    let m0 = [t_start[0] * rem_chord, t_start[1] * rem_chord];
    let m1 = [t_end[0] * rem_chord, t_end[1] * rem_chord];
    let steps = ((rem_chord / 14.0).ceil() as usize).clamp(4, 12);
    let mut out = Vec::with_capacity(steps + 2);
    out.push(p0);
    out.push(p_blade);
    for k in 1..steps {
        let t = k as f64 / steps as f64;
        let t2 = t * t;
        let t3 = t2 * t;
        let h10 = t3 - 2.0 * t2 + t;
        let h01 = -2.0 * t3 + 3.0 * t2;
        let h11 = t3 - t2;
        let mx = bx + h10 * m0[0] + h01 * rem_x + h11 * m1[0];
        let my = by + h10 * m0[1] + h01 * rem_y + h11 * m1[1];
        out.push([((p0[0] + mx / m_lon) as f32 as f64), ((p0[1] + my / m_per_deg) as f32 as f64)]);
    }
    out.push(p_end);
    out
}

fn arc_is_dry_and_gentle(
    arc: &[Point2D],
    idx: &RiverCrossingIndex,
    dry_idx: &RenderedDryLandIndex,
    lake_idx: &LakePolygonIndex,
    m_per_deg: f64,
) -> bool {
    for w in arc.windows(2) {
        for &t in &[0.33_f64, 0.67] {
            let px = w[0][0] + (w[1][0] - w[0][0]) * t;
            let py = w[0][1] + (w[1][1] - w[0][1]) * t;
            if !dry_idx.is_land_not_ocean_or_lake(px, py)
                || lake_idx.point_in_any_lake(px, py)
                || idx.query_river_water(px, py, 0.0, RAIL_MIN_BRIDGE_W_M).is_some()
            {
                return false;
            }
        }
    }
    for w in arc.windows(3) {
        if let (Some((v0, l0)), Some((v1, l1))) = (unit_vec_m(w[0], w[1], m_per_deg), unit_vec_m(w[1], w[2], m_per_deg)) {
            let dot = (v0[0] * v1[0] + v0[1] * v1[1]).clamp(-1.0, 1.0);
            let ang = dot.acos();
            if ang.to_degrees() > 12.0 {
                return false;
            }
            if ang > 1e-4 && l0.min(l1) / ang < 150.0 {
                return false;
            }
        }
    }
    true
}

/// Inserts canonical dry tangent turnout fillets at open-country degree >= 3 rail junctions so
/// diverging branches leave their trunk at `0 deg` instead of a 5+ deg kink.
pub(crate) fn fillet_rail_junction_turnouts(
    routes: &mut [Route],
    idx: &RiverCrossingIndex,
    dry_idx: &RenderedDryLandIndex,
    lake_idx: &LakePolygonIndex,
    planet_radius_m: f64,
) {
    let junctions = collect_rail_junction_vertices(routes);
    if junctions.is_empty() {
        return;
    }
    let m_per_deg = std::f64::consts::PI * planet_radius_m / 180.0;
    let trunk_axes = compute_junction_trunk_axes(routes, &junctions, m_per_deg);
    if trunk_axes.is_empty() {
        return;
    }

    // Memoize canonical turnout arcs by (junction_pt, first_branch_pt) so shared stems match bit-for-bit.
    type FilletKey = (QuantPt, QuantPt);
    let mut fillet_cache: FxHashMap<FilletKey, Option<(Vec<Point2D>, usize)>> = FxHashMap::default();

    for route in routes.iter_mut() {
        if route.medium != RouteMedium::Rail || route.coordinates.len() < 6 {
            continue;
        }
        let n = route.coordinates.len() >> 1;
        let raw_pts: Vec<Point2D> = (0..n)
            .map(|i| [route.coordinates[i * 2] as f64, route.coordinates[i * 2 + 1] as f64])
            .collect();
        let tun_flags = spans_to_seg_flags(n, route.tunnel_spans.as_deref().unwrap_or(&[]));
        let br_flags = spans_to_seg_flags(n, route.bridge_spans.as_deref().unwrap_or(&[]));

        let mut out_pts: Vec<Point2D> = Vec::with_capacity(n + 24);
        let mut out_tun: Vec<bool> = Vec::with_capacity(n + 24);
        let mut out_br: Vec<bool> = Vec::with_capacity(n + 24);
        let mut changed = false;

        let mut i = 0usize;
        out_pts.push(raw_pts[0]);
        while i + 1 < n {
            // Check if departing a junction on a diverging non-tunnel/non-bridge branch leg
            let p0 = raw_pts[i];
            let q0 = quant_pt_bits(p0);
            if i > 0 && !tun_flags[i] && !br_flags[i] {
                if let Some(&axis) = trunk_axes.get(&q0) {
                    if let Some((bdir, _)) = unit_vec_m(p0, raw_pts[i + 1], m_per_deg) {
                        let dot_a = bdir[0] * axis[0] + bdir[1] * axis[1];
                        let t_start = if dot_a >= 0.0 { axis } else { [-axis[0], -axis[1]] };
                        let ang_deg = dot_a.abs().clamp(-1.0, 1.0).acos().to_degrees();
                        if ang_deg > MIN_KINK_DEG && ang_deg < MAX_KINK_DEG {
                            let key = (q0, quant_pt_bits(raw_pts[i + 1]));
                            let cached = fillet_cache.entry(key).or_insert_with(|| {
                                let want_m = (18.0 * ang_deg).clamp(75.0, 240.0);
                                let mut acc = 0.0;
                                let mut k = i;
                                while k + 1 < n - 1 && !tun_flags[k] && !br_flags[k] {
                                    let seg_m = haversine_meters(
                                        raw_pts[k][0], raw_pts[k][1], raw_pts[k + 1][0], raw_pts[k + 1][1], planet_radius_m,
                                    );
                                    if k > i && junctions.contains(&quant_pt_bits(raw_pts[k])) {
                                        return None;
                                    }
                                    if acc + seg_m >= want_m {
                                        let frac = ((want_m - acc) / seg_m.max(1e-6)).clamp(0.05, 1.0);
                                        let p_end = [
                                            ((raw_pts[k][0] + (raw_pts[k + 1][0] - raw_pts[k][0]) * frac) as f32 as f64),
                                            ((raw_pts[k][1] + (raw_pts[k + 1][1] - raw_pts[k][1]) * frac) as f32 as f64),
                                        ];
                                        let (t_end, _) = unit_vec_m(raw_pts[k], raw_pts[k + 1], m_per_deg)?;
                                        let arc = build_tangent_turnout_arc(p0, t_start, p_end, t_end, m_per_deg);
                                        if arc_is_dry_and_gentle(&arc, idx, dry_idx, lake_idx, m_per_deg) {
                                            return Some((arc, k - i));
                                        }
                                        return None;
                                    }
                                    acc += seg_m;
                                    k += 1;
                                }
                                None
                            });
                            if let Some((arc, advance_segs)) = cached {
                                for &ap in arc.iter().skip(1) {
                                    out_pts.push(ap);
                                    out_tun.push(false);
                                    out_br.push(false);
                                }
                                // Continue to the end of the partially consumed segment
                                let next_i = i + *advance_segs + 1;
                                if next_i < n {
                                    let last_arc = *arc.last().unwrap();
                                    let target = raw_pts[next_i];
                                    if (last_arc[0] - target[0]).abs() + (last_arc[1] - target[1]).abs() > 1e-6 {
                                        out_pts.push(target);
                                        out_tun.push(tun_flags[next_i - 1]);
                                        out_br.push(br_flags[next_i - 1]);
                                    }
                                }
                                changed = true;
                                i = next_i;
                                continue;
                            }
                        }
                    }
                }
            }
            out_pts.push(raw_pts[i + 1]);
            out_tun.push(tun_flags[i]);
            out_br.push(br_flags[i]);
            i += 1;
        }
        if changed {
            apply_sanitized_route_output(route, &raw_pts, &out_pts, &out_tun, &out_br);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{build_tangent_turnout_arc, unit_vec_m};

    #[test]
    fn tangent_turnout_arc_leaves_at_zero_degrees_and_curves_smoothly() {
        let m_per_deg = std::f64::consts::PI * 6_371_000.0 / 180.0;
        let p0 = [10.0, 40.0];
        let cos_lat = (40.0_f64.to_radians()).cos();
        // Branch diverging 8 deg north of east over 144 m (18 m per deg -> R >= 220 m)
        let ang = 8.0_f64.to_radians();
        let p_end = [
            p0[0] + (144.0 * ang.cos()) / (m_per_deg * cos_lat),
            p0[1] + (144.0 * ang.sin()) / m_per_deg,
        ];
        let arc = build_tangent_turnout_arc(p0, [1.0, 0.0], p_end, [ang.cos(), ang.sin()], m_per_deg);
        assert!(arc.len() >= 7);
        let (v0, _) = unit_vec_m(arc[0], arc[1], m_per_deg).unwrap();
        let depart_deg = (v0[0] * 1.0 + v0[1] * 0.0).clamp(-1.0, 1.0).acos().to_degrees();
        assert!(depart_deg < 1.5, "expected tangent departure (< 1.5 deg), got {depart_deg:.2} deg");
        for w in arc.windows(3) {
            let (a, la) = unit_vec_m(w[0], w[1], m_per_deg).unwrap();
            let (b, lb) = unit_vec_m(w[1], w[2], m_per_deg).unwrap();
            let turn = (a[0] * b[0] + a[1] * b[1]).clamp(-1.0, 1.0).acos();
            if turn > 1e-4 {
                assert!(la.min(lb) / turn >= 180.0, "turnout curvature too tight");
            }
        }
    }
}
