//! Turnouts at open-country rail junctions: a branch leaves its trunk straight along it before
//! curving away, as at a real flat junction.

use super::rail_bridge_spans::{
    apply_sanitized_route_output, collect_rail_junction_vertices, quant_pt_bits, route_points, spans_to_seg_flags, BridgedLine, QuantPt,
};
use super::rail_water::{lerp, lon_scale, round_f32, Waters};
use crate::core::{Route, RouteMedium};
use crate::gen::spline::Point2D;
use rustc_hash::{FxHashMap, FxHashSet};

const MIN_KINK_DEG: f64 = 1.5;
const MAX_KINK_DEG: f64 = 42.0;

/// The unit direction and length in metres of `a -> b`, unless it is too short.
fn unit_vec_m(a: Point2D, b: Point2D, m_per_deg: f64) -> Option<([f64; 2], f64)> {
    let dx = (b[0] - a[0]) * m_per_deg * lon_scale(a[1]);
    let dy = (b[1] - a[1]) * m_per_deg;
    let len = crate::math::len2(dx, dy);
    if len < 1e-4 {
        None
    } else {
        Some(([dx / len, dy / len], len))
    }
}

/// The direction of the trunk through each junction: of the routes passing straight through it
/// (bending under 25°), the straightest.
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
        for s in route_points(route).windows(3) {
            let (prev, p, next) = (s[0], s[1], s[2]);
            let q = quant_pt_bits(p);
            if !junctions.contains(&q) {
                continue;
            }
            let (Some((vin, _)), Some((vout, _))) = (unit_vec_m(prev, p, m_per_deg), unit_vec_m(p, next, m_per_deg)) else {
                continue;
            };
            let align = vin[0] * vout[0] + vin[1] * vout[1];
            if align >= 0.906 {
                let tx = vin[0] + vout[0];
                let ty = vin[1] + vout[1];
                let tl = crate::math::len2(tx, ty);
                if tl > 1e-6 && best_axis.get(&q).is_none_or(|(ba, _)| align > *ba) {
                    best_axis.insert(q, (align, [tx / tl, ty / tl]));
                }
            }
        }
    }
    best_axis.into_iter().map(|(k, (_, v))| (k, v)).collect()
}

/// A turnout from `p0` to `p_end`: a straight switch blade (12-18 m) along `t_start`, then a
/// cubic Hermite curve joining `p_end` along `t_end`.
fn build_tangent_turnout_arc(
    p0: Point2D,
    t_start: [f64; 2],
    p_end: Point2D,
    t_end: [f64; 2],
    m_per_deg: f64,
) -> Vec<Point2D> {
    let m_lon = m_per_deg * lon_scale(p0[1]);
    let ex = (p_end[0] - p0[0]) * m_lon;
    let ey = (p_end[1] - p0[1]) * m_per_deg;
    let chord = crate::math::len2(ex, ey).max(1.0);
    let blade_m = (chord * 0.20).clamp(12.0, 18.0);
    let bx = t_start[0] * blade_m;
    let by = t_start[1] * blade_m;
    let p_blade = round_f32([p0[0] + bx / m_lon, p0[1] + by / m_per_deg]);
    let rem_x = ex - bx;
    let rem_y = ey - by;
    let rem_chord = crate::math::len2(rem_x, rem_y).max(1.0);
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
        out.push(round_f32([p0[0] + mx / m_lon, p0[1] + my / m_per_deg]));
    }
    out.push(p_end);
    out
}

