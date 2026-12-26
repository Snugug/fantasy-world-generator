//! Planar angular sector partitioning at the delta apex (Cairo / Head of Passes) and at
//! mid-fan bifurcations, enforcing generous non-overlapping angular gaps for wide delta islands.

use super::delta_fan::{angle_diff, raycast_sector_from, CoastalFanArc};
use super::terrain_surface::HydroSurface;
use crate::core::Prng;
use crate::gen::spline::Point2D;

pub struct ApexSector {
    pub ang_min: f64,
    pub ang_max: f64,
    pub target_angle: f64,
    pub ray_dist_m: f64,
    pub flux_share: f64,
    pub is_primary: bool,
}

pub struct ChildSplitPair {
    pub dom_lo: f64,
    pub dom_hi: f64,
    pub dom_ang: f64,
    pub dom_dist: f64,
    pub dom_share: f64,
    pub sec_lo: f64,
    pub sec_hi: f64,
    pub sec_ang: f64,
    pub sec_dist: f64,
}

/// Partitions `[fan.fan_min, fan.fan_max]` RIGHT AT `apex_pt` into 2–3 planar non-overlapping
/// distributary sectors (3-way when centered on a wide cape, 2-way with wide flanking cape wing
/// when the incoming trunk approaches obliquely). Returns flanking arms first and primary LAST.
pub fn build_apex_sectors(
    fan: &CoastalFanArc,
    init_tangent: f64,
    shore_ang: f64,
    fan_len: f64,
    apex_flux: f64,
    rng: &mut Prng,
) -> Vec<ApexSector> {
    let fan_min = fan.fan_min;
    let fan_max = fan.fan_max;
    let fan_mid = 0.5 * (fan_min + fan_max);
    let fan_span = (fan_max - fan_min).max(0.30);

    let init_u = fan_mid + angle_diff(init_tangent, fan_mid);
    let shore_u = fan_mid + angle_diff(shore_ang, fan_mid);
    let edge_pad = (fan_span * 0.18).min(0.08);
    let prim_anchor = if init_u >= fan_min + edge_pad && init_u <= fan_max - edge_pad {
        init_u
    } else {
        (0.55 * init_u + 0.45 * shore_u).clamp(fan_min + edge_pad, fan_max - edge_pad)
    };
    let left_room = fan_max - prim_anchor;
    let right_room = prim_anchor - fan_min;

    if fan_span >= 0.88 && left_room >= 0.28 && right_room >= 0.28 && apex_flux >= 90.0 {
        three_way_apex_sectors(fan, prim_anchor, fan_len, rng)
    } else {
        two_way_apex_sectors(fan, left_room, right_room, fan_len, rng)
    }
}

/// Splits a wide cape three ways: a primary sector centred near `prim_anchor` with a flanking
/// sector on each side. Returns right flank, left flank, primary.
fn three_way_apex_sectors(fan: &CoastalFanArc, prim_anchor: f64, fan_len: f64, rng: &mut Prng) -> Vec<ApexSector> {
    let fan_min = fan.fan_min;
    let fan_max = fan.fan_max;
    let fan_mid = 0.5 * (fan_min + fan_max);
    let fan_span = (fan_max - fan_min).max(0.30);
    let min_flank = (fan_span * 0.23).max(0.22);
    let c_lo_bound = fan_min + min_flank + 0.14;
    let c_hi_bound = fan_max - min_flank - 0.14;
    let c_center = if c_lo_bound < c_hi_bound {
        prim_anchor.clamp(c_lo_bound, c_hi_bound)
    } else {
        fan_mid
    };
    let c_half = (fan_span * 0.16).clamp(0.14, 0.26);
    let b_r = (c_center - c_half).max(fan_min + min_flank);
    let b_l = (c_center + c_half).min(fan_max - min_flank);
    let h_gap = (fan_span * 0.055).clamp(0.05, 0.10);

    let r_lo = fan_min;
    let r_hi = (b_r - h_gap).max(r_lo + 0.08);
    let c_lo = (b_r + h_gap).min(b_l - 0.08);
    let c_hi = (b_l - h_gap).max(c_lo + 0.08);
    let l_lo = (b_l + h_gap).min(fan_max - 0.08);
    let l_hi = fan_max;

    let prim_share = 0.46 + 0.08 * rng.next_unit();
    let rem_share = 1.0 - prim_share;
    let r_span = (r_hi - r_lo).max(0.08);
    let l_span = (l_hi - l_lo).max(0.08);
    let r_share = rem_share * (r_span / (r_span + l_span));
    let l_share = rem_share - r_share;

    let (r_ang, r_dist) = fan.best_target_in_sector(r_lo, r_hi, rng.next_unit() - 0.5, fan_len);
    let (c_ang, c_dist) = fan.best_target_in_sector(c_lo, c_hi, rng.next_unit() - 0.5, fan_len);
    let (l_ang, l_dist) = fan.best_target_in_sector(l_lo, l_hi, rng.next_unit() - 0.5, fan_len);

    vec![
        ApexSector { ang_min: r_lo, ang_max: r_hi, target_angle: r_ang, ray_dist_m: r_dist, flux_share: r_share, is_primary: false },
        ApexSector { ang_min: l_lo, ang_max: l_hi, target_angle: l_ang, ray_dist_m: l_dist, flux_share: l_share, is_primary: false },
        ApexSector { ang_min: c_lo, ang_max: c_hi, target_angle: c_ang, ray_dist_m: c_dist, flux_share: prim_share, is_primary: true },
    ]
}

