//! The belt's spatial queries: corridor crossings, rail proximity, abutting parcels and dry ground.

use super::build_peri_urban_belt_args::PeriUrbanBelt;
use super::populate_orchard_canopies::{nearest_on_seg, RailProximityInfo};
use super::split_poly_across_segments::segs_intersect;
use crate::gen::city::cadastral_fields::polygon_stats;
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, Pt};

impl PeriUrbanBelt<'_, '_> {
    /// Every corridor segment is put to the crossing test itself: boxes that are apart do not prove
    /// that test false when all four points lie on one line to within rounding.
    pub fn segment_crosses_corridor(&self, ax: f64, ay: f64, bx: f64, by: f64) -> bool {
        for s in &self.corridor_segs {
            if segs_intersect(ax, ay, bx, by, s[0], s[1], s[2], s[3]) {
                return true;
            }
        }
        false
    }

    pub fn rail_proximity_info(&self, cx: f64, cy: f64) -> RailProximityInfo {
        if self.rail_lines.is_empty() {
            return RailProximityInfo { min_dist: f64::INFINITY, squeezed_between_two_rails: false };
        }
        let mut per_line: Vec<[f64; 3]> = Vec::new();
        let mut min_dist = f64::INFINITY;
        for segs in &self.rail_lines {
            let mut best_sq = f64::INFINITY;
            let mut bnx = 0.0;
            let mut bny = 0.0;
            for s in segs {
                let [nx, ny, d2] = nearest_on_seg(cx, cy, s[0], s[1], s[2], s[3]);
                if d2 < best_sq {
                    best_sq = d2;
                    bnx = nx;
                    bny = ny;
                }
            }
            let d = best_sq.sqrt();
            if d < min_dist {
                min_dist = d;
            }
            if d < 340.0 {
                per_line.push([bnx, bny, d]);
            }
        }
        let mut squeezed = false;
        let mut i = 0;
        while i < per_line.len() && !squeezed {
            let a = per_line[i];
            let vax = a[0] - cx;
            let vay = a[1] - cy;
            for b in &per_line[i + 1..] {
                if a[2] + b[2] >= 340.0 {
                    continue;
                }
                let vbx = b[0] - cx;
                let vby = b[1] - cy;
                let denom = f64::max(1e-4, a[2] * b[2]);
                let dot = (vax * vbx + vay * vby) / denom;
                // Opposite/bracketing directions => parcel lies squeezed inside the tight V-wedge between 2 rail lines!
                if dot < 0.30 {
                    squeezed = true;
                    break;
                }
            }
            i += 1;
        }
        RailProximityInfo { min_dist, squeezed_between_two_rails: squeezed }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn raw_polys_abut(&self, a: &[Pt], b: &[Pt], acx: f64, acy: f64, bcx: f64, bcy: f64) -> bool {
        if self.segment_crosses_corridor(acx, acy, bcx, bcy) {
            return false;
        }
        let an = a.len();
        let bn = b.len();
        for i in 0..an {
            let p0 = a[i];
            let p1 = a[(i + 1) % an];
            let mx = (p0[0] + p1[0]) * 0.5;
            let my = (p0[1] + p1[1]) * 0.5;
            for k in 0..bn {
                let q0 = b[k];
                let q1 = b[(k + 1) % bn];
                if dist_point_to_segment_sq(mx, my, q0[0], q0[1], q1[0], q1[1]) < 64.0 {
                    return true;
                }
            }
        }
        false
    }

    /// `isPolyStrictlyDry(poly, marginM = 6)`.
    pub fn is_poly_strictly_dry(&self, poly: &[Pt], margin_m: f64) -> bool {
        if poly.len() < 3 {
            return false;
        }
        let ctx = self.ctx;
        let st = polygon_stats(poly);
        if !ctx.is_dry(st.cx, st.cy, margin_m) {
            return false;
        }
        let n = poly.len();
        for i in 0..n {
            let a = poly[i];
            let b = poly[(i + 1) % n];
            if !ctx.is_dry(a[0], a[1], margin_m) {
                return false;
            }
            let mx = (a[0] + b[0]) * 0.5;
            let my = (a[1] + b[1]) * 0.5;
            if !ctx.is_dry(mx, my, margin_m) {
                return false;
            }
            if !ctx.is_dry(a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25, margin_m) {
                return false;
            }
            if !ctx.is_dry(a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75, margin_m) {
                return false;
            }
        }
        true
    }
}
