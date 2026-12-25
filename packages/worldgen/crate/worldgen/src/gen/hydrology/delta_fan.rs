//! Real seaward coastal-fan arc discovery & planar apex sector partitioning for river deltas.
//! Casts a dense ray fan from `apex_pt` against rendered shorelines (`WaterBoundaryIndex`) to
//! discover the true contiguous prograded cape opening `[fan_min, fan_max]` (handling oblique
//! approaches and `±PI` west-facing wraparound without discontinuities).

use super::river_grid::RiverSpatialGrid;
use super::terrain_surface::HydroSurface;
use crate::gen::spline::Point2D;

/// Shortest signed angular difference `target - current` in `(-PI, PI]`.
#[inline]
pub fn angle_diff(target: f64, current: f64) -> f64 {
    let mut d = target - current;
    while d > std::f64::consts::PI {
        d -= std::f64::consts::TAU;
    }
    while d <= -std::f64::consts::PI {
        d += std::f64::consts::TAU;
    }
    d
}

#[derive(Clone, Copy)]
pub struct FanRayHit {
    pub ang: f64,
    pub dist_m: f64,
    pub shore_pt: Point2D,
}

pub struct CoastalFanArc {
    pub fan_min: f64,
    pub fan_max: f64,
    pub rays: Vec<FanRayHit>,
}

impl CoastalFanArc {
    /// Returns interpolated or nearest discovered coastal ray distance along `angle`.
    pub fn ray_dist_at(&self, angle: f64, fallback: f64) -> f64 {
        if self.rays.is_empty() {
            return fallback;
        }
        let mut best_d = f64::INFINITY;
        let mut best_r = fallback;
        for hit in &self.rays {
            let da = angle_diff(hit.ang, angle).abs();
            if da < best_d {
                best_d = da;
                best_r = hit.dist_m;
            }
        }
        best_r
    }

    /// Selects a verified coastal target `(angle, dist_m)` inside `[lo, hi]`, biased toward the
    /// sector midpoint while respecting discovered coastline hits.
    pub fn best_target_in_sector(&self, lo: f64, hi: f64, jitter: f64, fallback_dist: f64) -> (f64, f64) {
        let span = (hi - lo).max(0.0);
        let pad = (span * 0.15).min(0.02);
        let mid = 0.5 * (lo + hi) + jitter * span * 0.14;
        let clamped_mid = if span > 1e-6 { mid.clamp(lo + pad, hi - pad) } else { lo };
        let mut best: Option<(f64, FanRayHit)> = None;
        for &hit in &self.rays {
            if hit.ang >= lo - 0.04 && hit.ang <= hi + 0.04 {
                let da = (hit.ang - clamped_mid).abs();
                if best.is_none_or(|(bda, _)| da < bda) {
                    best = Some((da, hit));
                }
            }
        }
        if let Some((_, hit)) = best {
            let blended_ang = (0.65 * clamped_mid + 0.35 * hit.ang).clamp(lo, hi);
            (blended_ang, hit.dist_m)
        } else {
            (clamped_mid, self.ray_dist_at(clamped_mid, fallback_dist))
        }
    }
}

/// Where a delta is built: the ground, the rivers already laid, and which of them this river is.
#[derive(Clone, Copy)]
pub struct DeltaSetting<'p> {
    pub surf: &'p HydroSurface<'p>,
    pub world_grid: &'p RiverSpatialGrid,
    pub self_river_idx: usize,
}

