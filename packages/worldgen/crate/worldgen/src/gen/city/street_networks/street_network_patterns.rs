//! Non-orthogonal street-network pattern emitters split out of `generate_street_network.rs`: the pattern
//! chosen, and the axial, causeway, ribbon, ring-camp and contour patterns. The rest are in
//! `exotic_street_patterns.rs`.

use super::street_line_emitter::LineLimits;
use super::street_primitives::Spoke;
use std::f64::consts::PI;

use super::generate_street_network::StreetNetworkState;
use super::raw_street_line::GatePoint;
use crate::core::{CityStreetTier as T, Prng, SettlementScaleBand};
use crate::gen::architectural_styles::StreetNetworkPattern;
use crate::gen::city::geom_helpers::Pt;
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::style_profiles::CityStyleProfile;

/// The network's centre, radii and axes as the pattern emitters read them.
#[derive(Clone, Copy)]
pub(super) struct PatternFrame {
    pub base_radius_m: f64,
    pub cx: f64,
    pub cy: f64,
    pub inner_ring_r: f64,
    pub outer_ring_r: f64,
    pub primary_axis_rad: f64,
    pub ring_count: f64,
    pub is_village: bool,
    pub allow_alley: bool,
    pub scale_band: SettlementScaleBand,
    pub contour_angle_rad: f64,
    pub core_outer_ring_r: f64,
    pub core_span: f64,
}

impl StreetNetworkState {
    /// The frame the pattern emitters lay their streets in.
    pub(super) fn pattern_frame(&self) -> PatternFrame {
        PatternFrame {
            base_radius_m: self.base_radius_m,
            cx: self.cx,
            cy: self.cy,
            inner_ring_r: self.inner_ring_r,
            outer_ring_r: self.outer_ring_r,
            primary_axis_rad: self.primary_axis_rad,
            ring_count: self.ring_count,
            is_village: self.is_village,
            allow_alley: self.allow_alley,
            scale_band: self.scale_band,
            contour_angle_rad: self.contour_angle_rad,
            core_outer_ring_r: self.core_outer_ring_r,
            core_span: self.core_span,
        }
    }

    pub(crate) fn emit_street_pattern(&mut self, ctx: &CitySiteContext, profile: &CityStyleProfile, rng: &mut Prng) {
        use StreetNetworkPattern as P;
        let pattern = self.pattern;

        if self.is_ortho_grid {
            self.emit_orthogonal_grid(ctx);
        } else if pattern == P::RadialBurgage || pattern == P::CulDeSacTree {
            self.emit_radial_burgage(ctx, rng);
        } else if pattern == P::ProcessionalAxial || pattern == P::MandalaConcentric {
            self.emit_axial_squares(ctx, profile);
        } else if pattern == P::PolycentricCauseway {
            self.emit_polycentric_causeways(ctx, profile, rng);
        } else if pattern == P::ShorelineRibbon {
            self.emit_shoreline_ribbons(ctx, profile);
        } else if pattern == P::SeasonalRingCamp {
            self.emit_ring_camp(ctx, profile);
        } else if pattern == P::TerracedContour {
            self.emit_terraced_contours(ctx, profile);
        } else if pattern == P::SubterraneanArterial {
            self.emit_subterranean_arterials(ctx, profile);
        } else if pattern == P::ArborealCanopyWeb {
            self.emit_canopy_web(ctx, profile);
        } else if pattern == P::CragBridgeNetwork {
            self.emit_crag_bridges(ctx, profile);
        } else if pattern == P::AmphibiousCanalRings {
            self.emit_canal_rings(ctx);
        } else if pattern == P::CellularHiveVoronoi {
            self.emit_hive_cells(ctx, profile);
        } else if pattern == P::PhyllotacticVeinSpiral {
            self.emit_vein_spiral(ctx, profile);
        } else if pattern == P::GeometricGearLattice {
            self.emit_gear_lattice(ctx, profile);
        }
    }

