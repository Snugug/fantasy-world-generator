//! Port of packages/generator/src/city/street-networks/step.ts.

use super::generate_street_network::StreetNetworkState;
use super::raw_street_line::GatePoint;
use super::sample_adaptive_curve::sample_adaptive_curve;
use crate::core::CityStreetTier;
use crate::gen::city::geom_helpers::Pt;
use crate::gen::city::site_context::CitySiteContext;
use fmg_js::math;

impl StreetNetworkState {
    /// Part of `generateStreetNetwork`: the block at `step`, `innerSq` (orthogonal grids).
    pub(crate) fn step(&mut self, ctx: &CitySiteContext) {
        use CityStreetTier as T;
        let profile = self.profile;
        let (allow_alley, cx, cy, inner_ring_r, is_village, outer_ring_r, primary_axis_rad) =
            (self.allow_alley, self.cx, self.cy, self.inner_ring_r, self.is_village, self.outer_ring_r, self.primary_axis_rad);
        let (core_outer_ring_r, is_rect_grid, rect_half_h, rect_half_w) =
            (self.core_outer_ring_r, self.is_rect_grid, self.rect_half_h, self.rect_half_w);
        let step = profile.block_size_m;
        let inner_sq = fmg_js::min(
            inner_ring_r,
            if is_rect_grid { fmg_js::min(rect_half_w, rect_half_h) * 0.45 } else { outer_ring_r * 0.45 },
        );
        let tier_of = |k: f64| -> (CityStreetTier, f64) {
            let is_major = k.abs() % 2.0 == 0.0;
            let tier = if is_major {
                T::Secondary
            } else if allow_alley {
                T::Alley
            } else {
                T::Secondary
            };
            (tier, if is_major { profile.secondary_width_m } else { profile.alley_width_m })
        };
        if is_rect_grid {
            // Rectangular Perimeter Boulevard hugging cleanly inside rectangular city walls
            let pts = vec![
                self.rot_pt(-rect_half_w, -rect_half_h),
                self.rot_pt(rect_half_w, -rect_half_h),
                self.rot_pt(rect_half_w, rect_half_h),
                self.rot_pt(-rect_half_w, rect_half_h),
                self.rot_pt(-rect_half_w, -rect_half_h),
            ];
            self.add_line(ctx, T::Arterial, pts, profile.arterial_width_m, true, false, false);
            // Inner Civic Square Boulevard around dry central plaza
            let pts = vec![
                self.rot_pt(-inner_sq, -inner_sq),
                self.rot_pt(inner_sq, -inner_sq),
                self.rot_pt(inner_sq, inner_sq),
                self.rot_pt(-inner_sq, inner_sq),
                self.rot_pt(-inner_sq, -inner_sq),
            ];
            self.add_line(ctx, T::Arterial, pts, profile.arterial_width_m * 0.9, true, false, false);
            // Inner orthogonal cross inside civic square + adaptive outer cardinal avenues
            let pts = vec![self.rot_pt(-inner_sq, 0.0), self.rot_pt(inner_sq, 0.0)];
            self.add_line(ctx, T::Arterial, pts, profile.arterial_width_m, true, false, false);
            let pts = vec![self.rot_pt(0.0, -inner_sq), self.rot_pt(0.0, inner_sq)];
            self.add_line(ctx, T::Arterial, pts, profile.arterial_width_m, true, false, false);
            let m = self.match_external_approaches_to_axes(ctx, 0.78, fmg_js::min(rect_half_w, rect_half_h) * 0.72);
            let inner_starts: [Pt; 4] =
                [self.rot_pt(inner_sq, 0.0), self.rot_pt(0.0, inner_sq), self.rot_pt(-inner_sq, 0.0), self.rot_pt(0.0, -inner_sq)];
            for k in 0..4 {
                let nom_a = m.nom_angles[k];
                let target_a = m.arm_targets[k].unwrap_or(nom_a);
                let p3 = self.ray_to_rect_perim(target_a);
                let pts = sample_adaptive_curve(inner_starts[k], nom_a, p3, target_a, 12);
                self.add_line(ctx, T::Arterial, pts, profile.arterial_width_m, true, false, false);
                self.gate_points.push(GatePoint { pos: p3, angle_rad: target_a });
            }
            for &extra_a in &m.extra_gate_angles {
                let p3 = self.ray_to_rect_perim(extra_a);
                let lx = math::cos(extra_a - primary_axis_rad);
                let ly = math::sin(extra_a - primary_axis_rad);
                let t_in = fmg_js::min(
                    if lx.abs() > 1e-6 { inner_sq / lx.abs() } else { f64::INFINITY },
                    if ly.abs() > 1e-6 { inner_sq / ly.abs() } else { f64::INFINITY },
                );
                let p_in = self.rot_pt(lx * t_in, ly * t_in);
                self.add_line(ctx, T::Arterial, vec![p_in, p3], profile.arterial_width_m * 0.94, true, false, false);
                self.gate_points.push(GatePoint { pos: p3, angle_rad: extra_a });
            }

            let n_x = fmg_js::max(1.0, fmg_js::min(9.0, ((rect_half_w * 0.94) / step).floor()));
            let n_y = fmg_js::max(1.0, fmg_js::min(9.0, ((rect_half_h * 0.94) / step).floor()));
            let mut k = -n_x;
            while k <= n_x {
                if k != 0.0 {
                    let off = k * step;
                    let (tier, w) = tier_of(k);
                    let pts = vec![self.rot_pt(off, -rect_half_h), self.rot_pt(off, rect_half_h)];
                    self.add_line(ctx, tier, pts, w, true, false, false);
                }
                k += 1.0;
            }
            let mut k = -n_y;
            while k <= n_y {
                if k != 0.0 {
                    let off = k * step;
                    let (tier, w) = tier_of(k);
                    let pts = vec![self.rot_pt(-rect_half_w, off), self.rot_pt(rect_half_w, off)];
                    self.add_line(ctx, tier, pts, w, true, false, false);
                }
                k += 1.0;
            }
        } else {
            let half_span = core_outer_ring_r;
            // Smooth circular Perimeter Boulevard sized to the unstretched town core
            self.add_arc_ring(ctx, outer_ring_r, if is_village { 32.0 } else { 56.0 }, T::Arterial, profile.arterial_width_m, 0.0);

            // Adaptive Cardo & Decumanus.
            let m = self.match_external_approaches_to_axes(ctx, 0.84, half_span * 0.72);
            let build_arm_pts = |k: usize| -> (Vec<Pt>, Pt, f64) {
                let nom_a = m.nom_angles[k];
                let target_a = m.arm_targets[k].unwrap_or(nom_a);
                let end_pt: Pt = [cx + math::cos(target_a) * half_span, cy + math::sin(target_a) * half_span];
                (sample_adaptive_curve([cx, cy], nom_a, end_pt, target_a, 14), end_pt, target_a)
            };
            // Pair opposite arms (0↔2 primary axis, 1↔3 cross axis) into C1-continuous through-boulevards.
            for (k_a, k_b) in [(0, 2), (1, 3)] {
                let a = build_arm_pts(k_a);
                let b = build_arm_pts(k_b);
                let is_both_straight = a.0.len() == 2 && b.0.len() == 2;
                let combined: Vec<Pt> = if is_both_straight {
                    vec![a.1, b.1]
                } else {
                    let mut v: Vec<Pt> = a.0.iter().rev().copied().collect();
                    v.extend_from_slice(&b.0[1..]);
                    v
                };
                self.add_line(ctx, T::Arterial, combined, profile.arterial_width_m, true, false, false);
                self.gate_points.push(GatePoint { pos: a.1, angle_rad: a.2 });
                self.gate_points.push(GatePoint { pos: b.1, angle_rad: b.2 });
            }
            // Extra external highway gates not claimed by the 4 main arms converge into the central Forum
            for &extra_a in &m.extra_gate_angles {
                let end_pt: Pt = [cx + math::cos(extra_a) * half_span, cy + math::sin(extra_a) * half_span];
                self.add_line(ctx, T::Arterial, vec![[cx, cy], end_pt], profile.arterial_width_m * 0.94, true, false, false);
                self.gate_points.push(GatePoint { pos: end_pt, angle_rad: extra_a });
            }

            let n_lines = fmg_js::max(1.0, fmg_js::min(9.0, ((half_span * 0.94) / step).floor()));
            let mut k = -n_lines;
            while k <= n_lines {
                if k != 0.0 {
                    let off = k * step;
                    let chord = fmg_js::max(0.0, half_span * half_span - off * off).sqrt();
                    if chord >= step * 0.65 {
                        let (tier, w) = tier_of(k);
                        let pts = vec![self.rot_pt(off, -chord), self.rot_pt(off, chord)];
                        self.add_line(ctx, tier, pts, w, true, false, false);
                        let pts = vec![self.rot_pt(-chord, off), self.rot_pt(chord, off)];
                        self.add_line(ctx, tier, pts, w, true, false, false);
                    }
                }
                k += 1.0;
            }
        }
    }
}
