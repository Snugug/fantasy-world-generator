//! Station-throat railway deflection (`StationThroat`), invoking `rail_bank_guard` so same-bank
//! station approaches stay strictly on dry land.

use super::get_world_water_index::HarborWaterfront;
use super::rail_bank_guard::guard_same_bank_rail_branch;
use super::site_queries::SiteQueries;
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, Pt};
use fmg_js::math;
use std::f64::consts::PI;

/// Keeps deflected city rail corridors clear of the civic plaza (`Pinsk` class) and harbor quays
/// (`Romassina` class) whenever the original rail polyline was outside those precincts.
pub(crate) fn guard_rail_plaza_and_harbor(
    q: &SiteQueries,
    branch: &mut [Pt],
    raw_pts: &[Pt],
    base_radius_m: f64,
    harbor: Option<&HarborWaterfront>,
) {
    let m = branch.len();
    if m < 3 {
        return;
    }
    let [cx, cy] = q.center;
    let plaza_r = fmg_js::max(16.0, fmg_js::min(84.0, base_radius_m * 0.16)) * 1.3 + 10.0;
    let orig_clear_plaza = raw_pts
        .windows(2)
        .all(|w| dist_point_to_segment_sq(cx, cy, w[0][0], w[0][1], w[1][0], w[1][1]) >= plaza_r * plaza_r);
    if orig_clear_plaza {
        let target_r = plaza_r + 6.0;
        for p in branch.iter_mut().take(m - 1).skip(1) {
            let d = math::hypot2(p[0] - cx, p[1] - cy);
            if d < plaza_r {
                let base_a = if d > 1e-3 { math::atan2(p[1] - cy, p[0] - cx) } else { 0.0 };
                for &da in &[0.0_f64, 0.25, -0.25, 0.55, -0.55, 0.9, -0.9, 1.4, -1.4] {
                    let a = base_a + da;
                    let cand = [cx + a.cos() * target_r, cy + a.sin() * target_r];
                    if !q.is_in_river(cand[0], cand[1], 5.0) && !q.is_in_ocean_or_lake(cand[0], cand[1]) {
                        *p = cand;
                        break;
                    }
                }
            }
        }
    }
    if let Some(hw) = harbor {
        let near_quay = |pt: Pt, r: f64| -> bool {
            let r2 = r * r;
            if (pt[0] - hw.anchor_point[0]).powi(2) + (pt[1] - hw.anchor_point[1]).powi(2) < r2 {
                return true;
            }
            hw.shore_arc
                .windows(2)
                .any(|w| dist_point_to_segment_sq(pt[0], pt[1], w[0][0], w[0][1], w[1][0], w[1][1]) < r2)
        };
        let orig_clear_quay = raw_pts.iter().all(|&p| !near_quay(p, 24.0));
        if orig_clear_quay {
            let in_x = -hw.water_normal[0];
            let in_y = -hw.water_normal[1];
            for p in branch.iter_mut().take(m - 1).skip(1) {
                if near_quay(*p, 24.0) {
                    for step in 1..=10 {
                        let d = step as f64 * 8.0;
                        let cand = [p[0] + in_x * d, p[1] + in_y * d];
                        if !near_quay(cand, 26.0)
                            && !q.is_in_river(cand[0], cand[1], 5.0)
                            && !q.is_in_ocean_or_lake(cand[0], cand[1])
                        {
                            *p = cand;
                            break;
                        }
                    }
                }
            }
        }
    }
}

/// `stationThroat`: the line bent about the rail node onto the hub and swung onto the station axis.
pub(crate) struct StationThroat {
    pub(crate) cx: f64,
    pub(crate) cy: f64,
    pub(crate) sx: f64,
    pub(crate) sy: f64,
    pub(crate) bell_r: f64,
    pub(crate) hx: f64,
    pub(crate) hy: f64,
    pub(crate) ux: f64,
    pub(crate) uy: f64,
    pub(crate) la: f64,
    pub(crate) lb: f64,
    pub(crate) lead: f64,
    pub(crate) bend: f64,
    pub(crate) reach: f64,
}

