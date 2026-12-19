//! Station hub core-distance bounds and dry throat-corridor clearance helpers split out of `site_hub.rs`.

use super::build_city_site_context_args::SiteBuild;
use super::site_queries::SiteQueries;
use crate::gen::city::geom_helpers::Pt;

/// Maximum distance a rail station hub may sit from the realized dry civic center `ctx.center`
/// so recentered coastal/estuary stations never stay stranded in a stale `(0, 0)` corner.
pub(crate) fn max_hub_from_center(base_r: f64, is_through: bool) -> f64 {
    if is_through {
        f64::min(base_r * 0.60, 720.0).max(f64::min(base_r * 0.82, 240.0))
    } else {
        f64::min(base_r * 0.72, 860.0).max(f64::min(base_r * 0.85, 240.0))
    }
}

/// A station placed at `(px, py)` along `(ux, uy)`, probed against water and the civic plaza.
struct CorridorProbe<'a> {
    q: &'a SiteQueries,
    center: Pt,
    plaza_clear_r: f64,
    base_radius_m: f64,
    px: f64,
    py: f64,
    ux: f64,
    uy: f64,
    span_neg: f64,
    span_pos: f64,
    margin: f64,
    check_plaza: bool,
}

impl CorridorProbe<'_> {
    /// Whether a point is clear of sea, lake and river (by `m`) and on an allowed bank.
    fn check(&self, x: f64, y: f64, m: f64) -> bool {
        !self.q.is_in_ocean_or_lake(x, y)
            && !self.q.is_in_river(x, y, m)
            && self.q.is_on_allowed_bank(x, y)
    }

    /// Whether the point `s` metres along the axis from the station falls inside the plaza clearance.
    fn in_plaza_at(&self, s: f64) -> bool {
        crate::math::len2(self.px + self.ux * s - self.center[0], self.py + self.uy * s - self.center[1]) < self.plaza_clear_r
    }

    /// The station core and both throats, sampled every 28 m, with side samples `lateral_m`
    /// off the axis over the middle of the span.
    fn span_clear(&self, lateral_m: f64) -> bool {
        let (px, py, ux, uy, span_neg, span_pos, margin) = (self.px, self.py, self.ux, self.uy, self.span_neg, self.span_pos, self.margin);
        let nx = -uy;
        let ny = ux;
        let total = span_neg + span_pos;
        let steps = ((total / 28.0).ceil() as usize).max(4);
        for k in 0..=steps {
            let s = -span_neg + total * (k as f64 / steps as f64);
            let sx = px + ux * s;
            let sy = py + uy * s;
            if !self.check(sx, sy, margin) {
                return false;
            }
            if self.check_plaza && self.in_plaza_at(s) {
                return false;
            }
            if lateral_m > 0.0 && s >= -span_neg * 0.65 && s <= span_pos * 0.65 {
                if !self.check(sx + nx * lateral_m, sy + ny * lateral_m, margin * 0.5)
                    || !self.check(sx - nx * lateral_m, sy - ny * lateral_m, margin * 0.5)
                {
                    return false;
                }
            }
        }
        true
    }

    /// Whether the point `s` along the axis, `extra` past a throat end, is acceptable: dry
    /// (up to 80 m past) and outside the plaza.
    fn lead_point_clear(&self, s: f64, extra: f64) -> bool {
        let sx = self.px + self.ux * s;
        let sy = self.py + self.uy * s;
        if extra <= 80.0 && !self.check(sx, sy, self.margin * 0.5) {
            return false;
        }
        if self.check_plaza && self.in_plaza_at(s) {
            return false;
        }
        true
    }

    /// Ensure neither throat end aims dead-on into water or the civic plaza right past the lead.
    fn leads_clear(&self) -> bool {
        let (span_neg, span_pos) = (self.span_neg, self.span_pos);
        for extra in [40.0_f64, 80.0, 120.0] {
            if span_neg > 80.0 && !self.lead_point_clear(-(span_neg + extra), extra) {
                return false;
            }
            if span_pos > 80.0 && !self.lead_point_clear(span_pos + extra, extra) {
                return false;
            }
        }
        true
    }

    /// Whether neither throat end aims into the civic plaza farther out along the axis.
    fn far_aim_clear(&self) -> bool {
        let (span_neg, span_pos) = (self.span_neg, self.span_pos);
        let far_extras: &[f64] = if self.base_radius_m >= 1200.0 {
            &[160.0, 240.0, 340.0, 440.0]
        } else {
            &[160.0, 220.0]
        };
        for &extra in far_extras {
            if span_neg > 80.0 && self.in_plaza_at(-(span_neg + extra)) {
                return false;
            }
            if span_pos > 80.0 && self.in_plaza_at(span_pos + extra) {
                return false;
            }
        }
        true
    }
}

impl SiteBuild<'_> {
    /// Verifies that the station core plus both active throat ends and approach lead-ins along
    /// `axis` sit strictly on dry allowed land and do not aim straight into the civic plaza.
    pub(crate) fn station_corridor_dry(
        &self,
        px: f64,
        py: f64,
        axis: f64,
        span_neg: f64,
        span_pos: f64,
        margin: f64,
        lateral_m: f64,
        check_plaza: bool,
    ) -> bool {
        let probe = CorridorProbe {
            q: &self.q,
            center: self.q.center,
            plaza_clear_r: f64::max(16.0, f64::min(84.0, self.base_radius_m * 0.16)) * 1.3 + 30.0,
            base_radius_m: self.base_radius_m,
            px,
            py,
            ux: f64::cos(axis),
            uy: f64::sin(axis),
            span_neg,
            span_pos,
            margin,
            check_plaza,
        };
        probe.span_clear(lateral_m) && probe.leads_clear() && (!check_plaza || probe.far_aim_clear())
    }
}
