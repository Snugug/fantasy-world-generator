//! Non-orthogonal street-network pattern emitters split out of `generate_street_network.rs`.

use std::f64::consts::PI;

use super::generate_street_network::StreetNetworkState;
use super::raw_street_line::GatePoint;
use crate::core::{CityStreetTier, Prng, SettlementScaleBand};
use crate::gen::architectural_styles::StreetNetworkPattern;
use crate::gen::city::geom_helpers::Pt;
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::style_profiles::CityStyleProfile;
use fmg_js::math;

impl StreetNetworkState {
    pub(crate) fn emit_street_pattern(&mut self, ctx: &CitySiteContext, profile: &CityStyleProfile, rng: &mut Prng) {
        use CityStreetTier as T;
        use StreetNetworkPattern as P;
        let (base_radius_m, cx, cy, inner_ring_r, outer_ring_r, primary_axis_rad, ring_count, is_village, allow_alley) = (
            self.base_radius_m,
            self.cx,
            self.cy,
            self.inner_ring_r,
            self.outer_ring_r,
            self.primary_axis_rad,
            self.ring_count,
            self.is_village,
            self.allow_alley,
        );
        let scale_band = self.scale_band;
        let contour_angle_rad = self.contour_angle_rad;
        let core_outer_ring_r = self.core_outer_ring_r;
        let core_span = self.core_span;
        let center: Pt = [cx, cy];
        let pattern = self.pattern;

        if self.is_ortho_grid {
            self.step(ctx);
        } else if pattern == P::RadialBurgage || pattern == P::CulDeSacTree {
            self.outer_fracs(ctx, rng);
        } else if pattern == P::ProcessionalAxial || pattern == P::MandalaConcentric {
            let inner_sq = inner_ring_r;
            self.sq_ring(ctx, inner_sq, T::Arterial, profile.arterial_width_m);
            let m = self.match_external_approaches_to_axes(ctx, 0.72, core_outer_ring_r * 0.72);
            for k in 0..4 {
                let a = m.arm_targets[k].unwrap_or(m.nom_angles[k]);
                self.add_spoke(ctx, a, inner_sq, outer_ring_r, T::Arterial, profile.arterial_width_m, 0.0, true);
                self.gate_points.push(GatePoint {
                    pos: [cx + math::cos(a) * outer_ring_r, cy + math::sin(a) * outer_ring_r],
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
                let n_lines = fmg_js::max(1.0, fmg_js::min(6.0, ((max_sq * 0.9) / step).floor()));
                let mut k = -n_lines;
                while k <= n_lines {
                    if k != 0.0 {
                        let off = k * step;
                        if off.abs() < max_sq * 0.92 {
                            let p = vec![self.rot_pt(off, -max_sq), self.rot_pt(off, max_sq)];
                            self.add_line(ctx, T::Alley, p, profile.alley_width_m, true, true, false);
                            let p = vec![self.rot_pt(-max_sq, off), self.rot_pt(max_sq, off)];
                            self.add_line(ctx, T::Alley, p, profile.alley_width_m, true, true, false);
                        }
                    }
                    k += 1.0;
                }
            }
        } else if pattern == P::PolycentricCauseway {
            self.add_arc_ring(ctx, inner_ring_r, 20.0, T::Causeway, profile.arterial_width_m, 0.02);
            let hub_count = if is_village { 3 } else if scale_band == SettlementScaleBand::Town { 4 } else { 6 };
            let mut hubs: Vec<Pt> = Vec::with_capacity(hub_count);
            for i in 0..hub_count {
                let a = primary_axis_rad + (i as f64 / hub_count as f64) * PI * 2.0 + rng.range(-0.16, 0.16);
                let d = base_radius_m * rng.range(0.46, 0.72);
                let hp: Pt = [cx + math::cos(a) * d, cy + math::sin(a) * d];
                hubs.push(hp);
                self.add_spoke(ctx, a, inner_ring_r, d, T::Causeway, profile.arterial_width_m, 0.0, true);
            }
            for i in 0..hubs.len() {
                let next = (i + 1) % hubs.len();
                self.add_line(ctx, T::Secondary, vec![hubs[i], hubs[next]], profile.secondary_width_m, true, true, false);
            }
        } else if pattern == P::ShorelineRibbon {
            let shore_angle = match ctx.water_bearing_rad {
                Some(w) => w + PI * 0.5,
                None => primary_axis_rad,
            };
            let span = base_radius_m * 0.80;
            let ux = math::cos(shore_angle);
            let uy = math::sin(shore_angle);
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
                    let along = (sf / 4.0) * span * fmg_js::max(0.5, 1.0 - offset.abs() / (base_radius_m * 1.4));
                    let arc_bend = math::sin((sf / 4.0) * PI) * 14.0;
                    pts.push([cx + ux * along + nx * (offset + arc_bend), cy + uy * along + ny * (offset + arc_bend)]);
                }
                let (tier, w) = if r == 0.0 { (T::Arterial, profile.arterial_width_m) } else { (T::Secondary, profile.secondary_width_m) };
                self.add_line(ctx, tier, pts, w, true, true, false);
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
                    true,
                    true,
                    false,
                );
            }
        } else if pattern == P::SeasonalRingCamp {
            self.add_arc_ring(ctx, inner_ring_r, 20.0, T::Arterial, profile.arterial_width_m, 0.015);
            let rings = if is_village { 1 } else if scale_band == SettlementScaleBand::Town { 2 } else { 3 };
            for r in 1..=rings {
                self.add_arc_ring(ctx, base_radius_m * (0.34 + r as f64 * 0.14), 24.0, T::Secondary, profile.secondary_width_m, 0.015);
            }
            self.add_spoke(ctx, primary_axis_rad, inner_ring_r, outer_ring_r, T::Arterial, profile.arterial_width_m, 0.0, true);
            self.add_spoke(ctx, primary_axis_rad + PI, inner_ring_r, outer_ring_r, T::Arterial, profile.arterial_width_m, 0.0, true);
        } else if pattern == P::TerracedContour {
            let c_cos = math::cos(contour_angle_rad);
            let c_sin = math::sin(contour_angle_rad);
            let band_cnt: i32 = if is_village { 2 } else if scale_band == SettlementScaleBand::Town { 3 } else { 5 };
            self.add_arc_ring(ctx, inner_ring_r, 20.0, T::Arterial, profile.arterial_width_m, 0.02);
            for b in -band_cnt..=band_cnt {
                let off = b as f64 * profile.block_size_m * 0.9;
                let chord = fmg_js::max(0.0, outer_ring_r * outer_ring_r - off * off).sqrt();
                if chord < 32.0 {
                    continue;
                }
                let mut pts: Vec<Pt> = Vec::with_capacity(7);
                for si in -3..=3 {
                    let t = si as f64 / 3.0;
                    let along = t * chord;
                    let curve = math::sin(t * PI * 0.8) * 14.0;
                    pts.push([cx + along * c_cos - (off + curve) * c_sin, cy + along * c_sin + (off + curve) * c_cos]);
                }
                let (tier, w) = if b == 0 { (T::Arterial, profile.arterial_width_m) } else { (T::Secondary, profile.secondary_width_m) };
                self.add_line(ctx, tier, pts, w, true, true, false);
            }
            self.add_spoke(ctx, contour_angle_rad + PI * 0.5, inner_ring_r, outer_ring_r, T::Arterial, profile.arterial_width_m, 0.0, true);
            self.add_spoke(ctx, contour_angle_rad - PI * 0.5, inner_ring_r, outer_ring_r, T::Arterial, profile.arterial_width_m, 0.0, true);
        } else if pattern == P::SubterraneanArterial {
            self.add_arc_ring(ctx, inner_ring_r, 16.0, T::Arterial, profile.arterial_width_m, 0.0);
            let gate_dir = ctx.land_bearings.first().copied().unwrap_or(ctx.uphill_angle_rad + PI);
            self.add_spoke(ctx, gate_dir, inner_ring_r, outer_ring_r, T::Arterial, profile.arterial_width_m, 0.0, true);
            let delve_dir = ctx.uphill_angle_rad;
            for ang in [delve_dir, delve_dir + PI * 0.38, delve_dir - PI * 0.38] {
                self.add_line(
                    ctx,
                    T::Subterranean,
                    vec![center, [cx + math::cos(ang) * outer_ring_r, cy + math::sin(ang) * outer_ring_r]],
                    profile.arterial_width_m * 0.9,
                    false,
                    true,
                    false,
                );
            }
            self.add_arc_ring(ctx, base_radius_m * 0.45, 8.0, T::Subterranean, profile.secondary_width_m, 0.0);
        } else if pattern == P::ArborealCanopyWeb {
            let spokes = if is_village { 5.0 } else { 8.0 };
            let inner_r = fmg_js::min(85.0, base_radius_m * 0.14);
            self.add_arc_ring(ctx, inner_r, 18.0, T::CanopyWalk, profile.secondary_width_m, 0.04);
            if !ctx.road_gate_entries.is_empty()
                || ctx.transit_hubs.rail_hub_meters.is_some()
                || ctx.transit_hubs.teleport_hub_meters.is_some()
            {
                self.add_arc_ring(ctx, inner_ring_r, 24.0, T::Arterial, profile.arterial_width_m, 0.02);
            }
            let mut i = 0.0;
            while i < spokes {
                let a = primary_axis_rad + (i / spokes) * PI * 2.0;
                self.add_spoke(ctx, a, inner_r, outer_ring_r, T::CanopyWalk, profile.secondary_width_m, 0.10, true);
                i += 1.0;
            }
            let max_loops = fmg_js::min(4.0, ring_count + 1.0);
            let mut r = 1.0;
            while r <= max_loops {
                let rad = fmg_js::min(outer_ring_r, core_span * (0.28 + (r / (max_loops + 0.2)) * 0.72));
                self.add_arc_ring(ctx, rad, 22.0, T::CanopyWalk, profile.secondary_width_m * 0.9, 0.05);
                r += 1.0;
            }
        } else if pattern == P::CragBridgeNetwork {
            self.add_arc_ring(ctx, inner_ring_r, 8.0, T::Arterial, profile.arterial_width_m, 0.0);
            let peaks: usize = if is_village { 4 } else { 7 };
            let mut nodes: Vec<Pt> = Vec::with_capacity(peaks);
            for i in 0..peaks {
                let a = primary_axis_rad + (i as f64 / peaks as f64) * PI * 2.0;
                let d = base_radius_m * (0.42 + (i % 2) as f64 * 0.26);
                let start_pt: Pt = [cx + math::cos(a) * inner_ring_r, cy + math::sin(a) * inner_ring_r];
                let np: Pt = [cx + math::cos(a) * d, cy + math::sin(a) * d];
                nodes.push(np);
                self.add_line(ctx, T::Bridge, vec![start_pt, np], profile.secondary_width_m, false, true, false);
            }
            for i in 0..nodes.len() {
                let next = (i + 1) % nodes.len();
                self.add_line(ctx, T::Bridge, vec![nodes[i], nodes[next]], profile.alley_width_m * 1.3, false, true, false);
            }
        } else if pattern == P::AmphibiousCanalRings {
            self.outer_fracs_2(ctx);
        } else if pattern == P::CellularHiveVoronoi {
            self.add_arc_ring(ctx, inner_ring_r, 6.0, T::Arterial, profile.arterial_width_m, 0.0);
            let spokes = 6.0;
            let mut i = 0.0;
            while i < spokes {
                let a = (i / spokes) * PI * 2.0 + primary_axis_rad;
                self.add_spoke(ctx, a, inner_ring_r, outer_ring_r, T::Arterial, profile.arterial_width_m, 0.0, true);
                self.add_spoke(ctx, a + PI / 6.0, inner_ring_r, outer_ring_r * 0.9, T::Subterranean, profile.secondary_width_m, 0.0, true);
                i += 1.0;
            }
            let mut r = 1.0;
            while r <= ring_count {
                self.add_arc_ring(ctx, base_radius_m * (0.34 + (r / (ring_count + 0.35)) * 0.42), 6.0, T::Secondary, profile.secondary_width_m, 0.0);
                r += 1.0;
            }
        } else if pattern == P::PhyllotacticVeinSpiral {
            self.add_arc_ring(ctx, inner_ring_r, 22.0, T::Arterial, profile.arterial_width_m, 0.02);
            let arms: usize = if is_village { 5 } else { 8 };
            for i in 0..arms {
                let base_a = primary_axis_rad + (i as f64 / arms as f64) * PI * 2.0;
                let mut pts: Vec<Pt> = Vec::with_capacity(7);
                for si in 0..=6 {
                    let t = si as f64 / 6.0;
                    let a = base_a + t * 0.65;
                    let r = inner_ring_r + (outer_ring_r - inner_ring_r) * t;
                    pts.push([cx + math::cos(a) * r, cy + math::sin(a) * r]);
                }
                let (tier, w) =
                    if i % 2 == 0 { (T::Arterial, profile.arterial_width_m) } else { (T::Secondary, profile.secondary_width_m) };
                self.add_line(ctx, tier, pts, w, true, true, false);
            }
            let mut r = 1.0;
            while r <= ring_count {
                self.add_arc_ring(
                    ctx,
                    base_radius_m * (0.34 + (r / (ring_count + 0.4)) * 0.42),
                    24.0,
                    T::Secondary,
                    profile.secondary_width_m * 0.85,
                    0.03,
                );
                r += 1.0;
            }
        } else if pattern == P::GeometricGearLattice {
            self.add_arc_ring(ctx, inner_ring_r, 24.0, T::Arterial, profile.arterial_width_m, 0.0);
            let spokes: usize = 8;
            for i in 0..spokes {
                let a = primary_axis_rad + (i as f64 / spokes as f64) * PI * 2.0;
                let (tier, w) =
                    if i % 2 == 0 { (T::Arterial, profile.arterial_width_m) } else { (T::Secondary, profile.secondary_width_m) };
                self.add_spoke(ctx, a, inner_ring_r, outer_ring_r, tier, w, 0.0, true);
            }
            let mut r = 1.0;
            while r <= ring_count {
                let rad = base_radius_m * (0.34 + (r / (ring_count + 0.3)) * 0.42);
                self.add_arc_ring(ctx, rad, 24.0, T::Secondary, profile.secondary_width_m, 0.0);
                self.add_arc_ring(ctx, rad * 0.84, 16.0, T::Subterranean, profile.alley_width_m, 0.0);
                r += 1.0;
            }
        }
    }
}
