//! Dry civic center resolution prior to bank-topology partitioning and shore scanning.

use super::bank_topology::build_bank_mask_grid;
use super::build_city_site_context_args::SiteBuild;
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

    fn recenter_single_bank_inland(&mut self) {
        let Some(ref bg) = self.q.bank_grid else { return };
        let base_r = self.base_radius_m;
        let orig = self.q.center;
        let max_shift_bound = self.max_extent_m * 0.65;

        // 1. Estimate inland direction away from the nearest river/estuary water point toward
        //    the dry interior mass of `primary_bank` (`cid == 1`).
        let mut nearest_water: Option<(f64, Pt)> = None;
        for run in &self.q.local_river_runs {
            for w in run.pts.windows(2) {
                let dx = w[1][0] - w[0][0];
                let dy = w[1][1] - w[0][1];
                let l2 = dx * dx + dy * dy;
                let u = if l2 > 1e-6 {
                    (((orig[0] - w[0][0]) * dx + (orig[1] - w[0][1]) * dy) / l2).clamp(0.0, 1.0)
                } else {
                    0.0
                };
                let px = w[0][0] + u * dx;
                let py = w[0][1] + u * dy;
                let d2 = (orig[0] - px).powi(2) + (orig[1] - py).powi(2);
                if nearest_water.is_none_or(|(bd, _)| d2 < bd) {
                    nearest_water = Some((d2, [px, py]));
                }
            }
        }
        let mut inland_x = 0.0;
        let mut inland_y = 0.0;
        if let Some((_, wp)) = nearest_water {
            let dx = orig[0] - wp[0];
            let dy = orig[1] - wp[1];
            let l = crate::math::len2(dx, dy);
            if l > 1.0 {
                inland_x += dx / l;
                inland_y += dy / l;
            }
        }
        // Blend with primary-bank dry mass centroid around `orig` so we also steer clear of ocean/lakes.
        let mut mass_x = 0.0;
        let mut mass_y = 0.0;
        let mut mass_n = 0.0;
        for step in 1..=6 {
            let rr = base_r * (step as f64 * 0.16);
            for k in 0..16 {
                let ang = (k as f64) * std::f64::consts::TAU / 16.0;
                let px = orig[0] + ang.cos() * rr;
                let py = orig[1] + ang.sin() * rr;
                if bg.same_component_as_center(px, py)
                    && !self.q.is_in_ocean_or_lake(px, py)
                    && !self.q.is_in_river(px, py, 16.0)
                {
                    mass_x += px - orig[0];
                    mass_y += py - orig[1];
                    mass_n += 1.0;
                }
            }
        }
        if mass_n > 0.0 {
            let ml = crate::math::len2(mass_x, mass_y);
            if ml > 1.0 {
                inland_x += (mass_x / ml) * 0.85;
                inland_y += (mass_y / ml) * 0.85;
            }
        }
        let il = crate::math::len2(inland_x, inland_y);
        if il < 1e-3 {
            return;
        }
        let base_ang = f64::atan2(inland_y, inland_x);

        // 2. Verify candidate center stays strictly clear of the forbidden estuary bank (`cid >= 2`)
        //    by at least `forb_r`, plus dry inner ring around `cand`.
        let ring_clearance_ok = |cand: Pt, ring_r: f64, forb_r: f64| -> bool {
            if crate::math::len2(cand[0], cand[1]) > max_shift_bound {
                return false;
            }
            if !bg.same_component_as_center(cand[0], cand[1])
                || self.q.is_in_ocean_or_lake(cand[0], cand[1])
                || self.q.is_in_river(cand[0], cand[1], 24.0)
            {
                return false;
            }
            if forb_r > 0.0 {
                for k in 0..16 {
                    let a = (k as f64) * std::f64::consts::TAU / 16.0;
                    for &frac in &[0.5_f64, 1.0] {
                        let px = cand[0] + a.cos() * forb_r * frac;
                        let py = cand[1] + a.sin() * forb_r * frac;
                        if bg.component_at(px, py) >= 2 {
                            return false;
                        }
                    }
                }
            }
            if ring_r <= 0.0 {
                return true;
            }
            for k in 0..8 {
                let a = (k as f64) * std::f64::consts::TAU / 8.0;
                let rx = cand[0] + a.cos() * ring_r;
                let ry = cand[1] + a.sin() * ring_r;
                if !bg.same_component_as_center(rx, ry)
                    || self.q.is_in_ocean_or_lake(rx, ry)
                    || self.q.is_in_river(rx, ry, 8.0)
                {
                    return false;
                }
            }
            true
        };

        let inner_ring_check = f64::min(125.0, base_r * 0.24);
        let shifts = [0.48, 0.45, 0.42, 0.52, 0.58, 0.65, 0.38, 0.32];
        let angles = [
            0.0, 0.25, -0.25, 0.52, -0.52, 0.85, -0.85, 1.25, -1.25, 1.65, -1.65, 2.15, -2.15, 2.65, -2.65,
            std::f64::consts::PI,
        ];
        for &(ring_r, forb_r) in &[
            (inner_ring_check, base_r * 0.28),
            (inner_ring_check * 0.55, base_r * 0.26),
            (0.0, base_r * 0.26),
            (inner_ring_check, 0.0),
            (0.0, 0.0),
        ] {
            for &frac in &shifts {
                let dist = base_r * frac;
                for &da in &angles {
                    let a = base_ang + da;
                    let cand = [orig[0] + a.cos() * dist, orig[1] + a.sin() * dist];
                    if ring_clearance_ok(cand, ring_r, forb_r) {
                        self.q.center = cand;
                        return;
                    }
                }
            }
        }
    }
}
