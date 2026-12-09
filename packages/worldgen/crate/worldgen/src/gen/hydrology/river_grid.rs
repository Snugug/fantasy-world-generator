//! Fast uniform spatial grid for river polylines: neck-cutoff detection, confluence vertex lookup,
//! and cross-river intersection checks.

use super::terrain_surface::{closest_point_on_segment, segments_cross, HydroSurface};
use crate::core::GeoBounds;
use crate::gen::spline::Point2D;

#[derive(Clone, Copy, Debug)]
pub struct RiverSegmentRef {
    pub river_idx: usize,
    pub seg_idx: usize,
    pub p0: Point2D,
    pub p1: Point2D,
}

pub struct RiverSpatialGrid {
    min_lon: f64,
    min_lat: f64,
    inv_dx: f64,
    inv_dy: f64,
    cols: usize,
    rows: usize,
    buckets: Vec<Vec<RiverSegmentRef>>,
}

impl RiverSpatialGrid {
    pub fn new(bounds: &GeoBounds, cols: usize, rows: usize) -> Self {
        let cols = cols.max(8);
        let rows = rows.max(8);
        let span_lon = (bounds.max_lon - bounds.min_lon).max(1e-4);
        let span_lat = (bounds.max_lat - bounds.min_lat).max(1e-4);
        Self {
            min_lon: bounds.min_lon,
            min_lat: bounds.min_lat,
            inv_dx: cols as f64 / span_lon,
            inv_dy: rows as f64 / span_lat,
            cols,
            rows,
            buckets: vec![Vec::new(); cols * rows],
        }
    }

    #[inline]
    fn cell_range(&self, a: Point2D, b: Point2D) -> (usize, usize, usize, usize) {
        let x0 = ((a[0].min(b[0]) - self.min_lon) * self.inv_dx).floor().clamp(0.0, (self.cols - 1) as f64) as usize;
        let x1 = ((a[0].max(b[0]) - self.min_lon) * self.inv_dx).floor().clamp(0.0, (self.cols - 1) as f64) as usize;
        let y0 = ((a[1].min(b[1]) - self.min_lat) * self.inv_dy).floor().clamp(0.0, (self.rows - 1) as f64) as usize;
        let y1 = ((a[1].max(b[1]) - self.min_lat) * self.inv_dy).floor().clamp(0.0, (self.rows - 1) as f64) as usize;
        (x0, x1, y0, y1)
    }

    pub fn insert_polyline(&mut self, river_idx: usize, pts: &[Point2D]) {
        for i in 0..pts.len().saturating_sub(1) {
            let p0 = pts[i];
            let p1 = pts[i + 1];
            let sref = RiverSegmentRef { river_idx, seg_idx: i, p0, p1 };
            let (x0, x1, y0, y1) = self.cell_range(p0, p1);
            for gy in y0..=y1 {
                for gx in x0..=x1 {
                    self.buckets[gy * self.cols + gx].push(sref);
                }
            }
        }
    }

    /// Finds the nearest already-registered parent river segment/vertex to `target` within `max_dist_m`.
    pub fn find_nearest_parent(
        &self,
        surf: &HydroSurface<'_>,
        target: Point2D,
        max_dist_m: f64,
    ) -> Option<(usize, usize, Point2D, f64)> {
        let d_lon = max_dist_m / surf.m_per_deg_lon(target[1]);
        let d_lat = max_dist_m / surf.m_per_deg_lat;
        let (x0, x1, y0, y1) = self.cell_range([target[0] - d_lon, target[1] - d_lat], [target[0] + d_lon, target[1] + d_lat]);
        let mut best: Option<(usize, usize, Point2D, f64)> = None;
        for gy in y0..=y1 {
            for gx in x0..=x1 {
                for &seg in &self.buckets[gy * self.cols + gx] {
                    let pt = closest_point_on_segment(target, seg.p0, seg.p1);
                    let d = surf.dist_m(target, pt);
                    if d <= max_dist_m && best.is_none_or(|(_, _, _, bd)| d < bd) {
                        let d0 = surf.dist_m(target, seg.p0);
                        let d1 = surf.dist_m(target, seg.p1);
                        let v_idx = if d0 <= d1 { seg.seg_idx } else { seg.seg_idx + 1 };
                        let snap = if d0 <= d1 { seg.p0 } else { seg.p1 };
                        best = Some((seg.river_idx, v_idx, snap, d));
                    }
                }
            }
        }
        best
    }

