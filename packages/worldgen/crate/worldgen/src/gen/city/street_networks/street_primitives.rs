//! Core street-network geometry primitives: pattern sizing, radial spokes, arc rings, water checks, and bridge flushing.

use std::f64::consts::PI;

use super::generate_street_network::StreetNetworkState;
use super::street_line_emitter::raw_line;
use crate::core::{CityStreetTier, SettlementScaleBand};
use crate::gen::architectural_styles::StreetNetworkPattern;
use crate::gen::city::geom_helpers::Pt;
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::style_profiles::WallShape;

impl StreetNetworkState {
    /// Computes unstretched core ring radius, active street pattern, axis trig, rectangular grid
    /// extents, and urban core span.
    pub(crate) fn init_pattern_geometry(&mut self, ctx: &CitySiteContext) {
        let (cx, cy) = (self.cx, self.cy);
        let base_radius_m = self.base_radius_m;
        let outer_ring_r = self.outer_ring_r;
        let inner_ring_r = self.inner_ring_r;
        // Compute the true unstretched urban core radius from `ctx.envelope`.
        self.core_outer_ring_r = {
            let env = &ctx.envelope;
            if env.len() < 3 {
                outer_ring_r
            } else {
                let mut samples: Vec<f64> = env.iter().map(|p| crate::math::len2(p[0] - cx, p[1] - cy)).collect();
                samples.sort_by(f64::total_cmp);
                let p25 = samples.get((samples.len() as f64 * 0.25).floor() as usize).copied().unwrap_or(base_radius_m);
                let min_env = samples.first().copied().unwrap_or(p25);
                // Stay cleanly inside the unstretched town envelope without ever shrinking below innerRingR
                let capped = f64::min(f64::min(outer_ring_r, p25 * 0.88), min_env * 0.96);
                f64::max(inner_ring_r + 24.0, capped)
            }
        };
        let pattern = ctx.palimpsest.street_style_spec().street_pattern;
        self.pattern = pattern;
        self.cos_a = f64::cos(self.primary_axis_rad);
        self.sin_a = f64::sin(self.primary_axis_rad);
        self.is_ortho_grid = pattern == StreetNetworkPattern::OrthogonalGrid || pattern == StreetNetworkPattern::CardinalWardGrid;
        self.is_rect_grid = self.is_ortho_grid && self.profile.wall_shape == WallShape::Rect;
        self.rect_half_w = if self.is_rect_grid {
            self.fit_rect_extent(ctx, base_radius_m * 0.72, self.primary_axis_rad)
        } else {
            base_radius_m * 0.72
        };
        self.rect_half_h = if self.is_rect_grid {
            self.fit_rect_extent(ctx, base_radius_m * 0.64, self.primary_axis_rad + PI * 0.5)
        } else {
            base_radius_m * 0.64
        };
        self.core_span = f64::min(
            base_radius_m,
            match self.scale_band {
                SettlementScaleBand::Metropolis => 680.0,
                SettlementScaleBand::City => 540.0,
                _ => 420.0,
            },
        );
    }

