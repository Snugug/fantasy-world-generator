//! Geomorphic ocean & lake outlet sculpting (physically scaled Savenije tidal estuaries,
//! drowned-valley dendritic rias, natural simple/lake mouths), exact `mouth_opening_span`
//! extraction for ALL widths, and continuous unified `RiverWaterPolygon` trunk sweeping.
//! NEVER mutates `pts`! All endpoint alignment and centerline pruning run strictly beforehand.

use super::bank_polygons::sweep_river_ribbon;
pub use super::delta_prograde::{classify_river_mouth, dry_coastal_slope};
use super::mouth_flare::MouthFlare;
use super::terrain_surface::HydroSurface;
use super::water_boundary_index::mouth_target_for_waterbody;
use crate::core::{Prng, RiverIslandKind, RiverMouthKind, RiverWaterPolygon};
use crate::gen::spline::Point2D;

pub struct OutletOutput {
    pub mouth_blends: Vec<f64>,
    pub mouth_opening_span: Option<[[f64; 2]; 2]>,
    pub water_polygons: Vec<RiverWaterPolygon>,
}

/// A main stem's two ends: whether a lake start was prepended and which lake it leaves, the water
/// it runs into, the kind of mouth, and the shore's outward normal there.
pub struct StemEnds {
    pub prepended_lake_start: bool,
    pub source_lake_wid: Option<i32>,
    pub mouth_wid: i32,
    pub mouth_kind: RiverMouthKind,
    pub shore_outward_normal: Option<[f64; 2]>,
}

/// What branching already laid over the trunk: the vertices its polygons cover, the bank widths it
/// overrides, and the islands it left in the trunk.
pub struct TrunkCover<'p> {
    pub poly_covered: &'p [bool],
    pub bank_overrides: &'p [Option<(f64, f64)>],
    pub trunk_islands: Vec<(Vec<Point2D>, RiverIslandKind)>,
}

/// Computes physically scaled Savenije estuary / ria / simple mouth widths & `mouth_blends`
/// (`pts.len() == mouth_blends.len()` ALWAYS!), emits `mouth_opening_span` for ALL ocean/lake
/// mouths, and sweeps continuous unified `RiverWaterPolygon` ribbons (starting trunk sweep at
/// `i = out_end` when `prepended_lake_start == true` to prevent lake-collar overpaint!).
pub fn build_outlets_and_trunk_polygons(
    surf: &HydroSurface<'_>,
    pts: &[Point2D],
    flux: &[f64],
    widths: &mut [f64],
    cover: TrunkCover<'_>,
    ends: StemEnds,
    rng: &mut Prng,
) -> OutletOutput {
    let TrunkCover { poly_covered, bank_overrides, trunk_islands } = cover;
    let StemEnds { prepended_lake_start, source_lake_wid, mouth_wid, mouth_kind, shore_outward_normal } = ends;
    let mouth_target = mouth_target_for_waterbody(&surf.state.waterbodies, mouth_wid);
    let source_target = source_lake_wid
        .map(|lwid| mouth_target_for_waterbody(&surf.state.waterbodies, lwid))
        .unwrap_or(1);
    let mouth_flux = *flux.last().unwrap_or(&0.0);
    let mut flare = MouthFlare::new(surf, pts, widths, bank_overrides, mouth_wid, mouth_kind);

    match mouth_kind {
        RiverMouthKind::Estuary => flare.flare_estuary(mouth_flux, rng),
        RiverMouthKind::Ria => flare.flare_ria(mouth_target, rng),
        RiverMouthKind::Simple | RiverMouthKind::Lake => flare.flare_simple(rng),
        RiverMouthKind::Confluence | RiverMouthKind::Delta => {}
    }

    let mouth_opening_span = flare.opening_span(mouth_wid, mouth_kind, shore_outward_normal);

    // 4. Sweep lake-outlet collar (`0..=out_end`), then start main trunk loop strictly at `i = out_end`
    //    so the trunk ribbon NEVER overpaints the lake-outlet collar!
    let mut water_polygons = Vec::new();
    let mut trunk_start_i = 0usize;
    if prepended_lake_start && pts.len() >= 4 {
        if let Some((poly, out_end)) = sweep_lake_outlet_collar(&flare, source_target) {
            water_polygons.push(poly);
            trunk_start_i = out_end;
        }
    }
    sweep_trunk_spans(&mut flare, poly_covered, trunk_islands, trunk_start_i, mouth_target, &mut water_polygons);
    water_polygons.extend(flare.extra_polys);

    OutletOutput {
        mouth_blends: flare.mouth_blends,
        mouth_opening_span,
        water_polygons,
    }
}

