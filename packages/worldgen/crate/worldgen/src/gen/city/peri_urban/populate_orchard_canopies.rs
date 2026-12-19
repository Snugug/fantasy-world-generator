//! Populate orchard canopies (`OrchardCluster`, `ClippedParcel`, `nearest_on_seg`, `poly_perimeter`) for peri urban.

use super::build_peri_urban_belt_args::PeriUrbanBelt;
use super::split_poly_across_segments::clearance_boxes_of;
use crate::core::{encode_meter_polyline, CityWallSegment, WallMaterial};
use crate::gen::city::cadastral_fields::{inset_convex_poly, point_in_poly, polygon_stats, PolyStats, VoronoiParcelSeed};
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, rect_poly, Pt};
use std::f64::consts::PI;

/// `ClippedParcel['orchardCluster']` (`null`: `None`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OrchardCluster {
    A,
    B,
}

// 4. Pre-clip & split all valid exterior Voronoi parcel cells across roads, rivers, rails, and walls
#[derive(Clone, Debug)]
pub struct ClippedParcel {
    pub ci: usize,
    pub seed: VoronoiParcelSeed,
    pub raw_clipped: Vec<Pt>,
    pub poly: Vec<Pt>,
    pub stats: PolyStats,
    pub ang: f64,
    pub dist_river: f64,
    pub dist_road: f64,
    pub squeezed_between_rails: bool,
    pub orchard_cluster: Option<OrchardCluster>,
}

/// `railProximityInfo`'s result.
pub struct RailProximityInfo {
    pub min_dist: f64,
    pub squeezed_between_two_rails: bool,
}

pub(super) fn nearest_on_seg(px: f64, py: f64, ax: f64, ay: f64, bx: f64, by: f64) -> [f64; 3] {
    let dx = bx - ax;
    let dy = by - ay;
    let l2 = dx * dx + dy * dy;
    let t = if l2 > 1e-6 {
        f64::max(0.0, f64::min(1.0, ((px - ax) * dx + (py - ay) * dy) / l2))
    } else {
        0.0
    };
    let nx = ax + dx * t;
    let ny = ay + dy * t;
    let ex = px - nx;
    let ey = py - ny;
    [nx, ny, ex * ex + ey * ey]
}

pub fn poly_perimeter(poly: &[Pt]) -> f64 {
    let mut p = 0.0;
    let n = poly.len();
    for i in 0..n {
        let a = poly[i];
        let b = poly[(i + 1) % n];
        p += crate::math::len2(b[0] - a[0], b[1] - a[1]);
    }
    p
}

/// Where the trellis row at `v` enters and leaves the polygon, along the row.
fn row_span_at(local_pts: &[[f64; 2]], v: f64) -> (f64, f64) {
    let n = local_pts.len();
    let mut u_min = f64::INFINITY;
    let mut u_max = f64::NEG_INFINITY;
    for i in 0..n {
        let p0 = local_pts[i];
        let p1 = local_pts[(i + 1) % n];
        if (p0[1] <= v && p1[1] >= v) || (p1[1] <= v && p0[1] >= v) {
            let dy = p1[1] - p0[1];
            if dy.abs() < 1e-6 {
                if p0[0] < u_min {
                    u_min = p0[0];
                }
                if p0[0] > u_max {
                    u_max = p0[0];
                }
                if p1[0] < u_min {
                    u_min = p1[0];
                }
                if p1[0] > u_max {
                    u_max = p1[0];
                }
            } else {
                let t = (v - p0[1]) / dy;
                let u = p0[0] + t * (p1[0] - p0[0]);
                if u < u_min {
                    u_min = u;
                }
                if u > u_max {
                    u_max = u;
                }
            }
        }
    }
    (u_min, u_max)
}

impl PeriUrbanBelt<'_, '_> {
    /// Part of `buildPeriUrbanBelt`: `pushExteriorEnclosure`, `populateOrchardCanopies`, `polyPerimeter`,
    /// `corridorCount`, `corridorSplitBoxes`, `segmentCrossesCorridor` and what goes with them.
    pub fn populate_orchard_canopies_part(&mut self) {
        self.corridor_split_boxes = clearance_boxes_of(&self.corridor_segs);
    }

    /// `pushExteriorEnclosure(poly, sameClusterPolys, material = fenceMat)`: `poly` is the polygon of clipped
    /// cell `own_cell`, `same_cluster` the clipped cells whose polygons make `sameClusterPolys` (the TS skips
    /// `other === poly`, i.e. the cell itself).
    pub fn push_exterior_enclosure(&mut self, poly: &[Pt], own_cell: usize, same_cluster: &[usize], material: Option<WallMaterial>) {
        if poly.len() < 3 {
            return;
        }
        let material = material.unwrap_or(self.fence_mat);
        let n = poly.len();
        for i in 0..n {
            let a = poly[i];
            let b = poly[(i + 1) % n];
            let mx = (a[0] + b[0]) * 0.5;
            let my = (a[1] + b[1]) * 0.5;
            let mut shared = false;
            let mut oi = 0;
            while oi < same_cluster.len() && !shared {
                let other_cell = same_cluster[oi];
                oi += 1;
                if other_cell == own_cell {
                    continue;
                }
                let other = &self.clipped_cells[other_cell].poly;
                let on = other.len();
                for k in 0..on {
                    let c = other[k];
                    let d = other[(k + 1) % on];
                    if dist_point_to_segment_sq(mx, my, c[0], c[1], d[0], d[1]) < 42.0 {
                        shared = true;
                        break;
                    }
                }
            }
            if !shared {
                let id = self.enc_id;
                self.enc_id += 1;
                self.enclosures.push(CityWallSegment {
                    id,
                    coords: encode_meter_polyline(&[a, b]),
                    material,
                    thickness_meters: 1.05,
                    enclosure_rank: 0,
                    min_zoom: 7,
                    style_index: Some(self.style_index),
                    ruined: None,
                });
            }
        }
    }

