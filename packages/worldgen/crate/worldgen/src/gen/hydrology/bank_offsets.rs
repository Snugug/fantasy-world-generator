//! The raw left and right bank lines swept either side of a river centerline, before they are
//! untangled, smoothed and closed into a polygon.

use super::terrain_surface::HydroSurface;
use crate::gen::spline::Point2D;

/// The two bank lines with the mouth blend of each of their points, and the narrowest
/// half-width swept.
pub(super) struct BankOffsets {
    pub(super) left_pts: Vec<Point2D>,
    pub(super) right_pts: Vec<Point2D>,
    pub(super) left_b: Vec<f32>,
    pub(super) right_b: Vec<f32>,
    pub(super) min_w: f64,
}

/// One centerline vertex being swept: its index, half-widths to each bank, and mouth blend.
struct BankStation {
    i: usize,
    lw_raw: f64,
    rw_raw: f64,
    b: f32,
}

/// The turn of the centerline at an interior vertex: the turn angle (`> 0` = left turn), the
/// widest the inner bank may sit, the bisector normal, the mild miter factor, and the normals of
/// the segments before and after.
struct BendFrame {
    theta: f64,
    inner_cap: f64,
    bnx: f64,
    bny: f64,
    miter_mild: f64,
    n0: (f64, f64),
    n1: (f64, f64),
}

impl BankOffsets {
    /// Offsets every vertex of `pts` to both banks: square at the two ends, and at bends with
    /// a curvature-capped inner bank and a rounded outer bank.
    pub(super) fn sweep(
        surf: &HydroSurface<'_>,
        pts: &[Point2D],
        left_half_w_m: &[f64],
        right_half_w_m: &[f64],
        mouth_blends: &[f64],
    ) -> Self {
        let n = pts.len();
        let mut banks = BankOffsets {
            left_pts: Vec::with_capacity(n + 16),
            right_pts: Vec::with_capacity(n + 16),
            left_b: Vec::with_capacity(n + 16),
            right_b: Vec::with_capacity(n + 16),
            min_w: f64::INFINITY,
        };

        for i in 0..n {
            let lw_raw = left_half_w_m[i].max(3.0);
            let rw_raw = right_half_w_m[i].max(3.0);
            banks.min_w = banks.min_w.min(lw_raw).min(rw_raw);
            let b = mouth_blends.get(i).copied().unwrap_or(0.0).clamp(0.0, 1.0) as f32;
            let st = BankStation { i, lw_raw, rw_raw, b };

            if i == 0 || i == n - 1 {
                banks.push_square_end(surf, pts, &st);
                continue;
            }
            banks.push_bend(surf, pts, &st);
        }
        banks
    }

    /// Offsets an end vertex straight out along the normal of its only segment.
    fn push_square_end(&mut self, surf: &HydroSurface<'_>, pts: &[Point2D], st: &BankStation) {
        let (i, n) = (st.i, pts.len());
        let p = pts[i];
        let m_lon = surf.m_per_deg_lon(p[1]);
        let (dx, dy) = if i == 0 {
            ((pts[1][0] - p[0]) * m_lon, (pts[1][1] - p[1]) * surf.m_per_deg_lat)
        } else {
            ((p[0] - pts[n - 2][0]) * m_lon, (p[1] - pts[n - 2][1]) * surf.m_per_deg_lat)
        };
        let l = (dx * dx + dy * dy).sqrt().max(1.0);
        let nx = -dy / l;
        let ny = dx / l;
        self.left_pts.push(surf.offset_m(p, nx * st.lw_raw, ny * st.lw_raw));
        self.right_pts.push(surf.offset_m(p, -nx * st.rw_raw, -ny * st.rw_raw));
        self.left_b.push(st.b);
        self.right_b.push(st.b);
    }

