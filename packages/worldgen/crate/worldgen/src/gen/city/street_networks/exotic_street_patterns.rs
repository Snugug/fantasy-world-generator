//! The street patterns of the non-human settlements, split out of `street_network_patterns.rs`:
//! delvings, canopy webs, crag bridges, hives, vein spirals and gear lattices.

use super::street_line_emitter::LineLimits;
use super::street_primitives::Spoke;
use std::f64::consts::PI;

use super::generate_street_network::StreetNetworkState;
use super::street_network_patterns::PatternFrame;
use crate::core::CityStreetTier as T;
use crate::gen::city::geom_helpers::Pt;
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::style_profiles::CityStyleProfile;

impl StreetNetworkState {
    /// Subterranean: a gate road in, and delvings driven uphill from the centre.
    pub(super) fn emit_subterranean_arterials(&mut self, ctx: &CitySiteContext, profile: &CityStyleProfile) {
        let PatternFrame { base_radius_m, cx, cy, inner_ring_r, outer_ring_r, .. } = self.pattern_frame();
        let center: Pt = [cx, cy];
        self.add_arc_ring(ctx, inner_ring_r, 16.0, T::Arterial, profile.arterial_width_m, 0.0);
        let gate_dir = ctx.land_bearings.first().copied().unwrap_or(ctx.uphill_angle_rad + PI);
        self.add_spoke(
            ctx, Spoke { angle: gate_dir, r_start: inner_ring_r, r_end: outer_ring_r, curve_amt: 0.0 }, T::Arterial,
            profile.arterial_width_m, true,
        );
        let delve_dir = ctx.uphill_angle_rad;
        for ang in [delve_dir, delve_dir + PI * 0.38, delve_dir - PI * 0.38] {
            self.add_line(
                ctx, T::Subterranean,
                vec![center, [cx + f64::cos(ang) * outer_ring_r, cy + f64::sin(ang) * outer_ring_r]],
                profile.arterial_width_m * 0.9,
                LineLimits { check_dry: false, clip_to_city: true, allow_station: false },
            );
        }
        self.add_arc_ring(ctx, base_radius_m * 0.45, 8.0, T::Subterranean, profile.secondary_width_m, 0.0);
    }

