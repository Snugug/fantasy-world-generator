//! Channel heads: where the ground's slope and drainage area are enough for running water to cut
//! a channel, so a river begins there and not where its discharge first reaches a drawing size.

use super::drain_order::{drain_order, DrainItem};
use super::major_basins::HydrologyMajorBasins;
use crate::core::{MeshGraph, WorldCells, WorldMeta};

/// The range of `(a/b)·S²` at mapped channel heads in Tennessee Valley, Marin County, California:
/// `a/b` is drainage area per unit contour width (m) and `S` the tangent of the local slope. No
/// channel head lies below 25 m (Montgomery & Dietrich 1992, Science 255:826; Dietrich et al.
/// 1993, J. Geol. 101:259, fig. 5).
const HEAD_AS2_RANGE_M: (f64, f64) = (25.0, 200.0);
/// Mean annual precipitation at that site (Dietrich et al. 1993, after Rantz 1968).
const HEAD_SITE_PRECIP_MM: f64 = 760.0;

/// The `(a/b)·S²` a channel needs to start where `precip_mm` falls: the geometric middle of the
/// field range, scaled inversely with precipitation as the saturation-overland-flow erosion
/// threshold is (Dietrich et al. 1993, eq. 3), so heads sit lower in dry country.
pub(super) fn head_threshold_m(precip_mm: f64) -> f64 {
    (HEAD_AS2_RANGE_M.0 * HEAD_AS2_RANGE_M.1).sqrt() * HEAD_SITE_PRECIP_MM / precip_mm.max(1.0)
}

/// Slope–area channel initiation: each dry cell where `(a/b)·S² >= head_threshold_m`, the
/// condition under which saturation overland flow erodes a channel (Montgomery & Dietrich 1992).
/// A channel runs wherever its ground meets it, whether or not its discharge is yet large.
pub fn channel_initiation_cells(
    mesh: &MeshGraph,
    cells: &WorldCells,
    meta: &WorldMeta,
    mb: &HydrologyMajorBasins,
    downhill: &[i32],
) -> Vec<bool> {
    let m_per_deg_lat = meta.planet_radius_meters * std::f64::consts::PI / 180.0;
    let mid_lat = ((meta.bounds.min_lat + meta.bounds.max_lat) * 0.5).to_radians();
    let map_area_m2 = (meta.bounds.max_lon - meta.bounds.min_lon) * m_per_deg_lat * mid_lat.cos().max(0.2)
        * (meta.bounds.max_lat - meta.bounds.min_lat)
        * m_per_deg_lat;
    let spacing_m = (map_area_m2 / mb.n.max(1) as f64).sqrt();
    let upstream = upstream_cell_counts(cells, mb, downhill);
    (0..mb.n)
        .map(|c| {
            let Ok(d) = usize::try_from(downhill[c]) else { return false };
            if cells.waterbody_id[c] != -1 || cells.elevation_meters[c] < 0.0 {
                return false;
            }
            let dx = (mesh.cell_lon[c] - mesh.cell_lon[d]) as f64 * m_per_deg_lat * (mesh.cell_lat[c] as f64).to_radians().cos();
            let dy = (mesh.cell_lat[c] - mesh.cell_lat[d]) as f64 * m_per_deg_lat;
            let slope = (cells.elevation_meters[c] - cells.elevation_meters[d]).max(0.0) as f64 / (dx * dx + dy * dy).sqrt().max(1.0);
            // A cell `spacing_m` wide drains `upstream` cells of `spacing_m²` each.
            upstream[c] * spacing_m * slope * slope >= head_threshold_m(cells.precip_mm[c] as f64)
        })
        .collect()
}

/// How many dry cells drain through each dry cell, itself included.
fn upstream_cell_counts(cells: &WorldCells, mb: &HydrologyMajorBasins, downhill: &[i32]) -> Vec<f64> {
    let mut count = vec![1.0_f64; mb.n];
    for item in drain_order(cells, mb) {
        let DrainItem::Cell { id: c, .. } = item else { continue };
        if let Ok(d) = usize::try_from(downhill[c]) {
            if cells.waterbody_id[d] == -1 {
                count[d] += count[c];
            }
        }
    }
    count
}

/// Where a channel begins on the straight leg `top -> next` below a summit, as a fraction of the
/// leg (`1.0`: not before `next`).
///
/// Nothing drains to a summit, so no channel starts on it. On the flank below, the ground a point
/// drains per unit contour width is its distance from the top (a plane's; a cone's is half that),
/// and the channel starts where that distance times the squared slope reaches the same field
/// threshold as every other head. `ground_m(t)` is the ground at fraction `t` of the leg, which
/// is `leg_m` long.
pub(super) fn head_fraction_below_summit(ground_m: impl Fn(f64) -> f64, leg_m: f64, precip_mm: f64) -> f64 {
    let need = head_threshold_m(precip_mm);
    let steps = ((leg_m / 100.0).ceil() as usize).clamp(1, 400);
    let step_m = leg_m / steps as f64;
    let mut above = ground_m(0.0);
    for k in 1..steps {
        let here = ground_m(k as f64 / steps as f64);
        let slope = ((above - here) / step_m).max(0.0);
        if k as f64 * step_m * slope * slope >= need {
            return k as f64 / steps as f64;
        }
        above = here;
    }
    1.0
}
