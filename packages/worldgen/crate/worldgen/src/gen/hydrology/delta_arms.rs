//! Growing a delta's distributary network arm by arm: each arm is traced from its fork toward its
//! sector of the coastal fan, kept only when it clears its siblings and every other river, and,
//! when it stops short of the sea with room to spare, forks again into two children.

use super::delta_clearance::{arm_retouches_existing, ExistingDeltaArm};
use super::delta_emit::BuiltDeltaArm;
use super::delta_fan::{angle_diff, DeltaSetting};
use super::delta_fork::fork_headings;
use super::delta_profile::{compute_delta_arm_profile, compute_delta_opening_span};
use super::delta_sectors::{split_midfan_sectors, ChildSplitPair, FanSplit, ArmCourse};
use super::delta_trace::trace_sinuous_distributary;
use super::river_grid::{prune_local_self_crossings, relax_sharp_bends, RiverSpatialGrid};
use super::terrain_surface::HydroSurface;
use crate::core::{compute_river_width_meters, Prng};
use crate::gen::spline::Point2D;

/// Everything that stays fixed while one delta's arms are traced.
pub(super) struct DeltaSite<'a> {
    pub surf: &'a HydroSurface<'a>,
    pub world_grid: &'a RiverSpatialGrid,
    pub self_river_idx: usize,
    pub mouth_wid: i32,
    /// Where the trunk's own centerline meets the coast.
    pub shore_pt: Point2D,
    /// Distance from the apex to `shore_pt` (meters, at least 12 km).
    pub fan_len: f64,
}

/// A distributary waiting to be traced from its fork.
pub(super) struct ArmSpec {
    pub start: Point2D,
    /// The heading the arm leaves its fork on.
    pub start_heading: f64,
    pub target_angle: f64,
    pub ang_min: f64,
    pub ang_max: f64,
    pub ray_dist_m: f64,
    pub flux: f64,
    pub parent_end_w: f64,
    pub parent_collar: Vec<(Point2D, f64)>,
    pub depth: u8,
    pub is_primary: bool,
    pub is_dominant: bool,
    pub parent_idx: Option<usize>,
}

/// How far an arm runs before it forks again, if it does.
struct ArmPlan {
    ray_dist_m: f64,
    should_split: bool,
    expected_len: f64,
    w_base: f64,
}

/// A traced arm: its centerline, whether it reached the sea and where, and its final heading.
struct TracedArm {
    pts: Vec<Point2D>,
    reached_water: bool,
    shore: Option<Point2D>,
    end_heading: f64,
}

/// Traces every arm in `queue` and the children of the arms that fork, at most `max_arms` in all.
pub(super) fn grow_distributaries(site: &DeltaSite<'_>, mut queue: Vec<ArmSpec>, max_arms: usize, rng: &mut Prng) -> Vec<BuiltDeltaArm> {
    let mut built: Vec<BuiltDeltaArm> = Vec::new();
    while let Some(arm) = queue.pop() {
        let plan = plan_arm(site, &arm, built.len() + queue.len() + 2 <= max_arms, rng);
        let existing: Vec<ExistingDeltaArm<'_>> =
            built.iter().map(|b| ExistingDeltaArm { pts: &b.pts, widths: &b.widths }).collect();
        let Some(traced) = trace_arm(site, &arm, &plan, &existing, rng) else { continue };
        let end_heading = traced.end_heading;
        let Some(new_arm) = vet_arm(site, &arm, &plan, traced, &existing) else { continue };
        let forks = plan.should_split && !new_arm.reaches_water;
        let children = forks.then(|| fork_children(site, &arm, &plan, &new_arm, end_heading, built.len(), rng));
        built.push(new_arm);
        queue.extend(children.into_iter().flatten());
    }
    built
}

