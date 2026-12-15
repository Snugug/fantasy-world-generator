//! Station hub core-distance bounds and dry throat-corridor clearance helpers split out of `site_hub.rs`.

use super::build_city_site_context_args::SiteBuild;
use fmg_js::math;

/// Maximum distance a rail station hub may sit from the realized dry civic center `ctx.center`
/// so recentered coastal/estuary stations never stay stranded in a stale `(0, 0)` corner.
pub(crate) fn max_hub_from_center(base_r: f64, is_through: bool) -> f64 {
    if is_through {
        fmg_js::min(base_r * 0.60, 720.0).max(fmg_js::min(base_r * 0.82, 240.0))
    } else {
        fmg_js::min(base_r * 0.72, 860.0).max(fmg_js::min(base_r * 0.85, 240.0))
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
        let ux = math::cos(axis);
        let uy = math::sin(axis);
        let nx = -uy;
        let ny = ux;
        let center = self.q.center;
        let plaza_clear_r = fmg_js::max(16.0, fmg_js::min(84.0, self.base_radius_m * 0.16)) * 1.3 + 30.0;
        let check = |x: f64, y: f64, m: f64| -> bool {
            !self.q.is_in_ocean_or_lake(x, y)
                && !self.q.is_in_river(x, y, m)
                && self.q.is_on_allowed_bank(x, y)
        };
        let total = span_neg + span_pos;
        let steps = ((total / 28.0).ceil() as usize).max(4);
        for k in 0..=steps {
            let s = -span_neg + total * (k as f64 / steps as f64);
            let sx = px + ux * s;
            let sy = py + uy * s;
            if !check(sx, sy, margin) {
                return false;
            }
            if check_plaza && math::hypot2(sx - center[0], sy - center[1]) < plaza_clear_r {
                return false;
            }
            if lateral_m > 0.0 && s >= -span_neg * 0.65 && s <= span_pos * 0.65 {
                if !check(sx + nx * lateral_m, sy + ny * lateral_m, margin * 0.5)
                    || !check(sx - nx * lateral_m, sy - ny * lateral_m, margin * 0.5)
                {
                    return false;
                }
            }
        }
        // Ensure neither throat end aims dead-on into water or the civic plaza right past the lead.
        for extra in [40.0_f64, 80.0, 120.0] {
            if span_neg > 80.0 {
                let s = -(span_neg + extra);
                let sx = px + ux * s;
                let sy = py + uy * s;
                if extra <= 80.0 && !check(sx, sy, margin * 0.5) {
                    return false;
                }
                if check_plaza && math::hypot2(sx - center[0], sy - center[1]) < plaza_clear_r {
                    return false;
                }
            }
            if span_pos > 80.0 {
                let s = span_pos + extra;
                let sx = px + ux * s;
                let sy = py + uy * s;
                if extra <= 80.0 && !check(sx, sy, margin * 0.5) {
                    return false;
                }
                if check_plaza && math::hypot2(sx - center[0], sy - center[1]) < plaza_clear_r {
                    return false;
                }
            }
        }
        if check_plaza {
            let far_extras: &[f64] = if self.base_radius_m >= 1200.0 {
                &[160.0, 240.0, 340.0, 440.0]
            } else {
                &[160.0, 220.0]
            };
            for &extra in far_extras {
                if span_neg > 80.0 {
                    let s = -(span_neg + extra);
                    if math::hypot2(px + ux * s - center[0], py + uy * s - center[1]) < plaza_clear_r {
                        return false;
                    }
                }
                if span_pos > 80.0 {
                    let s = span_pos + extra;
                    if math::hypot2(px + ux * s - center[0], py + uy * s - center[1]) < plaza_clear_r {
                        return false;
                    }
                }
            }
        }
        true
    }
}
