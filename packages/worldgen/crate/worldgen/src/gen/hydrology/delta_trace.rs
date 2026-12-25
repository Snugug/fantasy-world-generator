//! World-grid-aware, aperiodic Nile / Mississippi delta distributary tracing. Each arm leaves its
//! fork along the heading `delta_fork` gives it, then turns toward its target with a cubic shoulder
//! peel, broad aperiodic multi-octave 2D spatial fBm + Ornstein-Uhlenbeck curvature integration
//! (zero periodic sine waves, zero straight CAD rays!), and smooth coastline-normal steering
//! (`incidence >= 40°`).

use super::delta_sectors::ArmCourse;
use super::delta_clearance::{violates_arm_clearance, ExistingDeltaArm};
use super::delta_fan::{angle_diff, DeltaSetting};
use super::delta_profile::align_delta_mouth_incidence;
use super::delta_trace_course::{FanPeel, OuDrift};
use super::river_grid::RiverSpatialGrid;
use super::terrain_surface::HydroSurface;
use crate::gen::spline::Point2D;

/// One distributary being walked from its fork toward the shore, a step at a time.
struct ArmTracer<'a> {
    surf: &'a HydroSurface<'a>,
    world_grid: &'a RiverSpatialGrid,
    self_river_idx: usize,
    existing_arms: &'a [ExistingDeltaArm<'a>],
    start: Point2D,
    target_angle: f64,
    arm_w_m: f64,
    mouth_wid: i32,
    seek_shore: bool,
    eff_len: f64,
    step_m: f64,
    sector_mid: f64,
    soft_half: f64,
    min_world_sep: f64,
    max_elev_soft: f64,
    peel: FanPeel,
    drift: OuDrift,
    pts: Vec<Point2D>,
    cur: Point2D,
    heading: f64,
    turn_rate: f64,
    arc_m: f64,
    cell_hint: usize,
    reached_water: bool,
    shore_pt: Option<Point2D>,
}