    /// Processional / mandala: nested squares on the axes, an arterial out each side, and alleys gridding the core.
    pub(super) fn emit_axial_squares(&mut self, ctx: &CitySiteContext, profile: &CityStyleProfile) {
        let PatternFrame { base_radius_m, cx, cy, inner_ring_r,
            outer_ring_r, ring_count, allow_alley, core_outer_ring_r, .. } = self.pattern_frame();
        let inner_sq = inner_ring_r;
        self.sq_ring(ctx, inner_sq, T::Arterial, profile.arterial_width_m);
        let m = self.match_external_approaches_to_axes(ctx, 0.72, core_outer_ring_r * 0.72);
        for k in 0..4 {
            let a = m.arm_targets[k].unwrap_or(m.nom_angles[k]);
            self.add_spoke(
                ctx, Spoke { angle: a, r_start: inner_sq, r_end: outer_ring_r, curve_amt: 0.0 }, T::Arterial,
                profile.arterial_width_m, true,
            );
            self.gate_points.push(GatePoint {
                pos: [cx + f64::cos(a) * outer_ring_r, cy + f64::sin(a) * outer_ring_r],
                angle_rad: a,
            });
        }
        let mut max_sq = inner_sq;
        let mut r = 1.0;
        while r <= ring_count {
            let rad = base_radius_m * (0.32 + (r / (ring_count + 0.35)) * 0.46);
            max_sq = rad;
            self.sq_ring(ctx, rad, T::Secondary, profile.secondary_width_m);
            r += 1.0;
        }
        if allow_alley {
            let step = profile.block_size_m;
            let n_lines = crate::math::clamp_nan_hi(((max_sq * 0.9) / step).floor(), 1.0, 6.0);
            let mut k = -n_lines;
            while k <= n_lines {
                if k != 0.0 {
                    let off = k * step;
                    if off.abs() < max_sq * 0.92 {
                        let p = vec![self.rot_pt(off, -max_sq), self.rot_pt(off, max_sq)];
                        self.add_line(ctx, T::Alley, p, profile.alley_width_m, LineLimits {
                            check_dry: true, clip_to_city: true, allow_station: false,
                        });
                        let p = vec![self.rot_pt(-max_sq, off), self.rot_pt(max_sq, off)];
                        self.add_line(ctx, T::Alley, p, profile.alley_width_m, LineLimits {
                            check_dry: true, clip_to_city: true, allow_station: false,
                        });
                    }
                }
                k += 1.0;
            }
        }
    }

    /// Polycentric: causeways out to a ring of hubs, the hubs joined round.
    pub(super) fn emit_polycentric_causeways(&mut self, ctx: &CitySiteContext, profile: &CityStyleProfile, rng: &mut Prng) {
        let PatternFrame { base_radius_m, cx, cy,
            inner_ring_r, primary_axis_rad, is_village, scale_band, .. } = self.pattern_frame();
        self.add_arc_ring(ctx, inner_ring_r, 20.0, T::Causeway, profile.arterial_width_m, 0.02);
        let hub_count = if is_village { 3 } else if scale_band == SettlementScaleBand::Town { 4 } else { 6 };
        let mut hubs: Vec<Pt> = Vec::with_capacity(hub_count);
        for i in 0..hub_count {
            let a = primary_axis_rad + (i as f64 / hub_count as f64) * PI * 2.0 + rng.range(-0.16, 0.16);
            let d = base_radius_m * rng.range(0.46, 0.72);
            let hp: Pt = [cx + f64::cos(a) * d, cy + f64::sin(a) * d];
            hubs.push(hp);
            self.add_spoke(
                ctx, Spoke { angle: a, r_start: inner_ring_r, r_end: d, curve_amt: 0.0 }, T::Causeway,
                profile.arterial_width_m, true,
            );
        }
        for i in 0..hubs.len() {
            let next = (i + 1) % hubs.len();
            self.add_line(ctx, T::Secondary, vec![hubs[i], hubs[next]], profile.secondary_width_m, LineLimits {
                check_dry: true, clip_to_city: true, allow_station: false,
            });
        }
    }

    /// Shoreline: ribbons bowed along the shore, with lanes across them.
    pub(super) fn emit_shoreline_ribbons(&mut self, ctx: &CitySiteContext, profile: &CityStyleProfile) {
        let PatternFrame { base_radius_m, cx, cy, inner_ring_r,
            primary_axis_rad, ring_count, is_village, allow_alley, .. } = self.pattern_frame();
        let shore_angle = match ctx.water_bearing_rad {
            Some(w) => w + PI * 0.5,
            None => primary_axis_rad,
        };
        let span = base_radius_m * 0.80;
        let ux = f64::cos(shore_angle);
        let uy = f64::sin(shore_angle);
        let nx = -uy;
        let ny = ux;
        self.add_arc_ring(ctx, inner_ring_r, 20.0, T::Arterial, profile.arterial_width_m, 0.02);
        let ribbons = if is_village { 2.0 } else { ring_count + 1.0 };
        let mut r = 0.0;
        while r < ribbons {
            let offset = (r - 0.3) * profile.block_size_m * 0.9;
            let mut pts: Vec<Pt> = Vec::with_capacity(9);
            for si in -4..=4 {
                let sf = si as f64;
                let along = (sf / 4.0) * span * f64::max(0.5, 1.0 - offset.abs() / (base_radius_m * 1.4));
                let arc_bend = f64::sin((sf / 4.0) * PI) * 14.0;
                pts.push([cx + ux * along + nx * (offset + arc_bend), cy + uy * along + ny * (offset + arc_bend)]);
            }
            let (tier, w) = if r == 0.0 { (T::Arterial, profile.arterial_width_m) } else { (T::Secondary, profile.secondary_width_m) };
            self.add_line(ctx, tier, pts, w, LineLimits { check_dry: true, clip_to_city: true, allow_station: false });
            r += 1.0;
        }
        let max_off = (ribbons - 1.3) * profile.block_size_m * 0.9;
        let min_off = -0.3 * profile.block_size_m * 0.9;
        for si in -3..=3 {
            let along = (si as f64 / 3.5) * span * 0.72;
            self.add_line(
                ctx,
                if allow_alley { T::Alley } else { T::Secondary },
                vec![
                    [cx + ux * along + nx * min_off, cy + uy * along + ny * min_off],
                    [cx + ux * along + nx * max_off, cy + uy * along + ny * max_off],
                ],
                profile.secondary_width_m,
                LineLimits { check_dry: true, clip_to_city: true, allow_station: false },
            );
        }
    }

