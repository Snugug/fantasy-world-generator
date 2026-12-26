//! The amphibious canal-ring streets.

use super::street_primitives::Spoke;
use std::f64::consts::PI;

use super::generate_street_network::StreetNetworkState;
use super::raw_street_line::angular_dist;
use crate::core::CityStreetTier;
use crate::gen::city::site_context::CitySiteContext;

impl StreetNetworkState {
    /// Emits concentric dry causeway rings, spokes, and alleys for amphibious canal-ring settlements.
    pub(crate) fn emit_canal_rings(&mut self, ctx: &CitySiteContext) {
        let profile = self.profile;
        let (allow_alley, base_radius_m, inner_ring_r, is_village, outer_ring_r, primary_axis_rad) =
            (self.allow_alley, self.base_radius_m, self.inner_ring_r, self.is_village, self.outer_ring_r, self.primary_axis_rad);
        // Dry coastal / riverine lotus rings strictly clipped to dry land
        self.add_arc_ring(ctx, inner_ring_r, 28.0, CityStreetTier::Causeway, profile.arterial_width_m, 0.02);
        let outer_fracs: &[f64] = if is_village { &[0.56] } else { &[0.42, 0.58, 0.74] };
        let mut ring_radii: Vec<f64> = vec![inner_ring_r];
        ring_radii.extend(outer_fracs.iter().map(|f| base_radius_m * f));
        for &ring_r in ring_radii.iter().skip(1) {
            self.add_arc_ring(ctx, ring_r, 30.0, CityStreetTier::Secondary, profile.secondary_width_m, 0.025);
        }
        let mut spoke_angles: Vec<f64> = self.real_gate_angles.clone();
        let target_spokes: usize = if is_village { 6 } else { 8 };
        let mut i = 0;
        while spoke_angles.len() < target_spokes && i < target_spokes * 3 {
            let cand = primary_axis_rad + (i as f64 / target_spokes as f64) * PI * 2.0;
            if !spoke_angles.iter().any(|&a| angular_dist(a, cand) < 0.45)
                && !self.transit_hub_angles.iter().any(|&a| angular_dist(a, cand) < 0.28)
            {
                spoke_angles.push(cand);
                let (tier, w) =
                    if i % 2 == 0 { (CityStreetTier::Causeway, profile.arterial_width_m) } else { (CityStreetTier::Secondary, profile.secondary_width_m) };
                self.add_spoke(
                    ctx, Spoke { angle: cand, r_start: inner_ring_r, r_end: outer_ring_r, curve_amt: 0.0 }, tier, w,
                    true,
                );
            }
            i += 1;
        }
        for &ha in &self.transit_hub_angles {
            if !spoke_angles.iter().any(|&a| angular_dist(a, ha) < 0.25) {
                spoke_angles.push(ha);
            }
        }
        spoke_angles.sort_by(f64::total_cmp);
        if allow_alley && spoke_angles.len() >= 3 {
            let alley_start_r = if ring_radii.len() >= 2 { ring_radii[1] } else { ring_radii[0] };
            let alley_end_r = ring_radii[ring_radii.len() - 1];
            for i in 0..spoke_angles.len() {
                let a0 = spoke_angles[i];
                let a1 = spoke_angles[(i + 1) % spoke_angles.len()];
                let mut gap = a1 - a0;
                if gap <= 0.0 {
                    gap += PI * 2.0;
                }
                if gap > 0.42 {
                    self.add_spoke(
                        ctx,
                        Spoke { angle: a0 + gap * 0.5, r_start: alley_start_r, r_end: alley_end_r, curve_amt: 0.0 },
                        CityStreetTier::Alley, profile.alley_width_m, true,
                    );
                }
            }
        }
    }
}
