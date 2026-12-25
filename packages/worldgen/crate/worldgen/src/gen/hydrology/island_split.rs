//! Coupled clearance-conserving mid-river island splits: a teardrop island with the main thalweg
//! on one side and a secondary channel on the other.

use super::bank_polygons::{build_streamlined_island, teardrop_envelope};
use super::branching_braid::{quintic_bell, unit_normal_at, SplitReach};
use super::terrain_surface::HydroSurface;
use crate::core::{Prng, RiverChannel, RiverChannelKind};
use crate::gen::spline::Point2D;
use crate::jsb::Float32Array;

/// The shape of one island split along the original spine of its reach.
struct IslandSplit<'a> {
    surf: &'a HydroSurface<'a>,
    orig_spine: &'a [Point2D],
    isl_half_w: f64,
    isl_salt: f64,
    /// +1 => secondary LEFT, main RIGHT
    side_sign: f64,
    main_scale: f64,
    sec_scale: f64,
}

/// One station across an island split: the shifted main thalweg, the secondary channel centre
/// and width, and the outer bank half-widths measured from the shifted thalweg.
struct SplitStation {
    p_main: Point2D,
    p_sec: Point2D,
    side_width: f64,
    bank_hw: (f64, f64),
}

/// An island split: the island's ring, the secondary channel round it, and the trunk's
/// `(left, right)` half-widths at each vertex of the split.
pub(super) type BuiltIslandSplit = (Vec<Point2D>, RiverChannel, Vec<(f64, f64)>);

/// Builds a coupled clearance-conserving island split:
/// 1. Builds the smooth pinned-tip teardrop island FIRST (`>= 24` stations, zero prow chop).
/// 2. Derives BOTH outer banks directly from `island_edge + channel_width` (`>= 0.28 * w_orig`
///    everywhere!) with `C²` quintic end ramps -> mathematically impossible to pinch shut!
/// 3. Shifts `pts[start..=end]` strictly along the open-water main thalweg and returns exact
///    `(left_hw, right_hw)` measured from the shifted `pts` so the trunk sweeps as ONE continuous ribbon!
pub(super) fn build_coupled_island_split(
    surf: &HydroSurface<'_>,
    pts: &mut [Point2D],
    reach: SplitReach<'_>,
    island_w_m: f64,
    nav_threshold: f64,
    rng: &mut Prng,
) -> Option<BuiltIslandSplit> {
    let SplitReach { flux, widths, start, end } = reach;
    let seg_n = end - start + 1;
    let side_sign = if rng.next_unit() < 0.5 { 1.0 } else { -1.0 }; // +1 => secondary LEFT, main RIGHT
    let sec_share = 0.28 + 0.16 * rng.next_unit();
    let main_share = 1.0 - sec_share;
    let main_scale = main_share.sqrt().max(0.68);
    let sec_scale = sec_share.sqrt().max(0.46);
    let isl_salt = rng.next_unit() * 61.0;

    let orig_spine: Vec<Point2D> = pts[start..=end].to_vec();
    let isl_half_w = island_w_m * 0.44;
    // Island spans interior `[1..seg_n-1]` along `orig_spine` (centered at offset 0.0 -> perfectly coupled!).
    let island_ring = build_streamlined_island(surf, &orig_spine[1..seg_n - 1], 0.0, isl_half_w, isl_salt);
    if island_ring.len() < 8 {
        return None;
    }
    let split = IslandSplit { surf, orig_spine: &orig_spine, isl_half_w, isl_salt, side_sign, main_scale, sec_scale };

    let mut main_shifted = Vec::with_capacity(seg_n);
    let mut side_pts = Vec::with_capacity(seg_n);
    let mut side_flux = Vec::with_capacity(seg_n);
    let mut side_widths = Vec::with_capacity(seg_n);
    let mut bank_ov = Vec::with_capacity(seg_n);

    for k in 0..seg_n {
        let idx = start + k;
        let station = split.station(k, widths[idx])?;
        main_shifted.push(station.p_main);
        side_pts.push(station.p_sec);
        side_flux.push(flux[idx] * sec_share);
        side_widths.push(station.side_width);
        bank_ov.push(station.bank_hw);
    }

    // Shift `pts[start..=end]` along open-water main thalweg BEFORE polygon sweeping!
    pts[start..=end].copy_from_slice(&main_shifted);

    let channel = pack_island_split_channel(&side_pts, &side_flux, &side_widths, nav_threshold);
    Some((island_ring, channel, bank_ov))
}

