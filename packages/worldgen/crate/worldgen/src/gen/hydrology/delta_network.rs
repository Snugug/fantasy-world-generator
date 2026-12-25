//! Planar, world-grid-aware, non-crossing Nile / Mississippi-style river deltas: real coastal-fan
//! arc discovery, apex sector splitting (Cairo / Head of Passes), distributaries that leave each
//! fork at the measured delta bifurcation angle (`delta_fork`), enforced mouth spacing, and exact
//! shoreline spans.

use super::delta_arms::{grow_distributaries, ArmSpec, DeltaSite};
use super::delta_clearance::pick_seaward_apex_idx;
use super::delta_emit::finalize_and_emit_delta;
use super::delta_fan::{discover_coastal_fan_arc, DeltaSetting};
use super::delta_fork::fork_headings;
use super::delta_sectors::{build_apex_sectors, ApexSector};
use super::terrain_surface::HydroSurface;
use crate::core::{compute_river_width_meters, Prng, RiverChannel, RiverWaterPolygon};
use crate::gen::spline::Point2D;

pub struct DeltaResult {
    pub apex_idx: usize,
    pub main_tail_pts: Vec<Point2D>,
    pub main_tail_flux: Vec<f64>,
    pub main_tail_widths: Vec<f64>,
    pub main_tail_blends: Vec<f64>,
    pub main_opening_span: Option<[[f64; 2]; 2]>,
    pub channels: Vec<RiverChannel>,
    pub water_polygons: Vec<RiverWaterPolygon>,
}

/// Where the trunk first divides: its vertex, discharge, width and heading there, and the
/// direction and distance to where its own centerline meets the coast.
struct DeltaApex {
    idx: usize,
    pt: Point2D,
    flux: f64,
    width: f64,
    tangent: f64,
    shore_ang: f64,
    fan_len: f64,
}

/// The main stem a delta grows from: its centerline, with the flux and width at each vertex.
#[derive(Clone, Copy)]
pub struct ParentStem<'p> {
    pub pts: &'p [Point2D],
    pub flux: &'p [f64],
    pub parent_widths: &'p [f64],
}

/// Builds a Nile/Mississippi-style multi-island sinuous delta network across the discovered
/// seaward prograded coastal fan arc (strictly downstream of `last_conf`).
pub fn build_organic_delta(
    setting: DeltaSetting<'_>,
    stem: ParentStem<'_>,
    mouth_wid: i32,
    shore_pt: Point2D,
    last_conf: Option<usize>,
    nav_threshold: f64,
    rng: &mut Prng,
) -> Option<DeltaResult> {
    let ParentStem { pts, flux, parent_widths } = stem;
    let DeltaSetting { surf, world_grid, self_river_idx } = setting;
    if pts.len() < 12 {
        return None;
    }
    let apex = locate_delta_apex(surf, pts, flux, parent_widths, shore_pt, last_conf)?;
    let fan = discover_coastal_fan_arc(
        setting,
        apex.pt,
        apex.tangent,
        shore_pt,
        apex.fan_len,
        mouth_wid,
    );
    let sectors = build_apex_sectors(&fan, apex.tangent, apex.shore_ang, apex.fan_len, apex.flux, rng);
    let site = DeltaSite { surf, world_grid, self_river_idx, mouth_wid, shore_pt, fan_len: apex.fan_len };
    let queue = apex_arm_specs(&apex, sectors, root_collar(pts, parent_widths, &apex));
    let max_arms = if apex.flux >= 150.0 { 13 } else { 10 };
    let built = grow_distributaries(&site, queue, max_arms, rng);
    finalize_and_emit_delta(surf, pts, apex.idx, mouth_wid, nav_threshold, built, rng)
}

/// The delta apex: a delta-length upstream of the mouth (longer for larger rivers), strictly
/// downstream of the last tributary confluence so tributaries never meet a distributary, and at
/// least 7 km from the coast.
fn locate_delta_apex(
    surf: &HydroSurface<'_>,
    pts: &[Point2D],
    flux: &[f64],
    parent_widths: &[f64],
    shore_pt: Point2D,
    last_conf: Option<usize>,
) -> Option<DeltaApex> {
    let n = pts.len();
    let mouth_flux = *flux.last().unwrap_or(&0.0);
    let apex_dist_m = (surf.avg_cell_spacing_m * (2.0 + (mouth_flux / 240.0).clamp(0.0, 1.8))).clamp(22_000.0, 54_000.0);
    let min_apex_idx = last_conf.map(|c| c + 3).unwrap_or(5);
    let mut acc = 0.0;
    let mut idx = n - 2;
    while idx > min_apex_idx && acc < apex_dist_m {
        acc += surf.dist_m(pts[idx], pts[idx - 1]);
        idx -= 1;
    }
    if idx >= n - 4 || surf.dist_m(pts[idx], shore_pt) < 7_000.0 {
        return None;
    }
    let idx = pick_seaward_apex_idx(surf, pts, shore_pt, idx, min_apex_idx);
    let pt = pts[idx];
    let prev = if surf.dist_m(pts[idx - 1], pt) >= 30.0 { pts[idx - 1] } else { pts[idx.saturating_sub(2)] };
    let apex_flux = flux[idx].max(mouth_flux * 0.92);
    let width = parent_widths.get(idx).copied().unwrap_or_else(|| compute_river_width_meters(apex_flux, surf.map_width_km));
    let m_lon = surf.m_per_deg_lon(pt[1]);
    let (dx, dy) = ((shore_pt[0] - pt[0]) * m_lon, (shore_pt[1] - pt[1]) * surf.m_per_deg_lat);
    Some(DeltaApex {
        idx,
        pt,
        flux: apex_flux,
        width,
        tangent: ((pt[1] - prev[1]) * surf.m_per_deg_lat).atan2((pt[0] - prev[0]) * m_lon),
        shore_ang: dy.atan2(dx),
        fan_len: crate::math::len2(dx, dy).max(12_000.0),
    })
}

/// The trunk's last two vertices above the apex with their widths: the collar every apex arm is
/// welded to.
fn root_collar(pts: &[Point2D], parent_widths: &[f64], apex: &DeltaApex) -> Vec<(Point2D, f64)> {
    if apex.idx < 2 {
        return Vec::new();
    }
    (apex.idx - 2..apex.idx).map(|k| (pts[k], parent_widths.get(k).copied().unwrap_or(apex.width))).collect()
}

/// One arm per apex sector, all leaving the apex at the measured bifurcation angle around the
/// trunk's heading. Flanking arms come first and the primary last, so the primary is traced first.
fn apex_arm_specs(apex: &DeltaApex, sectors: Vec<ApexSector>, collar: Vec<(Point2D, f64)>) -> Vec<ArmSpec> {
    let heads = fork_headings(apex.tangent, &sectors.iter().map(|s| (s.target_angle, s.flux_share)).collect::<Vec<_>>());
    sectors
        .into_iter()
        .zip(heads)
        .map(|(sec, head)| ArmSpec {
            start: apex.pt,
            start_heading: head,
            target_angle: sec.target_angle,
            ang_min: sec.ang_min,
            ang_max: sec.ang_max,
            ray_dist_m: sec.ray_dist_m,
            flux: apex.flux * sec.flux_share,
            parent_end_w: if sec.is_primary { apex.width } else { (apex.width * sec.flux_share.powf(0.45)).min(apex.width * 0.86) },
            parent_collar: collar.clone(),
            depth: 1,
            is_primary: sec.is_primary,
            is_dominant: sec.is_primary,
            parent_idx: None,
        })
        .collect()
}