/// Sweeps the widened collar where a river leaves its source lake (about the first 1.8 km);
/// returns the ribbon and the point index the trunk sweep must start from.
fn sweep_lake_outlet_collar(flare: &MouthFlare<'_>, source_target: u8) -> Option<(RiverWaterPolygon, usize)> {
    let (surf, pts) = (flare.surf, flare.pts);
    let n = pts.len();
    let mut out_end = 2usize;
    let mut acc_d = 0.0;
    while out_end + 1 < n && acc_d < 1800.0 {
        acc_d += surf.dist_m(pts[out_end - 1], pts[out_end]);
        out_end += 1;
    }
    let mut ob = vec![0.0_f64; out_end + 1];
    let mut d0 = 0.0;
    for k in 0..=out_end {
        if k > 0 {
            d0 += surf.dist_m(pts[k - 1], pts[k]);
        }
        ob[k] = (1.0 - ((d0 - 110.0).max(0.0) / 1500.0)).clamp(0.0, 1.0);
    }
    let mut l_out = flare.left_hw[0..=out_end].to_vec();
    let mut r_out = flare.right_hw[0..=out_end].to_vec();
    l_out[0] = l_out[0].max(16.0) * 1.25;
    r_out[0] = r_out[0].max(16.0) * 1.25;
    let poly = sweep_river_ribbon(surf, &pts[0..=out_end], &l_out, &r_out, &ob, source_target, Vec::new())?;
    Some((poly, out_end))
}

/// Sweeps the trunk as one ribbon per run of uncovered, wide-enough points, handing each span the
/// islands that sit inside it (and the estuary shoals to the span that reaches the mouth).
fn sweep_trunk_spans(
    flare: &mut MouthFlare<'_>,
    poly_covered: &[bool],
    trunk_islands: Vec<(Vec<Point2D>, RiverIslandKind)>,
    trunk_start_i: usize,
    mouth_target: u8,
    water_polygons: &mut Vec<RiverWaterPolygon>,
) {
    let (surf, pts, bank_overrides) = (flare.surf, flare.pts, flare.bank_overrides);
    let n = pts.len();
    let mut remaining_trunk_islands = trunk_islands;
    let mut i = trunk_start_i;
    while i + 1 < n {
        let is_cov = poly_covered.get(i).copied().unwrap_or(false);
        let has_ov = bank_overrides.get(i).copied().flatten().is_some();
        if is_cov || (flare.widths[i] < 40.0 && !has_ov) {
            i += 1;
            continue;
        }
        let start = if i > trunk_start_i { i.saturating_sub(1) } else { i };
        let mut end = i + 1;
        while end + 1 < n
            && !poly_covered.get(end).copied().unwrap_or(false)
            && (flare.widths[end] >= 34.0 || bank_overrides.get(end).copied().flatten().is_some())
        {
            end += 1;
        }
        let span_end = (end + 1).min(n - 1);
        if span_end >= start + 2 {
            let is_mouth_span = span_end + 2 >= n;
            let mut isl = Vec::new();
            if !remaining_trunk_islands.is_empty() {
                claim_islands_in_span(&mut remaining_trunk_islands, &pts[start..=span_end], &mut isl);
            }
            if is_mouth_span {
                isl.extend(std::mem::take(&mut flare.shoal_islands));
            }
            if let Some(poly) = sweep_river_ribbon(
                surf,
                &pts[start..=span_end],
                &flare.left_hw[start..=span_end],
                &flare.right_hw[start..=span_end],
                &flare.mouth_blends[start..=span_end],
                mouth_target,
                isl,
            ) {
                water_polygons.push(poly);
            }
        }
        i = end.max(i + 1);
    }
}

/// Attach any coupled island-split islands whose footprint sits inside this trunk span!
fn claim_islands_in_span(
    remaining_trunk_islands: &mut Vec<(Vec<Point2D>, RiverIslandKind)>,
    span_pts: &[Point2D],
    isl: &mut Vec<(Vec<Point2D>, RiverIslandKind)>,
) {
    let span_min_x = span_pts.iter().map(|p| p[0]).fold(f64::INFINITY, f64::min) - 0.05;
    let span_max_x = span_pts.iter().map(|p| p[0]).fold(f64::NEG_INFINITY, f64::max) + 0.05;
    let span_min_y = span_pts.iter().map(|p| p[1]).fold(f64::INFINITY, f64::min) - 0.05;
    let span_max_y = span_pts.iter().map(|p| p[1]).fold(f64::NEG_INFINITY, f64::max) + 0.05;
    let mut keep_later = Vec::new();
    for (ring, kind) in remaining_trunk_islands.drain(..) {
        if let Some(&p0) = ring.first() {
            if p0[0] >= span_min_x && p0[0] <= span_max_x && p0[1] >= span_min_y && p0[1] <= span_max_y {
                isl.push((ring, kind));
            } else {
                keep_later.push((ring, kind));
            }
        }
    }
    *remaining_trunk_islands = keep_later;
}