impl IslandSplit<'_> {
    /// Lays out station `k` (river width `w_orig` there); `None` if either channel centre would
    /// leave dry land.
    fn station(&self, k: usize, w_orig: f64) -> Option<SplitStation> {
        let (surf, orig_spine, isl_half_w, side_sign) = (self.surf, self.orig_spine, self.isl_half_w, self.side_sign);
        let seg_n = orig_spine.len();
        let u = k as f64 / (seg_n - 1) as f64;
        let p = orig_spine[k];
        let (nx, ny) = unit_normal_at(surf, orig_spine, k);
        let bell = quintic_bell(u);

        // Evaluate exact coupled island half-width at this station (`u_isl` maps `[1..seg_n-1]` to `[0..1]`).
        let isl_hw_k = if k == 0 || k + 1 == seg_n {
            0.0
        } else {
            let u_isl = (k - 1) as f64 / (seg_n - 3).max(1) as f64;
            let wob = 1.0 + 0.08 * surf.bank_roughness(p[0], p[1], (isl_half_w * 5.0).max(450.0), self.isl_salt);
            // Add +12% safety margin for Chaikin curve inflation so banks NEVER graze the island!
            isl_half_w * teardrop_envelope(u_isl) * wob * 1.12
        };

        // Guaranteed non-pinching channel widths everywhere along `[0..1]` (`>= 0.28 * w_orig`!).
        let w_main = (w_orig * self.main_scale).max(w_orig * 0.56).max(20.0);
        let w_sec = (w_orig * self.sec_scale).max(w_orig * 0.34).max(16.0);

        // Outer bank signed lateral positions from `orig_spine` (`+` = left, `-` = right).
        let d_left_split = isl_hw_k + if side_sign > 0.0 { w_sec } else { w_main };
        let d_right_split = -(isl_hw_k + if side_sign > 0.0 { w_main } else { w_sec });
        let d_outer_left = (0.5 * w_orig * (1.0 - bell) + d_left_split * bell).max(isl_hw_k + (0.28 * w_orig).max(14.0) * bell);
        let d_outer_right = (-0.5 * w_orig * (1.0 - bell) + d_right_split * bell).min(-(isl_hw_k + (0.28 * w_orig).max(14.0) * bell));

        // Open-water main thalweg & secondary channel centers (strictly midway between island & outer bank!).
        let (d_main_raw, d_sec_raw) = if side_sign > 0.0 {
            (0.5 * (d_outer_right - isl_hw_k), 0.5 * (isl_hw_k + d_outer_left))
        } else {
            (0.5 * (isl_hw_k + d_outer_left), 0.5 * (d_outer_right - isl_hw_k))
        };
        let d_main = if k == 0 || k + 1 == seg_n { 0.0 } else { d_main_raw * bell + d_main_raw * (1.0 - bell) * 0.5 };
        let d_sec = if k == 0 || k + 1 == seg_n { 0.0 } else { d_sec_raw * bell + d_sec_raw * (1.0 - bell) * 0.5 };

        let p_main = if k == 0 || k + 1 == seg_n { p } else { surf.offset_m(p, nx * d_main, ny * d_main) };
        let p_sec = if k == 0 || k + 1 == seg_n { p } else { surf.offset_m(p, nx * d_sec, ny * d_sec) };
        if k > 0 && k + 1 < seg_n
            && (!surf.is_strictly_inland(p_main, surf.nearest_cell(p_main[0], p_main[1], 0))
                || !surf.is_strictly_inland(p_sec, surf.nearest_cell(p_sec[0], p_sec[1], 0))) {
            return None;
        }

        // Bank half-widths measured directly from shifted `p_main` -> reconstructs exact smooth outer banks!
        let lhw_from_main = (d_outer_left - d_main).max(w_orig * 0.25);
        let rhw_from_main = (d_main - d_outer_right).max(w_orig * 0.25);
        Some(SplitStation {
            p_main,
            p_sec,
            side_width: (w_sec * (0.5 + 0.5 * bell)).max(14.0),
            bank_hw: (lhw_from_main, rhw_from_main),
        })
    }
}

/// Packs the secondary channel around an island as an `IslandSplit` river channel.
fn pack_island_split_channel(side_pts: &[Point2D], side_flux: &[f64], side_widths: &[f64], nav_threshold: f64) -> RiverChannel {
    let seg_n = side_pts.len();
    let mut coords_f32 = Vec::with_capacity(seg_n * 2);
    for p in side_pts {
        coords_f32.push(p[0] as f32);
        coords_f32.push(p[1] as f32);
    }
    let avg_sec_flux = side_flux.iter().sum::<f64>() / seg_n as f64;
    RiverChannel {
        kind: RiverChannelKind::IslandSplit,
        coordinates: Float32Array::from(coords_f32),
        discharge_at_vertex: Float32Array::from(side_flux.iter().map(|&v| v as f32).collect::<Vec<_>>()),
        width_meters_at_vertex: Float32Array::from(side_widths.iter().map(|&v| v as f32).collect::<Vec<_>>()),
        mouth_blend_at_vertex: None,
        mouth_waterbody_id: -1,
        mouth_opening_span: None,
        navigable: avg_sec_flux >= nav_threshold,
    }
}