impl StationThroat {
    fn throat_side(&self, dx: f64, dy: f64) -> f64 {
        if self.la > 0.0 && self.lb > 0.0 {
            return if dx * self.ux + dy * self.uy >= 0.0 { 1.0 } else { -1.0 };
        }
        if self.la > 0.0 { 1.0 } else { -1.0 }
    }

    fn onto_axis(&self, x: f64, y: f64) -> Pt {
        let dx = x - self.hx;
        let dy = y - self.hy;
        let r = math::hypot2(dx, dy);
        if r >= self.reach || r == 0.0 {
            return [x, y];
        }
        let side = self.throat_side(dx, dy);
        let ex = self.ux * side;
        let ey = self.uy * side;
        let inner = (if side > 0.0 { self.la } else { self.lb }) + self.lead;
        if r <= inner {
            return [self.hx + ex * r, self.hy + ey * r];
        }
        if r >= inner + self.bend {
            return [x, y];
        }
        let g = 0.5 * (1.0 + math::cos((PI * (r - inner)) / self.bend));
        let phi = math::atan2(ex * dy - ey * dx, ex * dx + ey * dy) * (1.0 - g);
        let c = math::cos(phi);
        let sn = math::sin(phi);
        [self.hx + r * (c * ex - sn * ey), self.hy + r * (c * ey + sn * ex)]
    }

    fn inside_throat(&self, p: Pt) -> bool {
        let dx = p[0] - self.hx;
        let dy = p[1] - self.hy;
        let len = if self.throat_side(dx, dy) > 0.0 { self.la } else { self.lb };
        dx * dx + dy * dy < len * len
    }

    pub(crate) fn deflect_through_throat(
        &self,
        q: &SiteQueries,
        raw_pts: &[Pt],
        base_radius_m: f64,
        harbor: Option<&HarborWaterfront>,
    ) -> Vec<Vec<Pt>> {
        let step = 24.0;
        let keep = base_radius_m * 1.25;
        let mut sub: Vec<Pt> = vec![[raw_pts[0][0], raw_pts[0][1]]];
        for w in raw_pts.windows(2) {
            let a = w[0];
            let b = w[1];
            if fmg_js::max(a[0], b[0]) < -keep
                || fmg_js::min(a[0], b[0]) > keep
                || fmg_js::max(a[1], b[1]) < -keep
                || fmg_js::min(a[1], b[1]) > keep
            {
                sub.push([b[0], b[1]]);
                continue;
            }
            let len = math::hypot2(b[0] - a[0], b[1] - a[1]);
            let n = fmg_js::max(1.0, fmg_js::min(48.0, (len / step).ceil()));
            let mut k = 1.0;
            while k <= n {
                sub.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
                k += 1.0;
            }
        }
        let mut out: Vec<Vec<Pt>> = Vec::new();
        let mut cur: Vec<Pt> = Vec::new();
        for p in sub {
            let r = math::hypot2(p[0] - self.cx, p[1] - self.cy);
            let mut x = p[0];
            let mut y = p[1];
            if r < self.bell_r {
                let w = 0.5 * (1.0 + math::cos((PI * r) / self.bell_r));
                x += w * self.sx;
                y += w * self.sy;
            }
            let pt = self.onto_axis(x, y);
            if self.inside_throat(pt) {
                if cur.len() >= 2 {
                    out.push(std::mem::take(&mut cur));
                } else {
                    cur.clear();
                }
            } else {
                cur.push(pt);
            }
        }
        if cur.len() >= 2 {
            out.push(cur);
        }
        let hub = [self.hx, self.hy];
        let guard_reach = self.reach.max(self.bell_r).max(base_radius_m * 1.15);
        out.into_iter()
            .map(|branch| {
                let mut guarded = guard_same_bank_rail_branch(q, branch, hub, guard_reach);
                guard_rail_plaza_and_harbor(q, &mut guarded, raw_pts, base_radius_m, harbor);
                guarded
            })
            .collect()
    }
}