/// Traces a single organically curving delta distributary leaving its fork along
/// `start_heading`, avoiding both sibling delta arms and ALL other rivers in `world_grid`.
pub fn trace_sinuous_distributary(
    setting: DeltaSetting<'_>,
    course: ArmCourse,
    mouth_wid: i32,
    existing_arms: &[ExistingDeltaArm<'_>],
    salt: f64,
) -> (Vec<Point2D>, bool, Option<Point2D>, f64) {
    let ArmCourse {
        start,
        start_heading,
        target_angle,
        ang_min,
        ang_max,
        expected_len_m,
        arm_w_m,
        seek_shore,
        calm_factor,
    } = course;
    let DeltaSetting { surf, world_grid, self_river_idx } = setting;
    let eff_len = expected_len_m.max(2_600.0);
    let step_m = (arm_w_m * 1.45).clamp(210.0, 320.0);
    let step_budget = if seek_shore { eff_len * 2.85 } else { eff_len * 1.45 };
    let max_steps = ((step_budget / step_m).ceil() as usize).clamp(28, 240);
    let mut pts = Vec::with_capacity(max_steps + 3);
    pts.push(start);

    // Unwrap heading relative to `target_angle` so west-facing (`±PI`) deltas never hit a branch cut!
    let sector_half = 0.5 * (ang_max - ang_min).abs();
    let start_elev = surf.sample_elev(start[0], start[1]).max(0.0);
    let mut tracer = ArmTracer {
        surf,
        world_grid,
        self_river_idx,
        existing_arms,
        start,
        target_angle,
        arm_w_m,
        mouth_wid,
        seek_shore,
        eff_len,
        step_m,
        sector_mid: 0.5 * (ang_min + ang_max),
        soft_half: (sector_half + 0.65).min(1.48),
        min_world_sep: (arm_w_m * 1.9).clamp(260.0, 780.0),
        max_elev_soft: (start_elev + 22.0).max(38.0),
        peel: FanPeel::new(eff_len, seek_shore, calm_factor, angle_diff(target_angle, start_heading), salt),
        drift: OuDrift::new(eff_len, step_m, salt),
        pts,
        cur: start,
        heading: target_angle + angle_diff(start_heading, target_angle),
        turn_rate: 0.0_f64,
        arc_m: 0.0_f64,
        cell_hint: surf.nearest_cell(start[0], start[1], 0),
        reached_water: false,
        shore_pt: None,
    };

    for s in 0..max_steps {
        if !tracer.step(s) {
            break;
        }
    }
    tracer.smooth_interior();
    (tracer.pts, tracer.reached_water, tracer.shore_pt, tracer.heading)
}

impl ArmTracer<'_> {
    /// Takes step `s`: steers, advances (dodging obstacles), and stops at the shore. Returns
    /// whether the arm goes on.
    fn step(&mut self, s: usize) -> bool {
        let surf = self.surf;
        let ou_drift = self.drift.advance(surf, self.cur);
        let meander_off = self.peel.meander_offset(s, self.arc_m, ou_drift);
        self.steer(s, meander_off);

        let Some((cand, c_cell)) = self.next_point(s) else { return false };
        self.cell_hint = c_cell;
        let exact_cross = surf.water_boundary.exact_segment_crossing(surf.state, self.cur, cand, self.mouth_wid);
        let hits_target_water = exact_cross.is_some() || surf.is_inside_target_water(cand, self.mouth_wid);

        if hits_target_water {
            self.land_on_shore(cand, exact_cross.map(|(_, pt, _, _, wn)| (pt, wn)));
            return false;
        }
        if !surf.water_boundary.is_inside_landmass(surf.state, cand)
            || surf.water_boundary.containing_lake(surf.state, cand).is_some()
        {
            return false;
        }
        self.pts.push(cand);
        self.arc_m += self.step_m;
        self.cur = cand;
        !(!self.seek_shore && self.arc_m >= self.eff_len)
    }

    /// Turns the heading toward the target angle plus `meander_off`, blending toward the local
    /// outward coastline normal in the final ~1.7 km and staying inside the arm's angular sector.
    fn steer(&mut self, s: usize, mut meander_off: f64) {
        let (surf, target_angle) = (self.surf, self.target_angle);
        // Cubic shoulder peel over first ~3.2 steps: strictly 0° at vertex 0 while opening past
        // sibling ribbon half-widths cleanly before leaving the fork collar!
        let s_dep = ((s as f64) / 3.2).clamp(0.0, 1.0);
        let s_curve = s_dep * s_dep * (3.0 - 2.0 * s_dep);

        // Smoothly steer toward the local outward coastline normal in the final ~1.7 km.
        let mut desired_heading = target_angle + meander_off;
        let mut coast_weight = 0.0_f64;
        if self.seek_shore
            && s >= 6
            && self.arc_m >= self.eff_len * 0.45
            && (self.mouth_wid != 0 || surf.is_near_ocean_cell(self.cell_hint))
        {
            let approach_r = 1650.0;
            if let Some((_, _, _, wn, d_shore)) =
                surf.water_boundary.nearest_ring_point_and_normal(surf.state, self.cur, approach_r, self.mouth_wid)
            {
                let coast_ang = wn[1].atan2(wn[0]);
                if angle_diff(coast_ang, target_angle).abs() < 1.25 {
                    coast_weight = ((approach_r - d_shore) / approach_r).clamp(0.0, 1.0).powf(1.3);
                    meander_off *= 1.0 - coast_weight;
                    let base_h = target_angle + meander_off;
                    desired_heading = base_h + angle_diff(coast_ang, base_h) * coast_weight;
                }
            }
        }

        // Smooth 2nd-order heading tracking (`<= 12°`/step during shoulder peel, `<= 10.3°` downstream).
        let gain = (0.50 + 0.28 * coast_weight) * (0.34 + 0.66 * s_curve);
        let max_turn = if s <= 5 { 0.21 } else { 0.18 };
        let step_turn = (angle_diff(desired_heading, self.heading) * gain).clamp(-max_turn, max_turn);
        self.turn_rate = self.turn_rate * 0.24 + step_turn * 0.76;
        self.heading += self.turn_rate;

        if s >= 5 && coast_weight < 0.35 {
            let rel_h = angle_diff(self.heading, self.sector_mid);
            if rel_h < -self.soft_half {
                self.heading += (-self.soft_half - rel_h) * 0.16;
            } else if rel_h > self.soft_half {
                self.heading -= (rel_h - self.soft_half) * 0.16;
            }
        }
    }

    /// Whether the segment `a -> b` of step `s` would crowd a sibling arm or cross or crowd any
    /// other river.
    fn blocked(&self, s: usize, a: Point2D, b: Point2D) -> bool {
        violates_arm_clearance(self.surf, a, b, self.start, self.arm_w_m, self.existing_arms, s)
            || self.world_grid.crosses_any_river(a, b, Some(self.self_river_idx), usize::MAX)
            || (s >= 2
                && self.world_grid.too_close_to_other_river_except(self.surf, b, self.min_world_sep, Some(self.self_river_idx)))
    }

    /// The next point one step along the heading and its cell, swerving up to ±30° around
    /// obstacles and high ground. `None` when every way on is blocked.
    fn next_point(&mut self, s: usize) -> Option<(Point2D, usize)> {
        let (surf, cur, step_m) = (self.surf, self.cur, self.step_m);
        let mut cand = surf.offset_m(cur, self.heading.cos() * step_m, self.heading.sin() * step_m);
        let mut c_cell = surf.nearest_cell(cand[0], cand[1], self.cell_hint);
        let cand_hi_elev = s >= 4 && (surf.state.cells.elevation_meters[c_cell] as f64) > self.max_elev_soft;
        if self.blocked(s, cur, cand) || cand_hi_elev {
            let mut dodged = false;
            for delta in [0.18, -0.18, 0.34, -0.34, 0.52, -0.52] {
                let try_h = self.heading + delta;
                let try_p = surf.offset_m(cur, try_h.cos() * step_m, try_h.sin() * step_m);
                let try_c = surf.nearest_cell(try_p[0], try_p[1], self.cell_hint);
                if !self.blocked(s, cur, try_p)
                    && (surf.state.cells.elevation_meters[try_c] as f64) <= self.max_elev_soft + 8.0
                {
                    self.heading = try_h;
                    self.turn_rate *= 0.25;
                    cand = try_p;
                    c_cell = try_c;
                    dodged = true;
                    break;
                }
            }
            if !dodged && self.blocked(s, cur, cand) {
                return None;
            }
        }
        Some((cand, c_cell))
    }

    /// Ends the arm where the step toward `cand` meets the target water: at the exact crossing
    /// when there is one, else by raycast or the nearest ring point, then squares up the mouth's
    /// incidence and adds a short overlap into the water.
    fn land_on_shore(&mut self, cand: Point2D, exact_cross: Option<(Point2D, [f64; 2])>) {
        let (surf, world_grid, cur, mouth_wid) = (self.surf, self.world_grid, self.cur, self.mouth_wid);
        let river = Some(self.self_river_idx);
        let dir = [self.heading.cos(), self.heading.sin()];
        let hit = exact_cross
            .or_else(|| {
                surf.water_boundary
                    .raycast_shoreline(surf.state, cur, dir, self.step_m * 4.0, 0.25, mouth_wid)
                    .map(|(pt, _, _, wn, _)| (pt, wn))
            })
            .or_else(|| {
                surf.water_boundary
                    .nearest_ring_point_and_normal(surf.state, cand, self.step_m * 2.5, mouth_wid)
                    .map(|(pt, _, _, wn, _)| (pt, wn))
            });
        let Some((shore, wn)) = hit else { return };
        if world_grid.crosses_any_river(cur, shore, river, usize::MAX) {
            return;
        }
        self.pts.push(shore);
        align_delta_mouth_incidence(
            DeltaSetting { surf, world_grid, self_river_idx: self.self_river_idx },
            self.start,
            self.arm_w_m,
            self.existing_arms,
            &mut self.pts,
            shore,
            wn,
        );
        let p_prev = self.pts[self.pts.len().saturating_sub(2)];
        let m_lon = surf.m_per_deg_lon(shore[1]);
        let fdx = (shore[0] - p_prev[0]) * m_lon;
        let fdy = (shore[1] - p_prev[1]) * surf.m_per_deg_lat;
        let fdl = crate::math::len2(fdx, fdy).max(1.0);
        let bx = (fdx / fdl) * 0.40 + wn[0] * 0.60;
        let by = (fdy / fdl) * 0.40 + wn[1] * 0.60;
        let bl = crate::math::len2(bx, by).max(1e-6);
        let sea_ext = surf.offset_m(shore, (bx / bl) * 65.0, (by / bl) * 65.0);
        if surf.is_inside_target_water(sea_ext, mouth_wid) && !world_grid.crosses_any_river(shore, sea_ext, river, usize::MAX) {
            self.pts.push(sea_ext);
        } else {
            let norm_ext = surf.offset_m(shore, wn[0] * 65.0, wn[1] * 65.0);
            if surf.is_inside_target_water(norm_ext, mouth_wid)
                && !world_grid.crosses_any_river(shore, norm_ext, river, usize::MAX)
            {
                self.pts.push(norm_ext);
            }
        }
        self.shore_pt = Some(shore);
        self.reached_water = true;
    }

    /// Light elevation-guarded smoothing (only interior dry vertices, preserving broad sweeps).
    fn smooth_interior(&mut self) {
        let (surf, world_grid, start, arm_w_m, existing_arms) =
            (self.surf, self.world_grid, self.start, self.arm_w_m, self.existing_arms);
        let river = Some(self.self_river_idx);
        let pts = &mut self.pts;
        let smooth_end = if self.reached_water { pts.len().saturating_sub(2) } else { pts.len().saturating_sub(1) };
        if smooth_end >= 3 {
            let prev = pts.clone();
            for i in 1..smooth_end {
                let c = [
                    0.20 * prev[i - 1][0] + 0.60 * prev[i][0] + 0.20 * prev[i + 1][0],
                    0.20 * prev[i - 1][1] + 0.60 * prev[i][1] + 0.20 * prev[i + 1][1],
                ];
                let h_prev = surf.sample_elev(prev[i][0], prev[i][1]);
                if surf.is_strictly_inland(c, surf.nearest_cell(c[0], c[1], 0))
                    && surf.sample_elev(c[0], c[1]) <= h_prev + 0.5
                    && !violates_arm_clearance(surf, pts[i - 1], c, start, arm_w_m, existing_arms, i)
                    && !violates_arm_clearance(surf, c, prev[i + 1], start, arm_w_m, existing_arms, i + 1)
                    && !world_grid.crosses_any_river(pts[i - 1], c, river, usize::MAX)
                    && !world_grid.crosses_any_river(c, prev[i + 1], river, usize::MAX)
                {
                    pts[i] = c;
                }
            }
        }
    }
}