    /// Emits a radial spoke from `r_start` to `r_end` along `angle`, stepping inward if needed so
    /// river-crossing spokes begin on dry ground.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn add_spoke(
        &mut self,
        ctx: &CitySiteContext,
        angle: f64,
        r_start: f64,
        r_end: f64,
        tier: CityStreetTier,
        w: f64,
        curve_amt: f64,
        clip_to_city: bool,
    ) {
        if r_end <= r_start + 8.0 {
            return;
        }
        let (cx, cy) = (self.cx, self.cy);
        let mut eff_start = r_start;
        // If innerRingR dips inside a river, step slightly inward toward dry center so the spoke
        // begins on dry ground and emits a flush bank-to-bank bridge as it crosses the river!
        if ctx.has_rivers()
            && (tier == CityStreetTier::Arterial || tier == CityStreetTier::Secondary || tier == CityStreetTier::Causeway)
        {
            let sx0 = cx + f64::cos(angle) * eff_start;
            let sy0 = cy + f64::sin(angle) * eff_start;
            if ctx.is_in_river(sx0, sy0, 0.5) && !ctx.is_in_ocean_or_lake(sx0, sy0) {
                for frac in [0.75, 0.55, 0.35, 0.15] {
                    let cand_r = f64::max(12.0, r_start * frac);
                    let tx = cx + f64::cos(angle) * cand_r;
                    let ty = cy + f64::sin(angle) * cand_r;
                    if ctx.is_dry(tx, ty, 2.0) {
                        eff_start = cand_r;
                        break;
                    }
                }
            }
        }
        let steps = if curve_amt == 0.0 { 2 } else { 6 };
        let mut pts: Vec<Pt> = Vec::with_capacity(steps + 1);
        for s in 0..=steps {
            let t = s as f64 / steps as f64;
            let r = eff_start + (r_end - eff_start) * t;
            let a = angle + f64::sin(t * PI) * curve_amt;
            pts.push([cx + f64::cos(a) * r, cy + f64::sin(a) * r]);
        }
        self.add_line(ctx, tier, pts, w, true, clip_to_city, false);
        if tier == CityStreetTier::Arterial || tier == CityStreetTier::Causeway {
            self.radial_arterial_rays.push((angle, r_end));
        }
    }

    /// Exact ray-polygon distance from `center` to a polygon along `angle`.
    pub(crate) fn ray_poly_radius_at_angle(&self, poly: &[Pt], angle: f64) -> f64 {
        if poly.len() < 3 {
            return self.base_radius_m;
        }
        let dx = f64::cos(angle);
        let dy = f64::sin(angle);
        let mut best_t = f64::INFINITY;
        let n = poly.len();
        let mut j = n - 1;
        for i in 0..n {
            let a = poly[j];
            let b = poly[i];
            j = i;
            let ex = b[0] - a[0];
            let ey = b[1] - a[1];
            let denom = dx * ey - dy * ex;
            if denom.abs() < 1e-9 {
                continue;
            }
            let rx = a[0] - self.cx;
            let ry = a[1] - self.cy;
            let t = (rx * ey - ry * ex) / denom;
            let u = (rx * dy - ry * dx) / denom;
            if t > 1e-4 && (-1e-6..=1.0 + 1e-6).contains(&u) && t < best_t {
                best_t = t;
            }
        }
        if best_t.is_finite() {
            best_t
        } else {
            self.base_radius_m
        }
    }

    /// Emits a closed ring road (optionally wobbled) scaled to the unstretched core envelope.
    pub(crate) fn add_arc_ring(&mut self, ctx: &CitySiteContext, radius: f64, segs: f64, tier: CityStreetTier, w: f64, wobble: f64) {
        // Scale radii proportionally when harbor-lobe stretching inflated outerRingR above coreOuterRingR
        let eff_radius = if self.outer_ring_r > 1.0 {
            radius * f64::min(1.0, self.core_outer_ring_r / self.outer_ring_r)
        } else {
            radius
        };
        let n = segs as usize;
        let mut pts: Vec<Pt> = Vec::with_capacity(n + 1);
        for i in 0..=n {
            let a = (i as f64 / segs) * PI * 2.0;
            let rr = eff_radius * (1.0 + if wobble > 0.0 { f64::sin(a * 3.0 + eff_radius * 0.02) * wobble } else { 0.0 });
            pts.push([self.cx + f64::cos(a) * rr, self.cy + f64::sin(a) * rr]);
        }
        // Use clipToCity=false so dry land never tears holes in a circular ring road, while
        // checkDry=true still clips cleanly at genuine ocean/lake shorelines and bridges rivers.
        self.add_line(ctx, tier, pts, w, true, false, false);
    }

    /// Emits a circular arc street between angles `a0` and `a1`.
    pub(crate) fn add_arc_segment(&mut self, ctx: &CitySiteContext, radius: f64, a0: f64, a1: f64, tier: CityStreetTier, w: f64) {
        let mut diff = a1 - a0;
        while diff < 0.0 {
            diff += PI * 2.0;
        }
        if diff < 0.08 || diff > PI * 1.5 {
            return;
        }
        let eff_radius = if self.outer_ring_r > 1.0 {
            radius * f64::min(1.0, self.core_outer_ring_r / self.outer_ring_r)
        } else {
            radius
        };
        let steps = f64::max(2.0, ((diff * eff_radius) / 60.0).ceil());
        let n = steps as usize;
        let mut pts: Vec<Pt> = Vec::with_capacity(n + 1);
        for s in 0..=n {
            let a = a0 + (diff * s as f64) / steps;
            pts.push([self.cx + f64::cos(a) * eff_radius, self.cy + f64::sin(a) * eff_radius]);
        }
        self.add_line(ctx, tier, pts, w, true, false, false);
    }

    /// Projects a world-space point into the grid's local axis frame.
    #[allow(dead_code)]
    pub(crate) fn to_local_grid(&self, p: Pt) -> Pt {
        let dx = p[0] - self.cx;
        let dy = p[1] - self.cy;
        [dx * self.cos_a + dy * self.sin_a, -dx * self.sin_a + dy * self.cos_a]
    }

    /// Caps a rectangular grid half-extent inside the envelope along `axis_angle` and its opposite.
    fn fit_rect_extent(&self, ctx: &CitySiteContext, desired: f64, axis_angle: f64) -> f64 {
        let d_pos = self.ray_poly_radius_at_angle(&ctx.envelope, axis_angle) - 16.0;
        let d_neg = self.ray_poly_radius_at_angle(&ctx.envelope, axis_angle + PI) - 16.0;
        // Also respect coreOuterRingR so harbor-lobe stretching never inflates a rectangular grid
        // past the unstretched dry town core.
        f64::max(self.inner_ring_r + 24.0, [desired, self.core_outer_ring_r * 0.92, d_pos, d_neg].iter().copied().fold(f64::INFINITY, f64::min))
    }

    /// Whether a street tier belongs to the main paved road network.
    #[inline]
    pub(crate) fn is_main_road_tier(tier: CityStreetTier) -> bool {
        tier == CityStreetTier::Arterial || tier == CityStreetTier::Causeway || tier == CityStreetTier::Bridge
    }

    /// True if interior samples of segment `a`–`b` hit ocean or lake water.
    pub(crate) fn segment_crosses_ocean_or_lake(ctx: &CitySiteContext, a: Pt, b: Pt) -> bool {
        if !ctx.has_ocean_or_lake_water {
            return false;
        }
        let len = crate::math::len2(b[0] - a[0], b[1] - a[1]);
        let steps = crate::math::clamp_nan_hi((len / 28.0).ceil(), 2.0, 18.0);
        let mut s = 1.0;
        while s < steps {
            let t = s / steps;
            if ctx.is_in_ocean_or_lake(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t) {
                return true;
            }
            s += 1.0;
        }
        false
    }

    /// True if interior samples of segment `a`–`b` cross a river channel.
    pub(crate) fn segment_crosses_river(ctx: &CitySiteContext, a: Pt, b: Pt) -> bool {
        if !ctx.has_rivers() {
            return false;
        }
        let len = crate::math::len2(b[0] - a[0], b[1] - a[1]);
        let steps = crate::math::clamp_nan_hi((len / 32.0).ceil(), 2.0, 14.0);
        let mut s = 1.0;
        while s < steps {
            let t = s / steps;
            if ctx.is_in_river(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, 0.5) {
                return true;
            }
            s += 1.0;
        }
        false
    }

    /// Appends newly emitted bridges to `raw_lines` and tracks their raw-line indices.
    pub(crate) fn flush_new_bridges(&mut self) {
        while self.emitted_bridge_count < self.emitted_bridges.len() {
            let bi = self.emitted_bridge_count;
            self.emitted_bridge_count += 1;
            let br = &self.emitted_bridges[bi];
            let line = raw_line(CityStreetTier::Bridge, br.pts.clone(), br.width_m);
            self.bridge_of_raw.insert(self.raw_lines.len(), bi);
            self.raw_lines.push(line);
        }
    }
}