    /// True if segment `a -> b` crosses any registered segment of `river_idx` (except segments incident to `ignore_v`).
    pub fn crosses_river(&self, a: Point2D, b: Point2D, river_idx: usize, ignore_v: usize) -> bool {
        let (x0, x1, y0, y1) = self.cell_range(a, b);
        for gy in y0..=y1 {
            for gx in x0..=x1 {
                for &seg in &self.buckets[gy * self.cols + gx] {
                    if seg.river_idx != river_idx {
                        continue;
                    }
                    if seg.seg_idx.abs_diff(ignore_v) <= 2 || (seg.seg_idx + 1).abs_diff(ignore_v) <= 2 {
                        continue;
                    }
                    if segments_cross(a, b, seg.p0, seg.p1) {
                        return true;
                    }
                }
            }
        }
        false
    }

    /// True if point `p` comes within `min_dist_m` of any OTHER registered river.
    pub fn too_close_to_other_river(&self, surf: &HydroSurface<'_>, p: Point2D, min_dist_m: f64) -> bool {
        let d_lon = min_dist_m / surf.m_per_deg_lon(p[1]);
        let d_lat = min_dist_m / surf.m_per_deg_lat;
        let (x0, x1, y0, y1) = self.cell_range([p[0] - d_lon, p[1] - d_lat], [p[0] + d_lon, p[1] + d_lat]);
        for gy in y0..=y1 {
            for gx in x0..=x1 {
                for &seg in &self.buckets[gy * self.cols + gx] {
                    let pt = closest_point_on_segment(p, seg.p0, seg.p1);
                    if surf.dist_m(p, pt) < min_dist_m {
                        return true;
                    }
                }
            }
        }
        false
    }
}

/// An abandoned horseshoe meander bend genuinely excised during Howard–Knutson neck cutoff.
#[derive(Clone, Debug)]
pub struct ExcisedOxbow {
    pub pts: Vec<Point2D>,
    pub width_m: f64,
}