    /// Offsets an interior vertex: the inner bank along the bisector, the outer bank along the
    /// bisector too, or as a two-point arc on a sharp bend.
    fn push_bend(&mut self, surf: &HydroSurface<'_>, pts: &[Point2D], st: &BankStation) {
        let p = pts[st.i];
        let (lw_raw, rw_raw, b) = (st.lw_raw, st.rw_raw, st.b);
        let BendFrame { theta, inner_cap, bnx, bny, miter_mild, n0, n1 } = bend_frame(surf, pts, st.i);
        let round_outer = theta.abs() > 0.32; // > ~18 deg bend: rounded 2-segment outer arc!

        if theta > 0.0 {
            // Left bank is INNER (capped by curvature radius), right bank is OUTER.
            let lw = (lw_raw * miter_mild).min(inner_cap);
            self.left_pts.push(surf.offset_m(p, bnx * lw, bny * lw));
            self.left_b.push(b);
            if round_outer {
                let ra = (-(n0.0 * 0.65 + bnx * 0.35), -(n0.1 * 0.65 + bny * 0.35));
                let la = crate::math::len2(ra.0, ra.1).max(1e-6);
                let rb = (-(n1.0 * 0.65 + bnx * 0.35), -(n1.1 * 0.65 + bny * 0.35));
                let lb = crate::math::len2(rb.0, rb.1).max(1e-6);
                self.right_pts.push(surf.offset_m(p, (ra.0 / la) * rw_raw, (ra.1 / la) * rw_raw));
                self.right_pts.push(surf.offset_m(p, (rb.0 / lb) * rw_raw, (rb.1 / lb) * rw_raw));
                self.right_b.push(b);
                self.right_b.push(b);
            } else {
                let rw = rw_raw * miter_mild;
                self.right_pts.push(surf.offset_m(p, -bnx * rw, -bny * rw));
                self.right_b.push(b);
            }
        } else {
            // Right bank is INNER (capped by curvature radius), left bank is OUTER.
            let rw = (rw_raw * miter_mild).min(inner_cap);
            self.right_pts.push(surf.offset_m(p, -bnx * rw, -bny * rw));
            self.right_b.push(b);
            if round_outer {
                let la_v = (n0.0 * 0.65 + bnx * 0.35, n0.1 * 0.65 + bny * 0.35);
                let la = crate::math::len2(la_v.0, la_v.1).max(1e-6);
                let lb_v = (n1.0 * 0.65 + bnx * 0.35, n1.1 * 0.65 + bny * 0.35);
                let lb = crate::math::len2(lb_v.0, lb_v.1).max(1e-6);
                self.left_pts.push(surf.offset_m(p, (la_v.0 / la) * lw_raw, (la_v.1 / la) * lw_raw));
                self.left_pts.push(surf.offset_m(p, (lb_v.0 / lb) * lw_raw, (lb_v.1 / lb) * lw_raw));
                self.left_b.push(b);
                self.left_b.push(b);
            } else {
                let lw = lw_raw * miter_mild;
                self.left_pts.push(surf.offset_m(p, bnx * lw, bny * lw));
                self.left_b.push(b);
            }
        }
    }
}

/// Measures the turn of `pts` at its interior vertex `i`.
fn bend_frame(surf: &HydroSurface<'_>, pts: &[Point2D], i: usize) -> BendFrame {
    let p = pts[i];
    let m_lon = surf.m_per_deg_lon(p[1]);
    let d0x = (p[0] - pts[i - 1][0]) * m_lon;
    let d0y = (p[1] - pts[i - 1][1]) * surf.m_per_deg_lat;
    let l0 = (d0x * d0x + d0y * d0y).sqrt().max(1.0);
    let d1x = (pts[i + 1][0] - p[0]) * m_lon;
    let d1y = (pts[i + 1][1] - p[1]) * surf.m_per_deg_lat;
    let l1 = (d1x * d1x + d1y * d1y).sqrt().max(1.0);
    let (u0x, u0y) = (d0x / l0, d0y / l0);
    let (u1x, u1y) = (d1x / l1, d1y / l1);

    let cross = u0x * u1y - u0y * u1x;
    let dot = (u0x * u1x + u0y * u1y).clamp(-1.0, 1.0);
    let theta = cross.atan2(dot); // > 0 = left turn (left bank is INNER/concave)
    let ds_avg = 0.5 * (l0 + l1);
    let r_local = if theta.abs() > 1e-4 { ds_avg / theta.abs() } else { 1e9 };
    let inner_cap = (0.82 * r_local).max(3.0);

    let sx = u0x + u1x;
    let sy = u0y + u1y;
    let sl = (sx * sx + sy * sy).sqrt();
    let (bx, by, cos_half) = if sl < 1e-4 {
        (u0x, u0y, 1.0)
    } else {
        let (bx, by) = (sx / sl, sy / sl);
        (bx, by, (bx * u0x + by * u0y).clamp(0.55, 1.0))
    };
    let (bnx, bny) = (-by, bx);
    let miter_mild = (1.0 / cos_half).min(1.15);

    let n0 = (-u0y, u0x);
    let n1 = (-u1y, u1x);
    BendFrame { theta, inner_cap, bnx, bny, miter_mild, n0, n1 }
}
