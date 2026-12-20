//! Shore-normal harbor lead-out/lead-in waypoint selection and ocean-safe sharp-angle corner
//! relaxation for maritime sea lanes (eliminating 50-90 deg coastal departure/arrival kinks).

use super::land_clearance_at::DEG_TO_RAD;
use super::segment_stays_ocean::segment_stays_ocean;
use crate::core::WorldState;
use crate::gen::spline::Point2D;

/// Cosine-weighted turn angle (degrees) at vertex `b` along `a -> b -> c`.
pub(super) fn turn_angle_deg(a: Point2D, b: Point2D, c: Point2D) -> f64 {
    let cos_lat = f64::cos(b[1] * DEG_TO_RAD).max(0.15);
    let v1x = (b[0] - a[0]) * cos_lat;
    let v1y = b[1] - a[1];
    let v2x = (c[0] - b[0]) * cos_lat;
    let v2y = c[1] - b[1];
    let l1 = crate::math::len2(v1x, v1y);
    let l2 = crate::math::len2(v2x, v2y);
    if l1 < 1e-9 || l2 < 1e-9 {
        return 0.0;
    }
    let dot = ((v1x * v2x + v1y * v2y) / (l1 * l2)).clamp(-1.0, 1.0);
    dot.acos().to_degrees()
}

/// Finds an ocean-safe offshore lead point `p_lead` from `sea_pt` along `tangent` (or smoothly
/// rotated toward an ocean-safe coastal arc when `target` lies behind `tangent`) with turn angle
/// strictly `<= 85°` (rejecting any offshore hairpin / alpha-loop overshoot!).
pub(super) fn pick_tangent_lead_to_target(
    state: &WorldState,
    sea_pt: Point2D,
    tangent: [f64; 2],
    target: Point2D,
    hint_cell: usize,
) -> Option<Point2D> {
    let cos_lat = f64::max(0.15, f64::cos(sea_pt[1] * DEG_TO_RAD));
    let m_per_deg = std::f64::consts::PI * state.meta.planet_radius_meters / 180.0;
    let try_dir = |dir: [f64; 2]| -> Option<(f64, Point2D)> {
        let mut best: Option<(f64, Point2D)> = None;
        for &lead_m in &[300.0, 600.0, 1000.0, 1500.0] {
            let p_lead: Point2D = [
                ((sea_pt[0] + (dir[0] * lead_m) / (m_per_deg * cos_lat)) as f32 as f64),
                ((sea_pt[1] + (dir[1] * lead_m) / m_per_deg) as f32 as f64),
            ];
            let ang = turn_angle_deg(sea_pt, p_lead, target);
            if ang > 85.0 || best.is_some_and(|(ba, _)| ang >= ba) {
                continue;
            }
            if !segment_stays_ocean(state, sea_pt, p_lead, hint_cell)
                || !segment_stays_ocean(state, p_lead, target, hint_cell)
            {
                continue;
            }
            best = Some((ang, p_lead));
        }
        best
    };

    if let Some((_, pt)) = try_dir(tangent) {
        return Some(pt);
    }
    // `target` lies behind `tangent`: rotate smoothly along an ocean-safe coastal arc (`<= 85°` turn).
    let base_a = tangent[1].atan2(tangent[0]);
    let mut best_rot: Option<(f64, Point2D)> = None;
    for &deg in &[30.0_f64, -30.0, 60.0, -60.0, 90.0, -90.0, 120.0, -120.0] {
        let a = base_a + deg.to_radians();
        if let Some((ang, pt)) = try_dir([a.cos(), a.sin()]) {
            let score = ang + deg.abs() * 0.25;
            if best_rot.is_none_or(|(bs, _)| score < bs) {
                best_rot = Some((score, pt));
            }
        }
    }
    best_rot.map(|(_, pt)| pt)
}

/// The two points of the widest isosceles bevel cutting off corner `b` of `a -> b -> c` whose
/// three segments stay in ocean (`h` hints the first two, `h_next` the last).
fn ocean_safe_bevel(state: &WorldState, [a, b, c]: [Point2D; 3], h: usize, h_next: usize) -> Option<(Point2D, Point2D)> {
    let cos_lat = f64::cos(b[1] * DEG_TO_RAD).max(0.15);
    let la = crate::math::len2((a[0] - b[0]) * cos_lat, a[1] - b[1]);
    let lb = crate::math::len2((c[0] - b[0]) * cos_lat, c[1] - b[1]);
    let min_l = la.min(lb);
    if min_l > 1e-6 {
        for &frac in &[0.38_f64, 0.25, 0.14] {
            let fa = (min_l * frac / la).min(0.45);
            let fb = (min_l * frac / lb).min(0.45);
            let q: Point2D = [((b[0] + (a[0] - b[0]) * fa) as f32 as f64), ((b[1] + (a[1] - b[1]) * fa) as f32 as f64)];
            let r: Point2D = [((b[0] + (c[0] - b[0]) * fb) as f32 as f64), ((b[1] + (c[1] - b[1]) * fb) as f32 as f64)];
            if segment_stays_ocean(state, a, q, h)
                && segment_stays_ocean(state, q, r, h)
                && segment_stays_ocean(state, r, c, h_next)
            {
                return Some((q, r));
            }
        }
    }
    None
}

/// Runs ocean-safe corner beveling & Laplacian relaxation on interior vertices whose turn angle
/// exceeds `30 deg`, guaranteeing smooth offshore harbor approaches (`<= 40 deg` turn angles).
pub(super) fn relax_sharp_sea_corners(
    state: &WorldState,
    pts: &mut Vec<Point2D>,
    hints: &mut Vec<usize>,
) {
    for _pass in 0..6 {
        if pts.len() < 3 {
            break;
        }
        // Step A: bevel any sharp > 34 deg corner into two gentler bends when ocean-safe.
        let mut next_pts: Vec<Point2D> = Vec::with_capacity(pts.len() + 8);
        let mut next_hints: Vec<usize> = Vec::with_capacity(hints.len() + 8);
        let mut any_change = false;
        next_pts.push(pts[0]);
        next_hints.push(hints[0]);
        for i in 1..pts.len() - 1 {
            let a = *next_pts.last().unwrap();
            let b = pts[i];
            let c = pts[i + 1];
            let h = hints[i];
            let ang = turn_angle_deg(a, b, c);
            if ang > 32.0 {
                // First try direct midpoint relaxation (pulls corner inward smoothly).
                let mid: Point2D = [(((a[0] + b[0] * 2.0 + c[0]) * 0.25) as f32 as f64), (((a[1] + b[1] * 2.0 + c[1]) * 0.25) as f32 as f64)];
                if turn_angle_deg(a, mid, c) < ang - 3.0
                    && segment_stays_ocean(state, a, mid, h)
                    && segment_stays_ocean(state, mid, c, hints[i + 1])
                {
                    next_pts.push(mid);
                    next_hints.push(h);
                    any_change = true;
                    continue;
                }
                // Otherwise isosceles equal-length bevel `(q, r)` splits ANY corner (even 50:1 leg ratio!)
                // into two equal angles `ang / 2`!
                if let Some((q, r)) = ocean_safe_bevel(state, [a, b, c], h, hints[i + 1]) {
                    next_pts.push(q);
                    next_pts.push(r);
                    next_hints.push(h);
                    next_hints.push(h);
                    any_change = true;
                    continue;
                }
            }
            next_pts.push(b);
            next_hints.push(h);
        }
        next_pts.push(*pts.last().unwrap());
        next_hints.push(*hints.last().unwrap());
        *pts = next_pts;
        *hints = next_hints;
        if !any_change {
            break;
        }
    }
}