/// Casts 33 rays spanning `±120°` around `shore_ang` from `apex_pt` to discover the real
/// contiguous seaward prograded cape arc (immune to oblique approach angles and `±PI` wraparound).
pub fn discover_coastal_fan_arc(
    setting: DeltaSetting<'_>,
    apex_pt: Point2D,
    init_tangent: f64,
    shore_pt: Point2D,
    fan_len: f64,
    mouth_wid: i32,
) -> CoastalFanArc {
    let DeltaSetting { surf, world_grid, self_river_idx } = setting;
    let m_lon = surf.m_per_deg_lon(apex_pt[1]);
    let shore_ang = ((shore_pt[1] - apex_pt[1]) * surf.m_per_deg_lat)
        .atan2((shore_pt[0] - apex_pt[0]) * m_lon);
    let apex_elev = surf.sample_elev(apex_pt[0], apex_pt[1]).max(0.0);
    let caster = FanRayCaster {
        surf,
        world_grid,
        self_river_idx,
        apex_pt,
        mouth_wid,
        max_elev_ok: (apex_elev + 26.0).max(42.0),
        max_ray_d: (fan_len * 2.25).clamp(28_000.0, 96_000.0),
        min_ray_d: (fan_len * 0.22).clamp(3_200.0, 9_500.0),
    };

    let mut hits: Vec<Option<FanRayHit>> = Vec::with_capacity((HALF_N * 2 + 1) as usize);
    for k in -HALF_N..=HALF_N {
        let ang = shore_ang + (k as f64) * STEP_RAD;
        if angle_diff(ang, init_tangent).abs() > 2.08 {
            hits.push(None);
            continue;
        }
        hits.push(caster.cast(ang));
    }

    // Extract all contiguous runs of valid seaward rays and pick the cape run anchoring `shore_ang`.
    let Some((rs, re)) = choose_cape_run(&hits, HALF_N as usize) else {
        return CoastalFanArc {
            fan_min: shore_ang - 0.55,
            fan_max: shore_ang + 0.55,
            rays: vec![FanRayHit { ang: shore_ang, dist_m: fan_len, shore_pt }],
        };
    };

    let mut run_rays: Vec<FanRayHit> = (rs..=re).filter_map(|k| hits[k]).collect();
    if run_rays.len() < 2 {
        let base = run_rays.first().map(|r| r.ang).unwrap_or(shore_ang);
        let d = run_rays.first().map(|r| r.dist_m).unwrap_or(fan_len);
        return CoastalFanArc {
            fan_min: base - 0.48,
            fan_max: base + 0.48,
            rays: vec![FanRayHit { ang: base, dist_m: d, shore_pt }],
        };
    }

    let mut fan_min = run_rays.first().unwrap().ang;
    let mut fan_max = run_rays.last().unwrap().ang;
    let max_opening = 2.22_f64; // ~127° realistic arcuate/lobate Nile/Mississippi cap
    if fan_max - fan_min > max_opening {
        run_rays = widest_reach_window(&run_rays, max_opening, shore_ang, init_tangent);
        fan_min = run_rays.first().unwrap().ang;
        fan_max = run_rays.last().unwrap().ang;
    }

    // Gently inset outer margins on wide arcs; ensure minimum usable fan width on narrow bays.
    let span = fan_max - fan_min;
    if span > 0.42 {
        let inset = (span * 0.05).clamp(0.03, 0.09);
        fan_min += inset;
        fan_max -= inset;
    } else if span < 0.34 {
        let mid = 0.5 * (fan_min + fan_max);
        fan_min = mid - 0.17;
        fan_max = mid + 0.17;
    }
    CoastalFanArc { fan_min, fan_max, rays: run_rays }
}

/// How many rays are cast either side of the shore direction.
const HALF_N: isize = 16;
/// The angle between neighbouring rays.
const STEP_RAD: f64 = 7.5 * std::f64::consts::PI / 180.0;

/// Casts rays from a delta apex to the rendered shoreline of its target water.
struct FanRayCaster<'a> {
    surf: &'a HydroSurface<'a>,
    world_grid: &'a RiverSpatialGrid,
    self_river_idx: usize,
    apex_pt: Point2D,
    mouth_wid: i32,
    max_elev_ok: f64,
    max_ray_d: f64,
    min_ray_d: f64,
}

