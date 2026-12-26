//! Concentric radial-burgage and cul-de-sac-tree street pattern emitter.

use super::street_primitives::Spoke;
use std::f64::consts::PI;

use super::generate_street_network::StreetNetworkState;
use super::raw_street_line::angular_dist;
use crate::core::{CityStreetTier, Prng, SettlementScaleBand};
use crate::gen::architectural_styles::StreetNetworkPattern;
use crate::gen::city::site_context::CitySiteContext;

impl StreetNetworkState {
    /// Connected radial neighborhood streets filling gaps between real Gate Avenues.
    fn add_gap_spokes(&mut self, ctx: &CitySiteContext, rng: &mut Prng, spoke_angles: &mut Vec<f64>) {
        let profile = self.profile;
        let (inner_ring_r, is_village, outer_ring_r, primary_axis_rad, scale_band) =
            (self.inner_ring_r, self.is_village, self.outer_ring_r, self.primary_axis_rad, self.scale_band);
        let target_spokes: usize = if is_village {
            5
        } else if scale_band == SettlementScaleBand::Town {
            8
        } else if scale_band == SettlementScaleBand::City {
            10
        } else {
            12
        };
        let mut i = 0;
        while spoke_angles.len() < target_spokes && i < target_spokes * 3 {
            let cand = primary_axis_rad + (i as f64 / target_spokes as f64) * PI * 2.0;
            if !spoke_angles.iter().any(|&a| angular_dist(a, cand) < 0.42)
                && !self.transit_hub_angles.iter().any(|&a| angular_dist(a, cand) < 0.28)
            {
                spoke_angles.push(cand);
                let curve = if self.pattern == StreetNetworkPattern::CulDeSacTree { rng.range(-0.06, 0.06) } else { rng.range(-0.04, 0.04) };
                self.add_spoke(
                    ctx, Spoke { angle: cand, r_start: inner_ring_r, r_end: outer_ring_r, curve_amt: curve },
                    CityStreetTier::Secondary, profile.secondary_width_m, true,
                );
            }
            i += 1;
        }
    }

    /// Connected sub-block lanes spanning strictly from ring to ring or spoke to spoke.
    fn add_sub_block_lanes(&mut self, ctx: &CitySiteContext, spoke_angles: &[f64], ring_radii: &[f64]) {
        let profile = self.profile;
        let allow_alley = self.allow_alley;
        if allow_alley && spoke_angles.len() >= 3 {
            for i in 0..spoke_angles.len() {
                let a0 = spoke_angles[i];
                let a1 = spoke_angles[(i + 1) % spoke_angles.len()];
                let mut gap = a1 - a0;
                if gap <= 0.0 {
                    gap += PI * 2.0;
                }
                if gap > 0.36 {
                    let mid_a = a0 + gap * 0.5;
                    let r_start = ring_radii[0];
                    let r_end = ring_radii[ring_radii.len() - 1];
                    self.add_spoke(
                        ctx, Spoke { angle: mid_a, r_start, r_end, curve_amt: 0.0 }, CityStreetTier::Alley,
                        profile.alley_width_m * 1.1, true,
                    );
                }
                // Mid-ring cross-block arc connectors cleanly terminating at spoke a0 and spoke a1
                for r in 0..ring_radii.len() - 1 {
                    let mid_r = (ring_radii[r] + ring_radii[r + 1]) * 0.5;
                    if gap * mid_r > profile.block_size_m * 0.75 {
                        self.add_arc_segment(ctx, mid_r, a0, a1, CityStreetTier::Alley, profile.alley_width_m);
                    }
                }
            }
        }
    }

    /// Emits concentric rings, radial spokes, and sub-block alleys for radial-burgage and cul-de-sac-tree plans.
    pub(crate) fn emit_radial_burgage(&mut self, ctx: &CitySiteContext, rng: &mut Prng) {
        let profile = self.profile;
        let (base_radius_m, inner_ring_r, is_village, scale_band) = (self.base_radius_m, self.inner_ring_r, self.is_village, self.scale_band);
        // 1. Inner Ring Boulevard encircling the civic core
        self.add_arc_ring(ctx, inner_ring_r, if is_village { 18.0 } else { 28.0 }, CityStreetTier::Arterial, profile.arterial_width_m, 0.02);
        // 2. Interior concentric rings (< 0.68 R) and radial spokes BEFORE outer perimeter ring so
        //    interior radial avenues claim river crossings inside the walls first.
        let outer_fracs: &[f64] = if is_village {
            &[0.58]
        } else if scale_band == SettlementScaleBand::Town {
            &[0.46, 0.72]
        } else {
            &[0.42, 0.60, 0.76]
        };
        let mut ring_radii: Vec<f64> = vec![inner_ring_r];
        ring_radii.extend(outer_fracs.iter().map(|f| base_radius_m * f));
        for (idx, &f) in outer_fracs.iter().enumerate() {
            if f < 0.68 {
                self.add_arc_ring(ctx, ring_radii[idx + 1], if is_village { 20.0 } else { 32.0 }, CityStreetTier::Secondary, profile.secondary_width_m, 0.025);
            }
        }
        // 3. Connected radial neighborhood streets filling gaps between real Gate Avenues
        let mut spoke_angles: Vec<f64> = self.real_gate_angles.clone();
        self.add_gap_spokes(ctx, rng, &mut spoke_angles);
        for (idx, &f) in outer_fracs.iter().enumerate() {
            if f >= 0.68 {
                self.add_arc_ring(ctx, ring_radii[idx + 1], if is_village { 20.0 } else { 32.0 }, CityStreetTier::Secondary, profile.secondary_width_m, 0.025);
            }
        }
        spoke_angles.sort_by(f64::total_cmp);
        // 4. Connected sub-block lanes spanning strictly from ring to ring or spoke to spoke
        self.add_sub_block_lanes(ctx, &spoke_angles, &ring_radii);
    }
}