/// Splits the fan two ways, the primary taking the side with less room (`left_room`/`right_room`
/// either side of its anchor) and the flank the wider cape wing. Returns flank, primary.
fn two_way_apex_sectors(fan: &CoastalFanArc, left_room: f64, right_room: f64, fan_len: f64, rng: &mut Prng) -> Vec<ApexSector> {
    let fan_min = fan.fan_min;
    let fan_max = fan.fan_max;
    let fan_span = (fan_max - fan_min).max(0.30);
    let prim_is_right = left_room >= right_room;
    let oblique = right_room.min(left_room) < fan_span * 0.30;
    let prim_frac = if oblique { 0.33 + 0.07 * rng.next_unit() } else { 0.44 + 0.08 * rng.next_unit() };
    let h_gap = (fan_span * 0.07).clamp(0.05, 0.12);

    let (p_lo, p_hi, f_lo, f_hi) = if prim_is_right {
        let split = fan_min + fan_span * prim_frac;
        (fan_min, (split - h_gap).max(fan_min + 0.08), (split + h_gap).min(fan_max - 0.08), fan_max)
    } else {
        let split = fan_max - fan_span * prim_frac;
        ((split + h_gap).min(fan_max - 0.08), fan_max, fan_min, (split - h_gap).max(fan_min + 0.08))
    };
    let prim_share = if (f_hi - f_lo) > 0.85 {
        0.50 + 0.06 * rng.next_unit()
    } else {
        0.55 + 0.09 * rng.next_unit()
    };
    let (f_ang, f_dist) = fan.best_target_in_sector(f_lo, f_hi, rng.next_unit() - 0.5, fan_len);
    let (p_ang, p_dist) = fan.best_target_in_sector(p_lo, p_hi, rng.next_unit() - 0.5, fan_len);

    vec![
        ApexSector { ang_min: f_lo, ang_max: f_hi, target_angle: f_ang, ray_dist_m: f_dist, flux_share: 1.0 - prim_share, is_primary: false },
        ApexSector { ang_min: p_lo, ang_max: p_hi, target_angle: p_ang, ray_dist_m: p_dist, flux_share: prim_share, is_primary: true },
    ]
}

/// Where a distributary splits mid-fan: the point, its heading there, and the sector it may spread over.
#[derive(Clone, Copy)]
pub struct FanSplit {
    pub end_pt: Point2D,
    pub end_heading: f64,
    pub ang_min: f64,
    pub ang_max: f64,
}

/// Partitions a mid-fan arm sector `[ang_min, ang_max]` into two well-separated child sectors
/// (`>= 12°..24°` gap) validated against real rendered coastlines via `raycast_sector_from`.
pub fn split_midfan_sectors(
    surf: &HydroSurface<'_>,
    split: FanSplit,
    rem_fallback: f64,
    max_ray: f64,
    mouth_wid: i32,
    is_primary: bool,
    rng: &mut Prng,
) -> ChildSplitPair {
    let FanSplit { end_pt, end_heading, ang_min, ang_max } = split;
    let sector_span = (ang_max - ang_min).abs();
    let mid_ang = 0.5 * (ang_min + ang_max) + (rng.next_unit() - 0.5) * sector_span * 0.14;
    let h_gap = (sector_span * 0.15).clamp(0.10, 0.21);
    let left_lo = ang_min;
    let left_hi = (mid_ang - h_gap).max(left_lo + 0.08);
    let right_lo = (mid_ang + h_gap).min(ang_max - 0.08);
    let right_hi = ang_max;

    let (left_ang, left_d) = raycast_sector_from(surf, end_pt, left_lo, left_hi, max_ray, mouth_wid)
        .unwrap_or((0.5 * (left_lo + left_hi), rem_fallback));
    let (right_ang, right_d) = raycast_sector_from(surf, end_pt, right_lo, right_hi, max_ray, mouth_wid)
        .unwrap_or((0.5 * (right_lo + right_hi), rem_fallback));

    let dom_share = 0.55 + 0.10 * rng.next_unit();
    let dom_is_left = if is_primary {
        angle_diff(left_ang, end_heading).abs() <= angle_diff(right_ang, end_heading).abs()
    } else {
        rng.next_unit() < 0.5
    };
    if dom_is_left {
        ChildSplitPair {
            dom_lo: left_lo,
            dom_hi: left_hi,
            dom_ang: left_ang,
            dom_dist: left_d,
            dom_share,
            sec_lo: right_lo,
            sec_hi: right_hi,
            sec_ang: right_ang,
            sec_dist: right_d,
        }
    } else {
        ChildSplitPair {
            dom_lo: right_lo,
            dom_hi: right_hi,
            dom_ang: right_ang,
            dom_dist: right_d,
            dom_share,
            sec_lo: left_lo,
            sec_hi: left_hi,
            sec_ang: left_ang,
            sec_dist: left_d,
        }
    }
}

/// The course asked of one distributary: where and which way it starts, the bearing it makes for and
/// the sector it must keep to, its expected length and width, and how it wanders.
#[derive(Clone, Copy)]
pub struct ArmCourse {
    pub start: Point2D,
    pub start_heading: f64,
    pub target_angle: f64,
    pub ang_min: f64,
    pub ang_max: f64,
    pub expected_len_m: f64,
    pub arm_w_m: f64,
    pub seek_shore: bool,
    pub calm_factor: f64,
}
