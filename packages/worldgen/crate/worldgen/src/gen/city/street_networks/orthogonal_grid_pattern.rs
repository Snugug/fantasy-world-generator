//! Orthogonal grid street patterns (rectangular walled grids and circular-perimeter grids) and adaptive approach curves.

use super::street_line_emitter::LineLimits;
use super::generate_street_network::StreetNetworkState;
use super::raw_street_line::{angular_dist, GatePoint};
use crate::core::CityStreetTier;
use crate::gen::city::geom_helpers::Pt;
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::style_profiles::CityStyleProfile;

/// Smooth C1 cubic Bézier leaving `p0` along `start_ang` and arriving collinearly at `p3` along `end_ang`.
fn sample_adaptive_curve(p0: Pt, start_ang: f64, p3: Pt, end_ang: f64, segs: usize) -> Vec<Pt> {
    let chord_len = crate::math::len2(p3[0] - p0[0], p3[1] - p0[1]);
    if chord_len < 4.0 || angular_dist(start_ang, end_ang) < 0.012 {
        return vec![p0, p3];
    }
    let h0 = chord_len * 0.40;
    let h3 = chord_len * 0.34;
    let p1: Pt = [p0[0] + f64::cos(start_ang) * h0, p0[1] + f64::sin(start_ang) * h0];
    let p2: Pt = [p3[0] - f64::cos(end_ang) * h3, p3[1] - f64::sin(end_ang) * h3];
    let mut pts: Vec<Pt> = Vec::with_capacity(segs + 1);
    for i in 0..=segs {
        let t = i as f64 / segs as f64;
        let u = 1.0 - t;
        let b0 = u * u * u;
        let b1 = 3.0 * u * u * t;
        let b2 = 3.0 * u * t * t;
        let b3 = t * t * t;
        pts.push([
            b0 * p0[0] + b1 * p1[0] + b2 * p2[0] + b3 * p3[0],
            b0 * p0[1] + b1 * p1[1] + b2 * p2[1] + b3 * p3[1],
        ]);
    }
    pts
}

/// The tier and width of grid avenue `k` out from the centre: even ones are secondary streets, odd ones alleys where allowed.
fn grid_avenue_tier(profile: &CityStyleProfile, allow_alley: bool, k: f64) -> (CityStreetTier, f64) {
    use CityStreetTier as T;
    let is_major = k.abs() % 2.0 == 0.0;
    let tier = if is_major {
        T::Secondary
    } else if allow_alley {
        T::Alley
    } else {
        T::Secondary
    };
    (tier, if is_major { profile.secondary_width_m } else { profile.alley_width_m })
}

impl StreetNetworkState {
    /// Intersects a ray from the center along `angle_rad` with the rectangular perimeter boulevard.
    fn ray_to_rect_perim(&self, angle_rad: f64) -> Pt {
        let lx = f64::cos(angle_rad - self.primary_axis_rad);
        let ly = f64::sin(angle_rad - self.primary_axis_rad);
        let tx = if lx.abs() > 1e-6 { self.rect_half_w / lx.abs() } else { f64::INFINITY };
        let ty = if ly.abs() > 1e-6 { self.rect_half_h / ly.abs() } else { f64::INFINITY };
        let t = f64::min(tx, ty);
        self.rot_pt(lx * t, ly * t)
    }