    /// Edge-to-edge continuous parallel sun-facing vineyard trellises.
    fn populate_trellis_rows(&mut self, canopy_inset: &[Pt], c_stats: &PolyStats, axis_rad: f64) {
        let cos_a = f64::cos(axis_rad);
        let sin_a = f64::sin(axis_rad);
        // Project convex polygon into trellis-local (u along row, v across rows) frame and scanline-clip
        let local_pts: Vec<[f64; 2]> = canopy_inset
            .iter()
            .map(|p| {
                let dx = p[0] - c_stats.cx;
                let dy = p[1] - c_stats.cy;
                [dx * cos_a + dy * sin_a, -dx * sin_a + dy * cos_a]
            })
            .collect();
        let mut min_v = f64::INFINITY;
        let mut max_v = f64::NEG_INFINITY;
        for lp in &local_pts {
            if lp[1] < min_v {
                min_v = lp[1];
            }
            if lp[1] > max_v {
                max_v = lp[1];
            }
        }
        let span_v = max_v - min_v;
        if span_v < 5.0 {
            return;
        }
        let row_step = f64::max(6.8, f64::min(9.2, span_v / 16.0));
        let mut v = min_v + row_step * 0.5;
        while v <= max_v - row_step * 0.35 {
            let (u_min, u_max) = row_span_at(&local_pts, v);
            let row_len = u_max - u_min - 1.6;
            if row_len >= 5.5 {
                let u_mid = (u_min + u_max) * 0.5;
                let wx = c_stats.cx + u_mid * cos_a - v * sin_a;
                let wy = c_stats.cy + u_mid * sin_a + v * cos_a;
                self.push_canopy(&rect_poly(row_len, 3.1, axis_rad, wx, wy));
            }
            v += row_step;
        }
    }

    /// A complete orchard tree grid.
    fn populate_tree_grid(&mut self, canopy_inset: &[Pt], c_stats: &PolyStats, axis_rad: f64) {
        let cos_a = f64::cos(axis_rad);
        let sin_a = f64::sin(axis_rad);
        // Dense orderly fruit/olive/nut orchard grid filling 100% of the polygon evenly!
        let step = f64::max(9.0, f64::min(13.5, (c_stats.area / 145.0).sqrt()));
        let tree_r = f64::max(3.6, f64::min(5.1, step * 0.42));
        let mut min_u = f64::INFINITY;
        let mut max_u = f64::NEG_INFINITY;
        let mut min_v = f64::INFINITY;
        let mut max_v = f64::NEG_INFINITY;
        for p in canopy_inset {
            let dx = p[0] - c_stats.cx;
            let dy = p[1] - c_stats.cy;
            let u = dx * cos_a + dy * sin_a;
            let v = -dx * sin_a + dy * cos_a;
            if u < min_u {
                min_u = u;
            }
            if u > max_u {
                max_u = u;
            }
            if v < min_v {
                min_v = v;
            }
            if v > max_v {
                max_v = v;
            }
        }
        // Every crown is `regularPoly(6, treeR, axisRad, tx, ty)`: the corner offsets are the same for the whole orchard.
        let mut crown_dx = [0.0; 6];
        let mut crown_dy = [0.0; 6];
        let mut crown: [Pt; 6] = [[0.0, 0.0]; 6];
        for i in 0..6 {
            let a = axis_rad + (i as f64 / 6.0) * PI * 2.0;
            crown_dx[i] = f64::cos(a) * tree_r;
            crown_dy[i] = f64::sin(a) * tree_r;
        }
        let mut ly = min_v + step * 0.45;
        while ly <= max_v - step * 0.3 {
            let mut lx = min_u + step * 0.45;
            while lx <= max_u - step * 0.3 {
                let tx = c_stats.cx + lx * cos_a - ly * sin_a;
                let ty = c_stats.cy + lx * sin_a + ly * cos_a;
                if point_in_poly(tx, ty, canopy_inset) {
                    for i in 0..6 {
                        crown[i][0] = tx + crown_dx[i];
                        crown[i][1] = ty + crown_dy[i];
                    }
                    self.push_canopy(&crown);
                }
                lx += step;
            }
            ly += step;
        }
    }

    /// 100% complete orchard tree grid OR edge-to-edge continuous parallel sun-facing vineyard trellises.
    pub fn populate_orchard_canopies(&mut self, poly: &[Pt], axis_rad: f64, is_trellis: bool) {
        let canopy_inset = inset_convex_poly(poly, if is_trellis { 2.8 } else { 3.2 });
        if canopy_inset.len() < 3 {
            return;
        }
        let c_stats = polygon_stats(&canopy_inset);
        if is_trellis {
            self.populate_trellis_rows(&canopy_inset, &c_stats, axis_rad);
        } else {
            self.populate_tree_grid(&canopy_inset, &c_stats, axis_rad);
        }
    }
}