    /// Canopy web: walkways out from a small hub, looped round.
    pub(super) fn emit_canopy_web(&mut self, ctx: &CitySiteContext, profile: &CityStyleProfile) {
        let PatternFrame { base_radius_m, inner_ring_r, outer_ring_r,
            primary_axis_rad, ring_count, is_village, core_span, .. } = self.pattern_frame();
        let spokes = if is_village { 5.0 } else { 8.0 };
        let inner_r = f64::min(85.0, base_radius_m * 0.14);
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
            self.add_spoke(
                ctx, Spoke { angle: a, r_start: inner_r, r_end: outer_ring_r, curve_amt: 0.10 }, T::CanopyWalk,
                profile.secondary_width_m, true,
            );
            i += 1.0;
        }
        let max_loops = f64::min(4.0, ring_count + 1.0);
        let mut r = 1.0;
        while r <= max_loops {
            let rad = f64::min(outer_ring_r, core_span * (0.28 + (r / (max_loops + 0.2)) * 0.72));
            self.add_arc_ring(ctx, rad, 22.0, T::CanopyWalk, profile.secondary_width_m * 0.9, 0.05);
            r += 1.0;
        }
    }

    /// Crag bridges: a bridge out to each peak, and the peaks bridged round.
    pub(super) fn emit_crag_bridges(&mut self, ctx: &CitySiteContext, profile: &CityStyleProfile) {
        let PatternFrame { base_radius_m, cx, cy, inner_ring_r, primary_axis_rad, is_village, .. } = self.pattern_frame();
        self.add_arc_ring(ctx, inner_ring_r, 8.0, T::Arterial, profile.arterial_width_m, 0.0);
        let peaks: usize = if is_village { 4 } else { 7 };
        let mut nodes: Vec<Pt> = Vec::with_capacity(peaks);
        for i in 0..peaks {
            let a = primary_axis_rad + (i as f64 / peaks as f64) * PI * 2.0;
            let d = base_radius_m * (0.42 + (i % 2) as f64 * 0.26);
            let start_pt: Pt = [cx + f64::cos(a) * inner_ring_r, cy + f64::sin(a) * inner_ring_r];
            let np: Pt = [cx + f64::cos(a) * d, cy + f64::sin(a) * d];
            nodes.push(np);
            self.add_line(ctx, T::Bridge, vec![start_pt, np], profile.secondary_width_m, LineLimits {
                check_dry: false, clip_to_city: true, allow_station: false,
            });
        }
        for i in 0..nodes.len() {
            let next = (i + 1) % nodes.len();
            self.add_line(ctx, T::Bridge, vec![nodes[i], nodes[next]], profile.alley_width_m * 1.3, LineLimits {
                check_dry: false, clip_to_city: true, allow_station: false,
            });
        }
    }

    /// Hive: six arterials with tunnels between them, and hexagonal rings.
    pub(super) fn emit_hive_cells(&mut self, ctx: &CitySiteContext, profile: &CityStyleProfile) {
        let PatternFrame { base_radius_m, inner_ring_r, outer_ring_r, primary_axis_rad, ring_count, .. } = self.pattern_frame();
        self.add_arc_ring(ctx, inner_ring_r, 6.0, T::Arterial, profile.arterial_width_m, 0.0);
        let spokes = 6.0;
        let mut i = 0.0;
        while i < spokes {
            let a = (i / spokes) * PI * 2.0 + primary_axis_rad;
            self.add_spoke(
                ctx, Spoke { angle: a, r_start: inner_ring_r, r_end: outer_ring_r, curve_amt: 0.0 }, T::Arterial,
                profile.arterial_width_m, true,
            );
            self.add_spoke(
                ctx, Spoke { angle: a + PI / 6.0, r_start: inner_ring_r, r_end: outer_ring_r * 0.9, curve_amt: 0.0 },
                T::Subterranean, profile.secondary_width_m, true,
            );
            i += 1.0;
        }
        let mut r = 1.0;
        while r <= ring_count {
            self.add_arc_ring(ctx, base_radius_m * (0.34 + (r / (ring_count + 0.35)) * 0.42), 6.0, T::Secondary, profile.secondary_width_m, 0.0);
            r += 1.0;
        }
    }

    /// Vein spiral: arms curving out from the centre, ringed.
    pub(super) fn emit_vein_spiral(&mut self, ctx: &CitySiteContext, profile: &CityStyleProfile) {
        let PatternFrame { base_radius_m, cx, cy, inner_ring_r,
            outer_ring_r, primary_axis_rad, ring_count, is_village, .. } = self.pattern_frame();
        self.add_arc_ring(ctx, inner_ring_r, 22.0, T::Arterial, profile.arterial_width_m, 0.02);
        let arms: usize = if is_village { 5 } else { 8 };
        for i in 0..arms {
            let base_a = primary_axis_rad + (i as f64 / arms as f64) * PI * 2.0;
            let mut pts: Vec<Pt> = Vec::with_capacity(7);
            for si in 0..=6 {
                let t = si as f64 / 6.0;
                let a = base_a + t * 0.65;
                let r = inner_ring_r + (outer_ring_r - inner_ring_r) * t;
                pts.push([cx + f64::cos(a) * r, cy + f64::sin(a) * r]);
            }
            let (tier, w) =
                if i % 2 == 0 { (T::Arterial, profile.arterial_width_m) } else { (T::Secondary, profile.secondary_width_m) };
            self.add_line(ctx, tier, pts, w, LineLimits { check_dry: true, clip_to_city: true, allow_station: false });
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
    }

    /// Gear lattice: eight spokes and paired rings.
    pub(super) fn emit_gear_lattice(&mut self, ctx: &CitySiteContext, profile: &CityStyleProfile) {
        let PatternFrame { base_radius_m, inner_ring_r, outer_ring_r, primary_axis_rad, ring_count, .. } = self.pattern_frame();
        self.add_arc_ring(ctx, inner_ring_r, 24.0, T::Arterial, profile.arterial_width_m, 0.0);
        let spokes: usize = 8;
        for i in 0..spokes {
            let a = primary_axis_rad + (i as f64 / spokes as f64) * PI * 2.0;
            let (tier, w) =
                if i % 2 == 0 { (T::Arterial, profile.arterial_width_m) } else { (T::Secondary, profile.secondary_width_m) };
            self.add_spoke(
                ctx, Spoke { angle: a, r_start: inner_ring_r, r_end: outer_ring_r, curve_amt: 0.0 }, tier, w, true,
            );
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