    /// Seasonal camp: rings about the centre and one arterial through.
    pub(super) fn emit_ring_camp(&mut self, ctx: &CitySiteContext, profile: &CityStyleProfile) {
        let PatternFrame { base_radius_m, inner_ring_r, outer_ring_r,
            primary_axis_rad, is_village, scale_band, .. } = self.pattern_frame();
        self.add_arc_ring(ctx, inner_ring_r, 20.0, T::Arterial, profile.arterial_width_m, 0.015);
        let rings = if is_village { 1 } else if scale_band == SettlementScaleBand::Town { 2 } else { 3 };
        for r in 1..=rings {
            self.add_arc_ring(ctx, base_radius_m * (0.34 + r as f64 * 0.14), 24.0, T::Secondary, profile.secondary_width_m, 0.015);
        }
        self.add_spoke(
            ctx, Spoke { angle: primary_axis_rad, r_start: inner_ring_r, r_end: outer_ring_r, curve_amt: 0.0 },
            T::Arterial, profile.arterial_width_m, true,
        );
        self.add_spoke(
            ctx, Spoke { angle: primary_axis_rad + PI, r_start: inner_ring_r, r_end: outer_ring_r, curve_amt: 0.0 },
            T::Arterial, profile.arterial_width_m, true,
        );
    }

    /// Terraced: bands along the contour, and an arterial up and down the slope.
    pub(super) fn emit_terraced_contours(&mut self, ctx: &CitySiteContext, profile: &CityStyleProfile) {
        let PatternFrame { cx, cy, inner_ring_r,
            outer_ring_r, is_village, scale_band, contour_angle_rad, .. } = self.pattern_frame();
        let c_cos = f64::cos(contour_angle_rad);
        let c_sin = f64::sin(contour_angle_rad);
        let band_cnt: i32 = if is_village { 2 } else if scale_band == SettlementScaleBand::Town { 3 } else { 5 };
        self.add_arc_ring(ctx, inner_ring_r, 20.0, T::Arterial, profile.arterial_width_m, 0.02);
        for b in -band_cnt..=band_cnt {
            let off = b as f64 * profile.block_size_m * 0.9;
            let chord = f64::max(0.0, outer_ring_r * outer_ring_r - off * off).sqrt();
            if chord < 32.0 {
                continue;
            }
            let mut pts: Vec<Pt> = Vec::with_capacity(7);
            for si in -3..=3 {
                let t = si as f64 / 3.0;
                let along = t * chord;
                let curve = f64::sin(t * PI * 0.8) * 14.0;
                pts.push([cx + along * c_cos - (off + curve) * c_sin, cy + along * c_sin + (off + curve) * c_cos]);
            }
            let (tier, w) = if b == 0 { (T::Arterial, profile.arterial_width_m) } else { (T::Secondary, profile.secondary_width_m) };
            self.add_line(ctx, tier, pts, w, LineLimits { check_dry: true, clip_to_city: true, allow_station: false });
        }
        self.add_spoke(
            ctx,
            Spoke { angle: contour_angle_rad + PI * 0.5, r_start: inner_ring_r, r_end: outer_ring_r, curve_amt: 0.0 },
            T::Arterial, profile.arterial_width_m, true,
        );
        self.add_spoke(
            ctx,
            Spoke { angle: contour_angle_rad - PI * 0.5, r_start: inner_ring_r, r_end: outer_ring_r, curve_amt: 0.0 },
            T::Arterial, profile.arterial_width_m, true,
        );
    }
}
