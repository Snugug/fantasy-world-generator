//! Dry civic center resolution prior to bank-topology partitioning and shore scanning.

use super::bank_topology::build_bank_mask_grid;
use super::build_city_site_context_args::SiteBuild;
use super::inland_center::InlandCenterSearch;
use super::scan_shore_rings::or_one;
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, Pt};

impl SiteBuild<'_> {
    /// Resolves `self.q.center` strictly onto solid dry mainland BEFORE shore scanning and bank
    /// topology partitioning so harbor selection and bank connectivity use the real civic center.
    pub(crate) fn resolve_dry_center_and_banks(&mut self) {
        self.q.center = [0.0, 0.0];
        let base_r = self.base_radius_m;
        if self.q.is_in_ocean_or_lake(0.0, 0.0) || self.q.is_in_river(0.0, 0.0, 24.0) {
            // Try perpendicular shift off nearest river segment first.
            let mut best_seg: Option<(Pt, Pt, f64)> = None;
            let mut best_d_sq = f64::INFINITY;
            for run in &self.q.local_river_runs {
                for (i, w) in run.pts.windows(2).enumerate() {
                    let d_sq = dist_point_to_segment_sq(0.0, 0.0, w[0][0], w[0][1], w[1][0], w[1][1]);
                    if d_sq < best_d_sq {
                        best_d_sq = d_sq;
                        let hw = run.half_widths_m.get(i).copied().unwrap_or(run.half_width_m);
                        best_seg = Some((w[0], w[1], hw));
                    }
                }
            }
            let mut placed = false;
            if let Some((a, b, hw)) = best_seg {
                let dx = b[0] - a[0];
                let dy = b[1] - a[1];
                let l = or_one(crate::math::len2(dx, dy));
                for extra in [75.0, 125.0, 210.0, 340.0, 520.0] {
                    let shift = hw + extra;
                    for sgn in [1.0, -1.0] {
                        let cand: Pt = [(-dy / l) * shift * sgn, (dx / l) * shift * sgn];
                        if !self.q.is_in_water(cand[0], cand[1], 18.0) {
                            self.q.center = cand;
                            placed = true;
                            break;
                        }
                    }
                    if placed {
                        break;
                    }
                }
            }
            if !placed {
                // Spiral radial dry search as fallback (covers wide estuaries & coastal cells).
                'spiral: for step in 1..=18 {
                    let r = (step as f64) * f64::max(35.0, base_r * 0.08);
                    for k in 0..16 {
                        let ang = (k as f64) * std::f64::consts::TAU / 16.0;
                        let cand = [ang.cos() * r, ang.sin() * r];
                        if !self.q.is_in_water(cand[0], cand[1], 14.0) {
                            self.q.center = cand;
                            break 'spiral;
                        }
                    }
                }
            }
        }
        self.q.bank_grid = build_bank_mask_grid(&self.q, self.base_radius_m, self.max_extent_m, self.clip_bound_m);

        // Genuine `SingleBank` estuary / wide-river cities (`single_bank_estuary == true`):
        // re-center `self.q.center` inland onto `primary_bank` by `~0.42..0.52 * base_radius_m`
        // perpendicular to the waterfront normal so the civic plaza and inner ring develop intact
        // on the dry bank instead of a pizza-sliced half-circle.
        let is_single_bank = self.q.bank_grid.as_ref().is_some_and(|bg| bg.single_bank_estuary);
        if is_single_bank {
            self.recenter_single_bank_inland();
        }
    }

    /// Moves the centre of a single-bank estuary city inland onto its primary bank.
    fn recenter_single_bank_inland(&mut self) {
        let Some(ref bg) = self.q.bank_grid else { return };
        let search = InlandCenterSearch {
            q: &self.q,
            bg,
            base_r: self.base_radius_m,
            orig: self.q.center,
            max_shift_bound: self.max_extent_m * 0.65,
        };
        if let Some(cand) = search.find_center() {
            self.q.center = cand;
        }
    }
}