impl FanRayCaster<'_> {
    /// Where the ray at `ang` meets the shoreline, if it does so within range over low dry land
    /// and without crossing another river.
    fn cast(&self, ang: f64) -> Option<FanRayHit> {
        let (surf, apex_pt, max_ray_d) = (self.surf, self.apex_pt, self.max_ray_d);
        let end_pt = surf.offset_m(apex_pt, ang.cos() * max_ray_d, ang.sin() * max_ray_d);
        let (t, hit_pt, _, _, _) = surf.water_boundary.exact_segment_crossing(surf.state, apex_pt, end_pt, self.mouth_wid)?;
        let d = t * max_ray_d;
        if d < self.min_ray_d || d > max_ray_d {
            return None;
        }
        for f in [0.25, 0.50, 0.75] {
            let p = [
                apex_pt[0] + (hit_pt[0] - apex_pt[0]) * f,
                apex_pt[1] + (hit_pt[1] - apex_pt[1]) * f,
            ];
            if !surf.water_boundary.is_inside_landmass(surf.state, p)
                || surf.water_boundary.containing_lake(surf.state, p).is_some()
                || surf.sample_elev(p[0], p[1]) > self.max_elev_ok
            {
                return None;
            }
        }
        let check_pt = [
            apex_pt[0] + (hit_pt[0] - apex_pt[0]) * 0.85,
            apex_pt[1] + (hit_pt[1] - apex_pt[1]) * 0.85,
        ];
        if self.world_grid.crosses_any_river(apex_pt, check_pt, Some(self.self_river_idx), usize::MAX) {
            return None;
        }
        Some(FanRayHit { ang, dist_m: d, shore_pt: hit_pt })
    }
}

/// The contiguous run of ray hits `(first, last)` that forms the cape: the one containing the
/// centre ray, else the longest within four rays of it, else the longest anywhere.
fn choose_cape_run(hits: &[Option<FanRayHit>], center_idx: usize) -> Option<(usize, usize)> {
    let mut runs: Vec<(usize, usize)> = Vec::new();
    let mut i = 0usize;
    while i < hits.len() {
        if hits[i].is_some() {
            let s = i;
            while i < hits.len() && hits[i].is_some() {
                i += 1;
            }
            runs.push((s, i - 1));
        } else {
            i += 1;
        }
    }

    runs.iter()
        .copied()
        .find(|&(s, e)| center_idx >= s && center_idx <= e)
        .or_else(|| {
            runs.iter()
                .copied()
                .filter(|&(s, e)| {
                    let dist = if center_idx < s { s - center_idx } else { center_idx - e };
                    dist <= 4
                })
                .max_by_key(|&(s, e)| e - s)
        })
        .or_else(|| runs.iter().copied().max_by_key(|&(s, e)| e - s))
}

/// The window of neighbouring rays no wider than `max_opening` with the greatest summed reach,
/// favouring windows that contain the shore direction and line up with the incoming trunk.
fn widest_reach_window(run_rays: &[FanRayHit], max_opening: f64, shore_ang: f64, init_tangent: f64) -> Vec<FanRayHit> {
    let win_rays = ((max_opening / STEP_RAD).floor() as usize).max(2).min(run_rays.len());
    let mut best_start = 0usize;
    let mut best_score = f64::NEG_INFINITY;
    for w0 in 0..=run_rays.len() - win_rays {
        let slice = &run_rays[w0..w0 + win_rays];
        let lo = slice.first().unwrap().ang;
        let hi = slice.last().unwrap().ang;
        let reach_sum: f64 = slice.iter().map(|r| r.dist_m).sum();
        let shore_bonus = if shore_ang >= lo && shore_ang <= hi { 1.25 } else { 1.0 };
        let mid = 0.5 * (lo + hi);
        let align_bonus = 1.0 + 0.15 * angle_diff(init_tangent, mid).cos().max(0.0);
        let score = reach_sum * shore_bonus * align_bonus;
        if score > best_score {
            best_score = score;
            best_start = w0;
        }
    }
    run_rays[best_start..best_start + win_rays].to_vec()
}

/// Raycasts from an interior mid-fan fork point along a candidate sector `[lo, hi]` to verify
/// real coastal distance and find a clean coastal target angle inside the sector.
pub fn raycast_sector_from(
    surf: &HydroSurface<'_>,
    origin: Point2D,
    lo: f64,
    hi: f64,
    max_dist_m: f64,
    mouth_wid: i32,
) -> Option<(f64, f64)> {
    let mid = 0.5 * (lo + hi);
    let probes = [mid, lo + (hi - lo) * 0.30, lo + (hi - lo) * 0.70];
    for ang in probes {
        let end_pt = surf.offset_m(origin, ang.cos() * max_dist_m, ang.sin() * max_dist_m);
        if let Some((t, _, _, _, _)) = surf.water_boundary.exact_segment_crossing(surf.state, origin, end_pt, mouth_wid) {
            let d = t * max_dist_m;
            if d >= 1800.0 {
                return Some((ang, d));
            }
        }
    }
    None
}