/// Checks if a single polyline has a neck cutoff (two non-adjacent vertices separated by at least
/// `min_index_sep` coming closer than `cutoff_dist_m`), excises pinched loops cleanly, and returns
/// the excised horseshoe arcs so mature alluvial meanders form real detached oxbow lakes.
pub fn excise_neck_cutoffs(
    surf: &HydroSurface<'_>,
    pts: &mut Vec<Point2D>,
    flux: &mut Vec<f64>,
    widths: &mut Vec<f64>,
    cutoff_scale: f64,
) -> Vec<ExcisedOxbow> {
    let mut oxbows = Vec::new();
    let mut guard = 0usize;
    while pts.len() >= 14 && guard < 12 {
        guard += 1;
        let mut found: Option<(usize, usize)> = None;
        let n = pts.len();
        let min_sep = 6usize;
        'outer: for i in 1..n.saturating_sub(min_sep + 1) {
            let cut_m = (widths[i] * cutoff_scale).max(460.0);
            for j in (i + min_sep)..(n - 1) {
                if surf.dist_m(pts[i], pts[j]) < cut_m {
                    found = Some((i, j));
                    break 'outer;
                }
            }
        }
        let Some((i, j)) = found else { break };

        // Preserve substantial horseshoe bends (arc length >= 3.5x channel width, <= 45 vertices)
        // as real sediment-plugged crescent oxbow lakes detached from the newly straightened chute!
        let loop_slice = &pts[i..=j];
        let mut loop_len = 0.0;
        for w in loop_slice.windows(2) {
            loop_len += surf.dist_m(w[0], w[1]);
        }
        let avg_w = (widths[i] + widths[j]) * 0.5;
        if loop_slice.len() >= 7 && loop_slice.len() <= 48 && loop_len >= (avg_w * 4.0).max(1600.0) {
            // Trim ~16% from each neck end so alluvial plugs separate the crescent from the live channel.
            let trim = ((loop_slice.len() as f64) * 0.16).round().max(1.0) as usize;
            if loop_slice.len() > trim * 2 + 3 {
                let ox_pts = loop_slice[trim..loop_slice.len() - trim].to_vec();
                oxbows.push(ExcisedOxbow { pts: ox_pts, width_m: (avg_w * 0.84).clamp(32.0, 260.0) });
            }
        }

        // Keep monotonic flux across the cutoff seam
        let post_flux = flux[j].max(flux[i]);
        let mut next_pts = Vec::with_capacity(n - (j - i - 1));
        let mut next_flux = Vec::with_capacity(n - (j - i - 1));
        let mut next_widths = Vec::with_capacity(n - (j - i - 1));
        next_pts.extend_from_slice(&pts[..=i]);
        next_flux.extend_from_slice(&flux[..=i]);
        next_widths.extend_from_slice(&widths[..=i]);
        next_pts.extend_from_slice(&pts[j..]);
        for k in j..n {
            next_flux.push(flux[k].max(post_flux));
            next_widths.push(widths[k]);
        }
        *pts = next_pts;
        *flux = next_flux;
        *widths = next_widths;

        // Smooth 2 passes locally across the cutoff seam (keeping dry land)
        let seam = i;
        for _ in 0..2 {
            let lo = seam.saturating_sub(3).max(1);
            let hi = (seam + 3).min(pts.len().saturating_sub(2));
            let prev = pts.clone();
            for k in lo..=hi {
                let c = [
                    0.25 * prev[k - 1][0] + 0.5 * prev[k][0] + 0.25 * prev[k + 1][0],
                    0.25 * prev[k - 1][1] + 0.5 * prev[k][1] + 0.25 * prev[k + 1][1],
                ];
                if surf.is_dry_land(c[0], c[1], surf.nearest_cell(c[0], c[1], 0)) {
                    pts[k] = c;
                }
            }
        }
    }
    oxbows
}

/// Sweeps genuinely excised horseshoe loops into detached crescent oxbow lake water polygons
/// with tapered alluvial-plugged horns (never attached as stamps to straight trunks!).
pub fn sweep_excised_oxbow_polygons(
    surf: &HydroSurface<'_>,
    oxbows: &[ExcisedOxbow],
    live_pts: &[Point2D],
) -> Vec<crate::core::RiverWaterPolygon> {
    let mut polys = Vec::new();
    for ox in oxbows.iter().take(6) {
        let m = ox.pts.len();
        if m < 4 {
            continue;
        }
        // Keep only oxbows whose middle genuinely sits off the live channel (>= 1.2x width clear).
        let mid_pt = ox.pts[m / 2];
        let min_live_d = live_pts.iter().map(|&lp| surf.dist_m(mid_pt, lp)).fold(f64::INFINITY, f64::min);
        if min_live_d < (ox.width_m * 1.15).max(160.0) {
            continue;
        }
        let mut lhw = Vec::with_capacity(m);
        for k in 0..m {
            let u = k as f64 / (m - 1) as f64;
            let taper = (u * std::f64::consts::PI).sin().max(0.0).powf(0.65);
            lhw.push((ox.width_m * 0.5 * taper).max(6.0));
        }
        let blends = vec![0.0_f64; m];
        if let Some(poly) = super::bank_polygons::sweep_river_ribbon(surf, &ox.pts, &lhw, &lhw, &blends, 1, Vec::new()) {
            polys.push(poly);
        }
    }
    polys
}