    /// Inner Civic Square Boulevard & Cardinal Cross Avenues of a rectangular grid, with its gates.
    fn add_rect_civic_core(&mut self, ctx: &CitySiteContext, inner_sq: f64) {
        use CityStreetTier as T;
        let profile = self.profile;
        let (rect_half_h, rect_half_w) = (self.rect_half_h, self.rect_half_w);
        // 1. Inner Civic Square Boulevard & Cardinal Cross Avenues FIRST so interior arterials
        //    propose aligned bridges cleanly inside the walls before the outer perimeter runs!
        let pts = vec![
            self.rot_pt(-inner_sq, -inner_sq),
            self.rot_pt(inner_sq, -inner_sq),
            self.rot_pt(inner_sq, inner_sq),
            self.rot_pt(-inner_sq, inner_sq),
            self.rot_pt(-inner_sq, -inner_sq),
        ];
        self.add_line(ctx, T::Arterial, pts, profile.arterial_width_m * 0.9, LineLimits {
            check_dry: true, clip_to_city: false, allow_station: false,
        });
        // Full orthogonal cardinal axes through the civic core out to the perimeter gates
        let pts = vec![self.rot_pt(-rect_half_w, 0.0), self.rot_pt(rect_half_w, 0.0)];
        self.add_line(ctx, T::Arterial, pts, profile.arterial_width_m, LineLimits {
            check_dry: true, clip_to_city: false, allow_station: false,
        });
        let pts = vec![self.rot_pt(0.0, -rect_half_h), self.rot_pt(0.0, rect_half_h)];
        self.add_line(ctx, T::Arterial, pts, profile.arterial_width_m, LineLimits {
            check_dry: true, clip_to_city: false, allow_station: false,
        });
        let outer_ends: [Pt; 4] = [
            self.rot_pt(rect_half_w, 0.0),
            self.rot_pt(0.0, rect_half_h),
            self.rot_pt(-rect_half_w, 0.0),
            self.rot_pt(0.0, -rect_half_h),
        ];
        let p = self.primary_axis_rad;
        let nom_angles: [f64; 4] = [p, p + std::f64::consts::FRAC_PI_2, p + std::f64::consts::PI, p - std::f64::consts::FRAC_PI_2];
        for k in 0..4 {
            self.gate_points.push(GatePoint { pos: outer_ends[k], angle_rad: nom_angles[k] });
        }
        // Extra external highway gates join the outer rectangular perimeter boulevard cleanly
        // without slashing diagonal gashes across the interior orthogonal block grid.
        let m = self.match_external_approaches_to_axes(ctx, 0.30, f64::min(rect_half_w, rect_half_h) * 0.72);
        for &extra_a in &m.extra_gate_angles {
            let p3 = self.ray_to_rect_perim(extra_a);
            self.gate_points.push(GatePoint { pos: p3, angle_rad: extra_a });
        }
    }

    /// Rectangular grid: civic core, interior avenues, then perimeter boulevard.
    fn emit_rect_grid(&mut self, ctx: &CitySiteContext, inner_sq: f64, step: f64) {
        use CityStreetTier as T;
        let profile = self.profile;
        let (allow_alley, rect_half_h, rect_half_w) = (self.allow_alley, self.rect_half_h, self.rect_half_w);
        self.add_rect_civic_core(ctx, inner_sq);

        // 2. Interior grid avenues ordered from nearest-to-center outward so major interior
        //    Secondary avenues propose aligned river crossings before outer wall-hugging streets.
        let n_x = crate::math::clamp_nan_hi(((rect_half_w * 0.94) / step).floor(), 1.0, 9.0) as i32;
        let n_y = crate::math::clamp_nan_hi(((rect_half_h * 0.94) / step).floor(), 1.0, 9.0) as i32;
        let max_n = n_x.max(n_y);
        for mag in 1..=max_n {
            for sgn in [1, -1] {
                let k = (mag * sgn) as f64;
                if mag <= n_x {
                    let off = k * step;
                    let (tier, w) = grid_avenue_tier(&profile, allow_alley, k);
                    let pts = vec![self.rot_pt(off, -rect_half_h), self.rot_pt(off, rect_half_h)];
                    self.add_line(ctx, tier, pts, w, LineLimits {
                        check_dry: true, clip_to_city: false, allow_station: false,
                    });
                }
                if mag <= n_y {
                    let off = k * step;
                    let (tier, w) = grid_avenue_tier(&profile, allow_alley, k);
                    let pts = vec![self.rot_pt(-rect_half_w, off), self.rot_pt(rect_half_w, off)];
                    self.add_line(ctx, tier, pts, w, LineLimits {
                        check_dry: true, clip_to_city: false, allow_station: false,
                    });
                }
            }
        }
        // 3. Rectangular Perimeter Boulevard hugging cleanly inside rectangular city walls
        let pts = vec![
            self.rot_pt(-rect_half_w, -rect_half_h),
            self.rot_pt(rect_half_w, -rect_half_h),
            self.rot_pt(rect_half_w, rect_half_h),
            self.rot_pt(-rect_half_w, rect_half_h),
            self.rot_pt(-rect_half_w, -rect_half_h),
        ];
        self.add_line(ctx, T::Arterial, pts, profile.arterial_width_m, LineLimits {
            check_dry: true, clip_to_city: false, allow_station: false,
        });
    }