/// The distance to the coast along the arm's target and whether the arm forks before reaching it.
fn plan_arm(site: &DeltaSite<'_>, arm: &ArmSpec, room_for_two: bool, rng: &mut Prng) -> ArmPlan {
    let surf = site.surf;
    let sector_span = (arm.ang_max - arm.ang_min).abs();
    let max_ray = site.fan_len * 2.25;
    let ray_end = surf.offset_m(arm.start, arm.target_angle.cos() * max_ray, arm.target_angle.sin() * max_ray);
    let ray_dist_m = surf
        .water_boundary
        .exact_segment_crossing(surf.state, arm.start, ray_end, site.mouth_wid)
        .map(|(t, _, _, _, _)| t * max_ray)
        .unwrap_or(arm.ray_dist_m)
        .max(2_600.0);
    // Primary arms and narrow sectors need generous remaining coast before forking, so short arms
    // never fragment into back-to-back 5 km zigzags, while wide cape flanks fork freely.
    let min_split_dist = if arm.is_primary || sector_span < 0.62 { 10_500.0 } else { 6_200.0 };
    let should_split =
        arm.depth < 3 && arm.flux >= 18.0 && sector_span >= 0.28 && ray_dist_m >= min_split_dist && room_for_two;
    let expected_len = if should_split {
        (ray_dist_m * (0.36 + 0.14 * rng.next())).clamp(4_200.0, (ray_dist_m - 4_200.0).max(4_200.0))
    } else {
        ray_dist_m
    };
    let w_base = compute_river_width_meters(arm.flux, surf.map_width_km);
    ArmPlan { ray_dist_m, should_split, expected_len, w_base }
}

