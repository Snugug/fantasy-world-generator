//! The verified river crossing solver: where, between a point on each bank, a bridge can
//! stand from dry abutment to dry abutment over water that is river all the way.

use super::site_queries::SiteQueries;
use crate::gen::city::geom_helpers::Pt;

impl SiteQueries {
    /// The middle of the river water met on the way from `p_in` to `p_out`, sampled every 4 m
    /// with zero margin; `None` when the way touches sea or lake, crosses under 6 m of river,
    /// or the middle is a tidal mouth or near the ocean coast.
    fn wet_midpoint(&self, p_in: Pt, p_out: Pt, chord_len: f64) -> Option<Pt> {
        let steps = ((chord_len / 4.0).ceil() as usize).clamp(4, 240);
        let mut first_wet: Option<usize> = None;
        let mut last_wet: Option<usize> = None;
        for s in 0..=steps {
            let t = s as f64 / steps as f64;
            let x = p_in[0] + (p_out[0] - p_in[0]) * t;
            let y = p_in[1] + (p_out[1] - p_in[1]) * t;
            if self.is_in_ocean_or_lake(x, y) {
                return None;
            }
            if self.is_in_river(x, y, 0.0) {
                if first_wet.is_none() {
                    first_wet = Some(s);
                }
                last_wet = Some(s);
            }
        }
        let (fw, lw) = (first_wet?, last_wet?);
        let wet_len = ((lw - fw) as f64 / steps as f64) * chord_len;
        if wet_len < 6.0 {
            return None;
        }
        let t_mid = ((fw + lw) as f64 * 0.5) / steps as f64;
        let mid: Pt = [p_in[0] + (p_out[0] - p_in[0]) * t_mid, p_in[1] + (p_out[1] - p_in[1]) * t_mid];
        if !self.is_in_river(mid[0], mid[1], 0.0) {
            return None;
        }
        if self.mouth_blend_at(mid[0], mid[1]) >= 0.35 || self.near_ocean_coast(mid[0], mid[1], 120.0) {
            return None;
        }
        Some(mid)
    }

    /// The distance from `mid` along `(ux, uy) * sgn` to the river bank (bisected to under 1 m,
    /// plus 1.5 m onto the bank); `None` if sea or lake comes first or no bank is reached.
    fn bank_distance(&self, mid: Pt, (ux, uy): (f64, f64), sgn: f64, ray_steps: usize) -> Option<f64> {
        for k in 1..=ray_steps {
            let d = k as f64 * 6.0;
            let x = mid[0] + ux * sgn * d;
            let y = mid[1] + uy * sgn * d;
            if self.is_in_ocean_or_lake(x, y) {
                return None;
            }
            if !self.is_in_river(x, y, 0.0) {
                // Bisect bank edge to < 1 m precision.
                let mut lo = (d - 6.0).max(0.0);
                let mut hi = d;
                for _ in 0..5 {
                    let m = (lo + hi) * 0.5;
                    if self.is_in_river(mid[0] + ux * sgn * m, mid[1] + uy * sgn * m, 0.0) {
                        lo = m;
                    } else {
                        hi = m;
                    }
                }
                return Some(hi + 1.5);
            }
        }
        None
    }

    /// Casts bank-to-bank rays through `mid` on 18 bearings and keeps the shortest span of
    /// 8 m to `max_span`, its ends ordered nearest `p_in` first.
    fn narrowest_bank_span(&self, mid: Pt, p_in: Pt, max_span: f64) -> Option<(Pt, Pt, f64)> {
        let max_ray = (max_span * 0.65).clamp(40.0, 220.0);
        let ray_steps = ((max_ray / 6.0).ceil() as usize).clamp(8, 44);
        let mut best: Option<(Pt, Pt, f64)> = None;
        for step_a in 0..18 {
            let ang = (step_a as f64 / 18.0) * std::f64::consts::PI;
            let ux = ang.cos();
            let uy = ang.sin();
            let (Some(dp), Some(dn)) = (self.bank_distance(mid, (ux, uy), 1.0, ray_steps), self.bank_distance(mid, (ux, uy), -1.0, ray_steps)) else {
                continue;
            };
            let span = dp + dn;
            if span < 8.0 || span > max_span {
                continue;
            }
            if best.is_none_or(|(_, _, bs)| span < bs) {
                let pa: Pt = [mid[0] + ux * dp, mid[1] + uy * dp];
                let pb: Pt = [mid[0] - ux * dn, mid[1] - uy * dn];
                let d_a_in = crate::math::len2(pa[0] - p_in[0], pa[1] - p_in[1]);
                let d_b_in = crate::math::len2(pb[0] - p_in[0], pb[1] - p_in[1]);
                if d_a_in <= d_b_in {
                    best = Some((pa, pb, span));
                } else {
                    best = Some((pb, pa, span));
                }
            }
        }
        best
    }

    /// Verify strict interior wetness (>= 45% wet + midpoint strictly wet).
    fn span_is_river_inside(&self, pa: Pt, pb: Pt, span: f64) -> bool {
        let check_n = ((span / 4.0).ceil() as usize).clamp(5, 80);
        let mut wet_cnt = 0usize;
        for s in 1..check_n {
            let t = s as f64 / check_n as f64;
            let x = pa[0] + (pb[0] - pa[0]) * t;
            let y = pa[1] + (pb[1] - pa[1]) * t;
            if self.is_in_ocean_or_lake(x, y) {
                return false;
            }
            if self.is_in_river(x, y, 0.0) {
                wet_cnt += 1;
            }
        }
        let mid_chk = [(pa[0] + pb[0]) * 0.5, (pa[1] + pb[1]) * 0.5];
        self.is_in_river(mid_chk[0], mid_chk[1], 0.0) && (wet_cnt as f64) / ((check_n - 1) as f64) >= 0.45
    }

    /// Strictly verified geometric river crossing solver:
    /// - Densely samples `(p_in, p_out)` every `4 m` with zero margin (`is_in_river(..., 0.0)`)
    /// - Requires `>= 6 m` contiguous interior river water and rejects tidal/ocean mouths
    /// - Casts perpendicular bank-to-bank rays from the wet midpoint with bisected bank edges
    /// - Verifies dry abutments, midpoint strictly wet, and `>= 45%` interior samples strictly wet.
    pub fn resolve_verified_river_crossing(&self, p_in: Pt, p_out: Pt, max_span: f64) -> Option<(Pt, Pt, f64)> {
        let chord_len = crate::math::len2(p_out[0] - p_in[0], p_out[1] - p_in[1]);
        if chord_len < 6.0 {
            return None;
        }
        let mid = self.wet_midpoint(p_in, p_out, chord_len)?;

        let (pa, pb, span) = self.narrowest_bank_span(mid, p_in, max_span)?;
        if !self.is_dry(pa[0], pa[1], 0.0) || !self.is_dry(pb[0], pb[1], 0.0) {
            return None;
        }
        if self.near_ocean_coast(pa[0], pa[1], 110.0) || self.near_ocean_coast(pb[0], pb[1], 110.0) {
            return None;
        }
        if !self.span_is_river_inside(pa, pb, span) {
            return None;
        }
        Some((pa, pb, span))
    }
}
