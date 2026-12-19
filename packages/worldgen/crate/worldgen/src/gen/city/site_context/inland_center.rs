//! Re-centring a single-bank estuary or wide-river city inland onto its primary bank, so the
//! civic plaza and inner ring develop intact on the dry bank.

use super::bank_topology::BankMaskGrid;
use super::site_queries::SiteQueries;
use crate::gen::city::geom_helpers::Pt;

/// What the search for an inland centre works from.
pub(super) struct InlandCenterSearch<'a> {
    pub q: &'a SiteQueries,
    pub bg: &'a BankMaskGrid,
    pub base_r: f64,
    /// The centre before the shift.
    pub orig: Pt,
    /// How far from the settlement origin the centre may end up.
    pub max_shift_bound: f64,
}

impl InlandCenterSearch<'_> {
    /// The point of the river runs nearest the centre, with its squared distance.
    fn nearest_river_point(&self) -> Option<(f64, Pt)> {
        let (q, orig) = (self.q, self.orig);
        let mut nearest_water: Option<(f64, Pt)> = None;
        for run in &q.local_river_runs {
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
        nearest_water
    }

    /// The summed offsets (and count) of ring samples around the centre that stand on the
    /// primary bank clear of sea, lakes and rivers.
    fn primary_bank_dry_mass(&self) -> (f64, f64, f64) {
        let (q, bg, base_r, orig) = (self.q, self.bg, self.base_r, self.orig);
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
                    && !q.is_in_ocean_or_lake(px, py)
                    && !q.is_in_river(px, py, 16.0)
                {
                    mass_x += px - orig[0];
                    mass_y += py - orig[1];
                    mass_n += 1.0;
                }
            }
        }
        (mass_x, mass_y, mass_n)
    }

    /// 1. Estimate inland direction away from the nearest river/estuary water point toward
    ///    the dry interior mass of `primary_bank` (`cid == 1`).
    fn inland_bearing(&self) -> Option<f64> {
        let orig = self.orig;
        let nearest_water = self.nearest_river_point();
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
        let (mass_x, mass_y, mass_n) = self.primary_bank_dry_mass();
        if mass_n > 0.0 {
            let ml = crate::math::len2(mass_x, mass_y);
            if ml > 1.0 {
                inland_x += (mass_x / ml) * 0.85;
                inland_y += (mass_y / ml) * 0.85;
            }
        }
        let il = crate::math::len2(inland_x, inland_y);
        if il < 1e-3 {
            return None;
        }
        Some(f64::atan2(inland_y, inland_x))
    }

    /// Whether every sample on two rings of `forb_r` about `cand` is off the forbidden bank.
    fn clear_of_forbidden_bank(&self, cand: Pt, forb_r: f64) -> bool {
        let bg = self.bg;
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
        true
    }

    /// 2. Verify candidate center stays strictly clear of the forbidden estuary bank (`cid >= 2`)
    ///    by at least `forb_r`, plus dry inner ring around `cand`.
    fn ring_clearance_ok(&self, cand: Pt, ring_r: f64, forb_r: f64) -> bool {
        let (q, bg, max_shift_bound) = (self.q, self.bg, self.max_shift_bound);
        if crate::math::len2(cand[0], cand[1]) > max_shift_bound {
            return false;
        }
        if !bg.same_component_as_center(cand[0], cand[1])
            || q.is_in_ocean_or_lake(cand[0], cand[1])
            || q.is_in_river(cand[0], cand[1], 24.0)
        {
            return false;
        }
        if forb_r > 0.0 && !self.clear_of_forbidden_bank(cand, forb_r) {
            return false;
        }
        if ring_r <= 0.0 {
            return true;
        }
        for k in 0..8 {
            let a = (k as f64) * std::f64::consts::TAU / 8.0;
            let rx = cand[0] + a.cos() * ring_r;
            let ry = cand[1] + a.sin() * ring_r;
            if !bg.same_component_as_center(rx, ry)
                || q.is_in_ocean_or_lake(rx, ry)
                || q.is_in_river(rx, ry, 8.0)
            {
                return false;
            }
        }
        true
    }

    /// The first candidate, by loosening clearance, then shift distance, then bearing off the
    /// inland direction, that passes the clearance test.
    pub(super) fn find_center(&self) -> Option<Pt> {
        let (base_r, orig) = (self.base_r, self.orig);
        let base_ang = self.inland_bearing()?;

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
                    if self.ring_clearance_ok(cand, ring_r, forb_r) {
                        return Some(cand);
                    }
                }
            }
        }
        None
    }
}
