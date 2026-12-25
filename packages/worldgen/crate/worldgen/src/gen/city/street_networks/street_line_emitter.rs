//! Clips candidate street polylines to dry land, clears rail/hub exclusions, and emits bank-to-bank bridges.

use super::generate_street_network::StreetNetworkState;
use super::raw_street_line::RawStreetLine;
use super::street_line_walk::LineWalk;
use crate::core::CityStreetTier;
use crate::gen::city::geom_helpers::{point_in_poly, Pt};
use crate::gen::city::site_context::CitySiteContext;

/// Pending bridge crossing awaiting confirmation on bank B.
#[derive(Clone, Copy)]
pub(crate) struct BankBBridge {
    pub(crate) p_in: Pt,
    pub(crate) p_out: Pt,
    pub(crate) bank_a_len: f64,
}

/// Binary-searches the boundary between an accepted point and a rejected point.
#[inline]
pub(super) fn bisect(ok_pt: Pt, bad_pt: Pt, mut pred: impl FnMut(f64, f64) -> bool) -> Pt {
    let mut ax = ok_pt[0];
    let mut ay = ok_pt[1];
    let mut bx = bad_pt[0];
    let mut by = bad_pt[1];
    for _ in 0..6 {
        let mx = (ax + bx) * 0.5;
        let my = (ay + by) * 0.5;
        if pred(mx, my) {
            ax = mx;
            ay = my;
        } else {
            bx = mx;
            by = my;
        }
    }
    [ax, ay]
}

/// Constructs a standard non-crossing `RawStreetLine`.
pub(crate) fn raw_line(tier: CityStreetTier, pts: Vec<Pt>, width_m: f64) -> RawStreetLine {
    RawStreetLine { tier, pts, width_m, freight: None, rail_crossing: None, carries: None }
}

/// Per-call clipping and bridge-emission flags for `add_line`.
#[derive(Clone, Copy)]
pub(super) struct LineChecks {
    pub tier: CityStreetTier,
    pub width_m: f64,
    pub clip_to_city: bool,
    pub allow_station: bool,
    pub check_water: bool,
    pub check_rail: bool,
    pub allow_bridge: bool,
}

/// The limits a street line is laid under: whether it must stay on dry land and inside the city, and
/// whether it may enter the station's ground.
#[derive(Clone, Copy)]
pub(crate) struct LineLimits {
    pub(crate) check_dry: bool,
    pub(crate) clip_to_city: bool,
    pub(crate) allow_station: bool,
}

/// What the segment a point lies on is already known to be clear of: water, and the railway's ground.
#[derive(Clone, Copy)]
pub(super) struct SegmentFree {
    pub(super) water: bool,
    pub(super) rail: bool,
}

impl StreetNetworkState {
    /// Checks whether `(x, y)` lies on an allowed bank, outside any spring sanctuary, and inside
    /// `ctx.dry_envelope` when `clip_to_city` is set.
    #[inline]
    pub(super) fn alb_inside_env(&self, ctx: &CitySiteContext, clip_to_city: bool, x: f64, y: f64) -> bool {
        if !ctx.is_on_allowed_bank(x, y) {
            return false;
        }
        if let Some(sp) = ctx.spring_sanctuary {
            let sdx = x - sp.center[0];
            let sdy = y - sp.center[1];
            if sdx * sdx + sdy * sdy < sp.exclusion_radius_m * sp.exclusion_radius_m {
                return false;
            }
        }
        if !clip_to_city || ctx.dry_envelope.len() < 3 {
            return true;
        }
        let dx = x - self.cx;
        let dy = y - self.cy;
        if dx * dx + dy * dy <= self.dry_inner_r_sq {
            return true;
        }
        point_in_poly(x, y, &ctx.dry_envelope)
    }

    /// Checks whether `(x, y)` is dry, inside the allowed envelope, and clear of rail exclusions.
    pub(super) fn alb_is_point_ok(
        &self,
        ctx: &CitySiteContext,
        lc: &LineChecks,
        [x, y]: [f64; 2],
        free: SegmentFree,
    ) -> bool {
        let LineChecks { clip_to_city, tier, allow_station, .. } = *lc;
        let SegmentFree { water: seg_water_free, rail: seg_rail_free } = free;
        if !self.alb_inside_env(ctx, clip_to_city, x, y) {
            return false;
        }
        if !seg_rail_free && self.is_in_rail_eminent_domain(x, y, tier, allow_station) {
            return false;
        }
        if seg_water_free {
            return true;
        }
        // Quantize to 0.25m Int16 grid so shoreline endpoints never round across the ocean edge
        let qx = (x * 4.0).round() / 4.0;
        let qy = (y * 4.0).round() / 4.0;
        ctx.is_dry(x, y, 0.5) && (!ctx.has_ocean_or_lake_water || !ctx.is_in_ocean_or_lake(qx, qy))
    }

    /// Clips a polyline strictly to dry land and emits exact bank-snapped bridges only when an
    /// actual dry road crosses a river cleanly from dry bank A to dry bank B inside the city.
    pub(crate) fn add_line(
        &mut self,
        ctx: &CitySiteContext,
        tier: CityStreetTier,
        pts: Vec<Pt>,
        width_m: f64,
        limits: LineLimits,
    ) {
        let LineLimits { check_dry, clip_to_city, allow_station } = limits;
        use CityStreetTier as T;
        if pts.len() < 2 {
            return;
        }
        let check_water = check_dry && tier != T::Bridge && tier != T::Subterranean;
        let check_rail = (tier == T::Secondary || tier == T::Alley)
            && (!self.rail.segs.is_empty() || self.teleport_hub_pos.is_some() || self.skyport_hub_pos.is_some());
        let allow_bridge = check_water
            && ctx.has_rivers()
            && (tier == T::Arterial || tier == T::Secondary || tier == T::Causeway || tier == T::CanopyWalk);
        let has_water_hazard = check_water && (ctx.has_ocean_or_lake_water || ctx.has_rivers() || ctx.spring_sanctuary.is_some());
        if !has_water_hazard && !clip_to_city && !check_rail {
            self.raw_lines.push(raw_line(tier, pts, width_m));
            return;
        }
        let lc = LineChecks { tier, width_m, clip_to_city, allow_station, check_water, check_rail, allow_bridge };
        let mut walk = LineWalk::starting_at(pts[0]);
        for seg in 0..pts.len() - 1 {
            self.alb_walk_segment(ctx, &lc, &mut walk, seg == 0, pts[seg], pts[seg + 1]);
        }
        if walk.was_ok {
            let tail = walk.run[walk.run.len() - 1];
            if crate::math::len2(walk.prev_pt[0] - tail[0], walk.prev_pt[1] - tail[1]) >= 0.5 {
                walk.run.push(walk.prev_pt);
            }
            self.alb_finalize_run(ctx, tier, width_m, &mut walk.run, &mut walk.active_bank_b_bridge);
        }
    }
}