/// Whether `arc` stays on dry land clear of water and bends at most 12° per point with a radius of
/// at least 150 m.
fn arc_is_dry_and_gentle(w: &Waters, arc: &[Point2D]) -> bool {
    for s in arc.windows(2) {
        for &t in &[0.33_f64, 0.67] {
            let p = lerp(s[0], s[1], t);
            if !w.dry.is_land_not_ocean_or_lake(p[0], p[1]) || w.lakes.point_in_any_lake(p[0], p[1]) || w.river_at(p, 0.0).is_some() {
                return false;
            }
        }
    }
    let m_per_deg = w.m_per_deg;
    for s in arc.windows(3) {
        if let (Some((v0, l0)), Some((v1, l1))) = (unit_vec_m(s[0], s[1], m_per_deg), unit_vec_m(s[1], s[2], m_per_deg)) {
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

/// The junction turnouts of every rail route faired: where a branch leaves a junction at a small
/// angle to the trunk, it now leaves along the trunk and curves away (radius 150 m or more).
pub(super) fn fillet_rail_junction_turnouts(routes: &mut [Route], w: &Waters) {
    let junctions = collect_rail_junction_vertices(routes);
    if junctions.is_empty() {
        return;
    }
    let trunk_axes = compute_junction_trunk_axes(routes, &junctions, w.m_per_deg);
    if trunk_axes.is_empty() {
        return;
    }
    let mut fillets = Fillets { w, junctions: &junctions, trunk_axes: &trunk_axes, cache: FxHashMap::default() };
    for route in routes.iter_mut() {
        if route.medium != RouteMedium::Rail || route.coordinates.len() < 6 {
            continue;
        }
        let raw_pts = route_points(route);
        if let Some(out) = fillets.route_with_turnouts(route, &raw_pts) {
            apply_sanitized_route_output(route, &raw_pts, &out);
        }
    }
}

/// A turnout arc and how many segments of the branch it replaces.
type Fillet = Option<(Vec<Point2D>, usize)>;

/// The junctions being faired, with the arcs made so far by (junction, first branch point), so
/// track shared by several routes gets the same arc.
struct Fillets<'f> {
    w: &'f Waters<'f>,
    junctions: &'f FxHashSet<QuantPt>,
    trunk_axes: &'f FxHashMap<QuantPt, [f64; 2]>,
    cache: FxHashMap<(QuantPt, QuantPt), Fillet>,
}

/// A route's points with its tunnel and bridge flags.
struct FlaggedRoute<'p> {
    pts: &'p [Point2D],
    tun: Vec<bool>,
    br: Vec<bool>,
}

impl Fillets<'_> {
    /// The route with turnout arcs at the junctions its branches leave, if any was put in.
    fn route_with_turnouts(&mut self, route: &Route, raw_pts: &[Point2D]) -> Option<BridgedLine> {
        let n = raw_pts.len();
        let r = FlaggedRoute {
            pts: raw_pts,
            tun: spans_to_seg_flags(n, route.tunnel_spans.as_deref().unwrap_or(&[])),
            br: spans_to_seg_flags(n, route.bridge_spans.as_deref().unwrap_or(&[])),
        };
        let mut out = BridgedLine::with_capacity(n + 24);
        let mut changed = false;
        let mut i = 0usize;
        out.line.pts.push(raw_pts[0]);
        while i + 1 < n {
            if let Some((arc, advance)) = self.fillet_at(&r, i) {
                for &ap in arc.iter().skip(1) {
                    out.line.pts.push(ap);
                    out.line.tun.push(false);
                    out.br.push(false);
                }
                let next_i = i + *advance + 1;
                if next_i < n {
                    let (last_arc, target) = (*arc.last().unwrap(), raw_pts[next_i]);
                    if (last_arc[0] - target[0]).abs() + (last_arc[1] - target[1]).abs() > 1e-6 {
                        out.line.pts.push(target);
                        out.line.tun.push(r.tun[next_i - 1]);
                        out.br.push(r.br[next_i - 1]);
                    }
                }
                changed = true;
                i = next_i;
                continue;
            }
            out.line.pts.push(raw_pts[i + 1]);
            out.line.tun.push(r.tun[i]);
            out.br.push(r.br[i]);
            i += 1;
        }
        changed.then_some(out)
    }

    /// The turnout arc for an open-air branch leaving junction `pts[i]` at a kink between 1.5° and
    /// 42° to the trunk, if one fits.
    fn fillet_at(&mut self, r: &FlaggedRoute, i: usize) -> Option<&(Vec<Point2D>, usize)> {
        if i == 0 || r.tun[i] || r.br[i] {
            return None;
        }
        let p0 = r.pts[i];
        let q0 = quant_pt_bits(p0);
        let axis = *self.trunk_axes.get(&q0)?;
        let (bdir, _) = unit_vec_m(p0, r.pts[i + 1], self.w.m_per_deg)?;
        let dot_a = bdir[0] * axis[0] + bdir[1] * axis[1];
        let t_start = if dot_a >= 0.0 { axis } else { [-axis[0], -axis[1]] };
        let ang_deg = dot_a.abs().clamp(-1.0, 1.0).acos().to_degrees();
        if !(ang_deg > MIN_KINK_DEG && ang_deg < MAX_KINK_DEG) {
            return None;
        }
        let key = (q0, quant_pt_bits(r.pts[i + 1]));
        let (w, junctions) = (self.w, self.junctions);
        self.cache.entry(key).or_insert_with(|| build_fillet(w, junctions, r, i, t_start, ang_deg)).as_ref()
    }
}

/// The turnout arc from junction `pts[i]` along `t_start` rejoining the branch about `18 m` per
/// degree of kink away, if the branch is open air that far, meets no other junction first, and
/// the arc stays dry and gentle.
fn build_fillet(w: &Waters, junctions: &FxHashSet<QuantPt>, r: &FlaggedRoute, i: usize, t_start: [f64; 2], ang_deg: f64) -> Fillet {
    let (pts, n) = (r.pts, r.pts.len());
    let want_m = (18.0 * ang_deg).clamp(75.0, 240.0);
    let mut acc = 0.0;
    let mut k = i;
    while k + 1 < n - 1 && !r.tun[k] && !r.br[k] {
        let seg_m = w.meters(pts[k], pts[k + 1]);
        if k > i && junctions.contains(&quant_pt_bits(pts[k])) {
            return None;
        }
        if acc + seg_m >= want_m {
            let frac = ((want_m - acc) / seg_m.max(1e-6)).clamp(0.05, 1.0);
            let p_end = round_f32(lerp(pts[k], pts[k + 1], frac));
            let (t_end, _) = unit_vec_m(pts[k], pts[k + 1], w.m_per_deg)?;
            let arc = build_tangent_turnout_arc(pts[i], t_start, p_end, t_end, w.m_per_deg);
            return arc_is_dry_and_gentle(w, &arc).then_some((arc, k - i));
        }
        acc += seg_m;
        k += 1;
    }
    None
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
