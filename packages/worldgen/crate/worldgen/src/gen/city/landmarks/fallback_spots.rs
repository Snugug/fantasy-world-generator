//! Part of beside-street.ts: where a landmark goes when no street anchor takes it — a spot about
//! its ward (or the centre), a size smaller beside a street, a random spot in the town, and last
//! any dry spot on rings out from the centre.

use super::base_radius_m::LandmarkItem;
use super::beside_street::{smaller, BesideStreetLocals};
use super::place_city_landmarks_args::PlaceCityLandmarks;
use crate::gen::city::geom_helpers::{point_in_poly, Pt};
use std::f64::consts::PI;

impl<'s, 'a: 's> PlaceCityLandmarks<'s, 'a> {
    /// 28 tries swept round the ward centre (the town centre for a core landmark), widening out;
    /// the first half stay inside the ward.
    pub(super) fn spot_about_anchor(&mut self, it: &LandmarkItem<'s>, bs: &BesideStreetLocals) -> Option<Pt> {
        let ctx = self.ctx;
        let radius = it.radius;
        let anchor: Pt = if bs.is_core { ctx.center } else { it.ward_center };
        for attempt in 0..28 {
            let attempt_f = attempt as f64;
            let a = ctx.primary_axis_rad + ((attempt_f + (it.i * 5) as f64) / 28.0) * PI * 2.0 + self.rng.range(-0.12, 0.12);
            let r = bs.min_r * (if bs.is_core { 1.0 } else { 0.45 }) + (attempt_f / 28.0) * (bs.max_r - bs.min_r) * 0.75;
            let cx = anchor[0] + f64::cos(a) * r;
            let cy = anchor[1] + f64::sin(a) * r;
            if !self.clear_of_streets(it.item.kind, it.item.scale, cx, cy, it.angle, it.lm_style, it.lm_spec) {
                continue;
            }
            if ctx.is_in_water(cx, cy, radius * 0.45) || !ctx.is_inside_envelope(cx, cy) {
                continue;
            }
            if attempt < 14 && !point_in_poly(cx, cy, it.ward_ring) {
                continue;
            }
            if self.occupancy.overlaps(cx, cy, radius, 6.0) || self.is_blocked_spot(cx, cy, radius) {
                continue;
            }
            return Some([cx, cy]);
        }
        None
    }

    /// A landmark too large for the blocks there is built a size smaller (a Victorian institution
    /// fitted the block it was given) before it is sent further out.
    pub(super) fn place_a_size_smaller(&mut self, it: &mut LandmarkItem<'s>, bs: &BesideStreetLocals) {
        let mut sc_opt = smaller(it.item.scale);
        while let Some(sc) = sc_opt {
            if it.pos.is_some() {
                break;
            }
            if let Some((p, a)) = self.beside_street(it, bs, sc) {
                it.pos = Some(p);
                it.angle = a;
                it.item.scale = sc;
                self.pending[it.i].scale = sc;
            }
            sc_opt = smaller(sc);
        }
    }

    /// 20 random spots between the plaza and well inside the town's edge.
    pub(super) fn random_town_spot(&mut self, it: &LandmarkItem<'s>) -> Option<Pt> {
        let ctx = self.ctx;
        let radius = it.radius;
        for _attempt in 0..20 {
            let a = self.rng.range(0.0, PI * 2.0);
            let r = self.rng.range(self.ward_part.plaza_radius_m + 18.0, ctx.base_radius_m * 0.58);
            let cx = ctx.center[0] + f64::cos(a) * r;
            let cy = ctx.center[1] + f64::sin(a) * r;
            if !self.clear_of_streets(it.item.kind, it.item.scale, cx, cy, it.angle, it.lm_style, it.lm_spec) {
                continue;
            }
            if ctx.is_in_water(cx, cy, radius * 0.4) {
                continue;
            }
            if self.occupancy.overlaps(cx, cy, radius * 0.75, 2.0) || self.is_blocked_spot(cx, cy, radius * 0.8) {
                continue;
            }
            return Some([cx, cy]);
        }
        None
    }

    /// Last: rings out from the town's centre to its edge, any dry spot clear of the rail and of
    /// every street (a landmark never stands on a street).
    pub(super) fn ring_spot(&mut self, it: &LandmarkItem<'s>) -> Option<Pt> {
        let ctx = self.ctx;
        let radius = it.radius;
        let ring_step = f64::max(12.0, radius);
        let mut r = ring_step;
        while r <= ctx.base_radius_m {
            let n = f64::max(8.0, ((2.0 * PI * r) / ring_step).ceil());
            let mut k = 0.0;
            while k < n {
                let a = ctx.primary_axis_rad + (k / n) * PI * 2.0;
                k += 1.0;
                let cx = ctx.center[0] + f64::cos(a) * r;
                let cy = ctx.center[1] + f64::sin(a) * r;
                if !self.clear_of_streets(it.item.kind, it.item.scale, cx, cy, it.angle, it.lm_style, it.lm_spec) {
                    continue;
                }
                if ctx.is_in_water(cx, cy, radius * 0.45) || !ctx.is_inside_envelope(cx, cy) {
                    continue;
                }
                if self.is_blocked_spot(cx, cy, radius * 0.6) {
                    continue;
                }
                return Some([cx, cy]);
            }
            r += ring_step;
        }
        None
    }
}