/// Traces `arm`; an arm meant to reach the sea that falls short is retried once on a target
/// turned toward the coast. `None` when the arm is too short to keep.
fn trace_arm(
    site: &DeltaSite<'_>,
    arm: &ArmSpec,
    plan: &ArmPlan,
    existing: &[ExistingDeltaArm<'_>],
    rng: &mut Prng,
) -> Option<TracedArm> {
    let seek_shore = !plan.should_split;
    let trace = |target: f64, calm: f64, salt: f64| {
        let (pts, reached_water, shore, end_heading) = trace_sinuous_distributary(
            DeltaSetting { surf: site.surf, world_grid: site.world_grid, self_river_idx: site.self_river_idx },
            ArmCourse {
                start: arm.start,
                start_heading: arm.start_heading,
                target_angle: target,
                ang_min: arm.ang_min,
                ang_max: arm.ang_max,
                expected_len_m: plan.expected_len,
                arm_w_m: plan.w_base,
                seek_shore,
                calm_factor: calm,
            },
            site.mouth_wid,
            existing,
            salt,
        );
        TracedArm { pts, reached_water, shore, end_heading }
    };
    let mut traced = trace(arm.target_angle, 1.0, rng.next() * 83.0);
    if seek_shore && !traced.reached_water {
        let retry = trace(retry_target(site, arm), 0.94, rng.next() * 97.0 + 5.0);
        if retry.reached_water && retry.pts.len() >= 4 {
            traced = retry;
        }
    }
    (traced.pts.len() >= 4).then_some(traced)
}

/// The second-try target of an arm that missed the sea: the primary turns most of the way toward
/// the trunk's own shore point, a flank arm a little further outward within its sector.
fn retry_target(site: &DeltaSite<'_>, arm: &ArmSpec) -> f64 {
    let surf = site.surf;
    if arm.is_primary {
        let sh_a = ((site.shore_pt[1] - arm.start[1]) * surf.m_per_deg_lat)
            .atan2((site.shore_pt[0] - arm.start[0]) * surf.m_per_deg_lon(arm.start[1]));
        arm.target_angle + angle_diff(sh_a, arm.target_angle) * 0.75
    } else {
        let shift = if angle_diff(arm.target_angle, arm.start_heading) >= 0.0 { 0.12 } else { -0.12 };
        (arm.target_angle + shift).clamp(arm.ang_min, arm.ang_max)
    }
}

/// Gives a traced arm its width profile and cleans its centerline. A side arm is dropped when it
/// re-touches a sibling, crosses another river, or runs nearly straight.
fn vet_arm(
    site: &DeltaSite<'_>,
    arm: &ArmSpec,
    plan: &ArmPlan,
    traced: TracedArm,
    existing: &[ExistingDeltaArm<'_>],
) -> Option<BuiltDeltaArm> {
    let surf = site.surf;
    let TracedArm { mut pts, reached_water, shore, .. } = traced;
    let depth = if arm.is_primary && arm.parent_idx.is_none() { 0 } else { arm.depth };
    let (mut widths, mut blends) =
        compute_delta_arm_profile(pts.len(), plan.w_base, arm.parent_end_w, depth, arm.is_dominant, reached_water);
    let mut flux = vec![arm.flux; pts.len()];
    prune_local_self_crossings(&mut pts, &mut flux, &mut widths, &mut blends);
    relax_sharp_bends(surf, &mut pts, &mut flux, &mut widths, &mut blends, 66.0);
    if pts.len() < 4 {
        return None;
    }
    if !arm.is_primary {
        let crosses = pts.windows(2).any(|w| site.world_grid.crosses_any_river(w[0], w[1], Some(site.self_river_idx), usize::MAX));
        let arm_len: f64 = pts.windows(2).map(|w| surf.dist_m(w[0], w[1])).sum();
        let straight = arm_len >= 4_500.0 && arm_len / surf.dist_m(pts[0], *pts.last().unwrap()).max(1.0) < 1.038;
        if crosses || straight || arm_retouches_existing(surf, &pts, &widths, arm.start, existing) {
            return None;
        }
    }
    let opening_span = if reached_water { compute_delta_opening_span(surf, &pts, &widths, shore) } else { None };
    Some(BuiltDeltaArm {
        pts,
        flux: arm.flux,
        widths,
        blends,
        parent_collar: arm.parent_collar.clone(),
        shore_pt: shore,
        opening_span,
        is_primary: arm.is_primary,
        is_dominant: arm.is_dominant,
        reaches_water: reached_water,
        parent_idx: arm.parent_idx,
        alive: true,
    })
}

/// The two children of an arm that forks at its end: a dominant one carrying most of the flow and
/// the primary's identity, and a secondary one, leaving at the measured bifurcation angle.
fn fork_children(
    site: &DeltaSite<'_>,
    arm: &ArmSpec,
    plan: &ArmPlan,
    parent: &BuiltDeltaArm,
    end_heading: f64,
    parent_idx: usize,
    rng: &mut Prng,
) -> [ArmSpec; 2] {
    let m = parent.pts.len();
    let end_pt = parent.pts[m - 1];
    let end_w = parent.widths[m - 1];
    let collar = if m >= 3 { vec![(parent.pts[m - 3], parent.widths[m - 3]), (parent.pts[m - 2], parent.widths[m - 2])] } else { Vec::new() };
    let rem = (plan.ray_dist_m - plan.expected_len).max(4_200.0);
    let s: ChildSplitPair =
        split_midfan_sectors(
            site.surf,
            FanSplit { end_pt, end_heading, ang_min: arm.ang_min, ang_max: arm.ang_max },
            rem,
            site.fan_len * 2.1,
            site.mouth_wid,
            arm.is_primary,
            rng,
        );
    let heads = fork_headings(end_heading, &[(s.sec_ang, 1.0 - s.dom_share), (s.dom_ang, s.dom_share)]);
    let child = |head: f64, (lo, hi, ang, dist): (f64, f64, f64, f64), share: f64, w: f64, dominant: bool| ArmSpec {
        start: end_pt,
        start_heading: head,
        target_angle: ang,
        ang_min: lo,
        ang_max: hi,
        ray_dist_m: dist,
        flux: arm.flux * share,
        parent_end_w: w,
        parent_collar: collar.clone(),
        depth: arm.depth + 1,
        is_primary: dominant && arm.is_primary,
        is_dominant: dominant,
        parent_idx: Some(parent_idx),
    };
    let sec_w = (end_w * (1.0 - s.dom_share).powf(0.45)).min(end_w * 0.86);
    [
        child(heads[0], (s.sec_lo, s.sec_hi, s.sec_ang, s.sec_dist), 1.0 - s.dom_share, sec_w, false),
        child(heads[1], (s.dom_lo, s.dom_hi, s.dom_ang, s.dom_dist), s.dom_share, end_w, true),
    ]
}
