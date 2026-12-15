//! Same-bank riverfront / estuary wharf fallback when no same-bank ocean coastline is reachable.

use super::build_city_site_context_args::SiteBuild;
use super::get_world_water_index::{HarborWaterfront, LocalRiverRun};
use crate::gen::city::geom_helpers::Pt;
use fmg_js::math;

impl SiteBuild<'_> {
    pub(crate) fn resolve_same_bank_river_wharf(&mut self) {
        let [cx0, cy0] = self.q.center;
        let mut best_poly_bank: Option<(Pt, Pt, f64)> = None;
        for poly in &self.q.local_river_polys {
            let rings = std::iter::once(&poly.outer).chain(poly.islands.iter());
            for item in rings {
                let ring = &item.ring;
                let n = ring.len();
                if n < 3 {
                    continue;
                }
                for i in 0..n {
                    let a = ring[i];
                    let b = ring[(i + 1) % n];
                    if self.is_on_box_edge(a, b) {
                        continue;
                    }
                    let dx = b[0] - a[0];
                    let dy = b[1] - a[1];
                    let l2 = dx * dx + dy * dy;
                    if l2 < 4.0 {
                        continue;
                    }
                    let u = fmg_js::max(0.0, fmg_js::min(1.0, ((cx0 - a[0]) * dx + (cy0 - a[1]) * dy) / l2));
                    let px = a[0] + u * dx;
                    let py = a[1] + u * dy;
                    let d_sq = (px - cx0) * (px - cx0) + (py - cy0) * (py - cy0);
                    if d_sq > self.shore_search_r_sq * 1.44 || !self.q.same_bank_as_center(px, py) {
                        continue;
                    }
                    if best_poly_bank.is_none_or(|b| d_sq < b.2) {
                        let l = l2.sqrt();
                        best_poly_bank = Some(([px, py], [dx / l, dy / l], d_sq));
                    }
                }
            }
        }
        if let Some((pt, [ux, uy], _)) = best_poly_bank {
            let mut water_nx = -uy;
            let mut water_ny = ux;
            let pos_wet = self.q.is_in_river(pt[0] + water_nx * 8.0, pt[1] + water_ny * 8.0, 0.0);
            let neg_wet = self.q.is_in_river(pt[0] - water_nx * 8.0, pt[1] - water_ny * 8.0, 0.0);
            if !pos_wet && neg_wet {
                water_nx = -water_nx;
                water_ny = -water_ny;
            }
            let bank_pt = [pt[0] - water_nx * 3.0, pt[1] - water_ny * 3.0];
            self.harbor_waterfront = Some(HarborWaterfront {
                is_ocean: false,
                shore_arc: vec![
                    [bank_pt[0] - ux * 80.0, bank_pt[1] - uy * 80.0],
                    bank_pt,
                    [bank_pt[0] + ux * 80.0, bank_pt[1] + uy * 80.0],
                ],
                anchor_point: bank_pt,
                water_normal: [water_nx, water_ny],
                tangent_angle_rad: math::atan2(-water_nx, water_ny),
            });
            return;
        }

        struct BestRiv<'r> {
            run: &'r LocalRiverRun,
            pt: Pt,
            ux: f64,
            uy: f64,
            d_sq: f64,
        }
        let mut best_riv: Option<BestRiv> = None;
        for run in &self.q.local_river_runs {
            for w in run.pts.windows(2) {
                let a = w[0];
                let b = w[1];
                let dx = b[0] - a[0];
                let dy = b[1] - a[1];
                let l2 = dx * dx + dy * dy;
                if l2 < 1e-4 {
                    continue;
                }
                let u = fmg_js::max(0.0, fmg_js::min(1.0, ((cx0 - a[0]) * dx + (cy0 - a[1]) * dy) / l2));
                let px = a[0] + u * dx;
                let py = a[1] + u * dy;
                let d_sq = (px - cx0) * (px - cx0) + (py - cy0) * (py - cy0);
                if best_riv.as_ref().is_none_or(|br| d_sq < br.d_sq) {
                    let l = l2.sqrt();
                    best_riv = Some(BestRiv { run, pt: [px, py], ux: dx / l, uy: dy / l, d_sq });
                }
            }
        }
        if let Some(BestRiv { run, pt, ux, uy, .. }) = best_riv {
            let mut dry_nx = -uy;
            let mut dry_ny = ux;
            if (cx0 - pt[0]) * dry_nx + (cy0 - pt[1]) * dry_ny < 0.0 {
                dry_nx = -dry_nx;
                dry_ny = -dry_ny;
            }
            let bank_x = pt[0] + dry_nx * run.half_width_m;
            let bank_y = pt[1] + dry_ny * run.half_width_m;
            let water_nx = -dry_nx;
            let water_ny = -dry_ny;
            self.harbor_waterfront = Some(HarborWaterfront {
                is_ocean: false,
                shore_arc: vec![
                    [bank_x - ux * 80.0, bank_y - uy * 80.0],
                    [bank_x, bank_y],
                    [bank_x + ux * 80.0, bank_y + uy * 80.0],
                ],
                anchor_point: [bank_x, bank_y],
                water_normal: [water_nx, water_ny],
                tangent_angle_rad: math::atan2(-water_nx, water_ny),
            });
        }
    }
}