    /// Circular-perimeter grid: adaptive cardo & decumanus, interior avenues, then ring boulevard.
    fn emit_round_grid(&mut self, ctx: &CitySiteContext, step: f64) {
        use CityStreetTier as T;
        let profile = self.profile;
        let (allow_alley, cx, cy, is_village, outer_ring_r) = (self.allow_alley, self.cx, self.cy, self.is_village, self.outer_ring_r);
        let core_outer_ring_r = self.core_outer_ring_r;
        let half_span = core_outer_ring_r;
        // 1. Adaptive Cardo & Decumanus FIRST so main through-axes claim central bridges.
        let m = self.match_external_approaches_to_axes(ctx, 0.84, half_span * 0.72);
        let build_arm_pts = |k: usize| -> (Vec<Pt>, Pt, f64) {
            let nom_a = m.nom_angles[k];
            let target_a = m.arm_targets[k].unwrap_or(nom_a);
            let end_pt: Pt = [cx + f64::cos(target_a) * half_span, cy + f64::sin(target_a) * half_span];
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
            self.add_line(ctx, T::Arterial, combined, profile.arterial_width_m, LineLimits {
                check_dry: true, clip_to_city: false, allow_station: false,
            });
            self.gate_points.push(GatePoint { pos: a.1, angle_rad: a.2 });
            self.gate_points.push(GatePoint { pos: b.1, angle_rad: b.2 });
        }
        // Extra external highway gates merge cleanly onto the circular Perimeter Boulevard
        // instead of slicing diagonally across orthogonal city blocks.
        for &extra_a in &m.extra_gate_angles {
            let end_pt: Pt = [cx + f64::cos(extra_a) * half_span, cy + f64::sin(extra_a) * half_span];
            self.gate_points.push(GatePoint { pos: end_pt, angle_rad: extra_a });
        }

        // 2. Interior orthogonal grid avenues ordered from center outward
        let n_lines = crate::math::clamp_nan_hi(((half_span * 0.94) / step).floor(), 1.0, 9.0) as i32;
        for mag in 1..=n_lines {
            for sgn in [1, -1] {
                let k = (mag * sgn) as f64;
                let off = k * step;
                let chord = f64::max(0.0, half_span * half_span - off * off).sqrt();
                if chord >= step * 0.65 {
                    let (tier, w) = grid_avenue_tier(&profile, allow_alley, k);
                    let pts = vec![self.rot_pt(off, -chord), self.rot_pt(off, chord)];
                    self.add_line(ctx, tier, pts, w, LineLimits {
                        check_dry: true, clip_to_city: false, allow_station: false,
                    });
                    let pts = vec![self.rot_pt(-chord, off), self.rot_pt(chord, off)];
                    self.add_line(ctx, tier, pts, w, LineLimits {
                        check_dry: true, clip_to_city: false, allow_station: false,
                    });
                }
            }
        }
        // 3. Smooth circular Perimeter Boulevard sized to the unstretched town core
        self.add_arc_ring(ctx, outer_ring_r, if is_village { 32.0 } else { 56.0 }, T::Arterial, profile.arterial_width_m, 0.0);
    }

    /// Emits orthogonal or cardinal-ward grid streets inside either a rectangular or round perimeter.
    pub(crate) fn emit_orthogonal_grid(&mut self, ctx: &CitySiteContext) {
        let (inner_ring_r, outer_ring_r) = (self.inner_ring_r, self.outer_ring_r);
        let (is_rect_grid, rect_half_h, rect_half_w) = (self.is_rect_grid, self.rect_half_h, self.rect_half_w);
        let step = self.profile.block_size_m;
        let inner_sq = f64::min(
            inner_ring_r,
            if is_rect_grid { f64::min(rect_half_w, rect_half_h) * 0.45 } else { outer_ring_r * 0.45 },
        );
        if is_rect_grid {
            self.emit_rect_grid(ctx, inner_sq, step);
        } else {
            self.emit_round_grid(ctx, step);
        }
    }
}
