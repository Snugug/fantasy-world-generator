//! Orchard estate for rural site geometry.

use super::build_estate_voronoi::{BuildingShape, ParcelUse, LocalRect};
use super::fence_material_for_style::to_world;
use super::synthesize_rural_site_geometry::RuralSiteGeometry;
use crate::core::{encode_meter_polyline, AgrarianRegime, CityBuildingKind, CityGroundKind, CityWallSegment, TradeGood};
use crate::gen::city::cadastral_fields::{inset_convex_poly, point_in_poly, polygon_stats, PolyStats};
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, rect_poly, regular_poly, Pt};
use std::f64::consts::PI;

/// The direction the estate's rows run, with its cosine and sine.
#[derive(Clone, Copy)]
struct RowAxis {
    angle: f64,
    cos_s: f64,
    sin_s: f64,
}

/// Estate crop label & whether it is trellised; strictly match site.specialty (never mismatched!)
fn estate_crop(specialty: &str) -> (String, bool) {
    let sp_lower = specialty.to_lowercase();
    let has = |s: &str| sp_lower.contains(s);
    let estate_is_trellis = has("wine") || has("grape") || has("tea");
    let estate_label: String = if has("wine") || has("grape") {
        "Wine Vineyard".into()
    } else if has("olive") {
        "Olive Grove".into()
    } else if has("tea") {
        "Tea Plantation".into()
    } else if has("silk") || has("mulberry") {
        "Mulberry Grove".into()
    } else if has("apple") || has("cider") {
        "Apple Orchard".into()
    } else if has("date") {
        "Date Palm Grove".into()
    } else if has("pomegranate") {
        "Pomegranate Grove".into()
    } else if has("pepper") {
        "Pepper Grove".into()
    } else if has("cacao") {
        "Cacao Grove".into()
    } else if has("citrus") {
        "Citrus Orchard".into()
    } else {
        format!("{} Orchard", specialty)
    };
    (estate_label, estate_is_trellis)
}

impl<'a> RuralSiteGeometry<'a> {
    /// Synthesizes an orchard, vineyard, or grove estate with row plantings and manor buildings.
    pub(super) fn synthesize_orchard_estate(&mut self) {
        let site = self.site;
        let (r, ang, cos_a, sin_a) = (self.r, self.ang, self.cos_a, self.sin_a);
        let primary_good = self.primary_good;
        let site_type_label = self.site_type_label;
        let lane_a = to_world(-r * 1.12, 0.0, cos_a, sin_a);
        let lane_b = to_world(r * 1.12, 0.0, cos_a, sin_a);
        self.push_lane(&[lane_a, lane_b], 3.2, 11.0);
        let cells = self.build_estate_voronoi(40.0, r * 1.05, lane_a, lane_b, 0.35);
        let (estate_label, estate_is_trellis) = estate_crop(&site.specialty);
        let estate_good = primary_good.unwrap_or(TradeGood::Fruit);
        let solar_axis =
            if site.regime == AgrarianRegime::HillsideTerrace { ang } else { PI * 0.5 + self.rng.range(-0.12, 0.12) };
        let axis = RowAxis { angle: solar_axis, cos_s: f64::cos(solar_axis), sin_s: f64::sin(solar_axis) };
        for (ci, poly) in cells.iter().enumerate() {
            self.push_ground(
                poly, CityGroundKind::Orchard, 0.0, Some(&estate_label), Some(estate_good), Some(site_type_label),
            );
            self.push_exterior_fences(ci, &cells);

            let canopy_inset = inset_convex_poly(poly, if estate_is_trellis { 2.8 } else { 3.2 });
            if canopy_inset.len() < 3 {
                continue;
            }
            let c_stats = polygon_stats(&canopy_inset);
            if estate_is_trellis {
                self.push_trellis_rows(&canopy_inset, &c_stats, axis);
            } else {
                self.push_tree_grid(&canopy_inset, &c_stats, axis);
            }
        }
        // Estate house, fruit/wine/oil press-house, drying barn
        self.push_parcel(
            LocalRect { lx: 0.0, ly: 0.0, w: 56.0, d: 38.0, rot_offset: 0.0 }, CityGroundKind::Plaza, 0.0, true,
            ParcelUse {
                detail_label: Some("Press Court"), produce_good: primary_good, parcel_form: Some("Press court"),
            },
        );
        self.push_building(
            LocalRect { lx: -14.0, ly: 2.0, w: 20.0, d: 14.0, rot_offset: 0.0 }, CityBuildingKind::Residential,
            BuildingShape::Courtyard, 2, 0.0,
        );
        self.push_building(
            LocalRect { lx: 14.0, ly: 4.0, w: 22.0, d: 13.0, rot_offset: 0.0 }, CityBuildingKind::Brewery,
            BuildingShape::Rect, 2, 1.0,
        );
        self.push_building(
            LocalRect { lx: 12.0, ly: -11.0, w: 16.0, d: 10.0, rot_offset: 0.0 }, CityBuildingKind::Barn,
            BuildingShape::Rect, 1, 2.0,
        );
    }

    /// Only draw perimeter fence along exterior edges (never windbreaks cutting through the contiguous grove!)
    fn push_exterior_fences(&mut self, ci: usize, cells: &[Vec<Pt>]) {
        let poly = &cells[ci];
        let n = poly.len();
        for ei in 0..n {
            let ea = poly[ei];
            let eb = poly[(ei + 1) % n];
            let mx = (ea[0] + eb[0]) * 0.5;
            let my = (ea[1] + eb[1]) * 0.5;
            let mut shared = false;
            for (oi, other) in cells.iter().enumerate() {
                if oi == ci {
                    continue;
                }
                let on = other.len();
                for k in 0..on {
                    let oc = other[k];
                    let od = other[(k + 1) % on];
                    if dist_point_to_segment_sq(mx, my, oc[0], oc[1], od[0], od[1]) < 49.0 {
                        shared = true;
                        break;
                    }
                }
                if shared {
                    break;
                }
            }
            if !shared {
                let id = self.wall_id;
                self.wall_id += 1;
                self.walls.push(CityWallSegment {
                    id,
                    coords: encode_meter_polyline(&[ea, eb]),
                    material: self.fence_mat,
                    thickness_meters: 1.05,
                    enclosure_rank: 0,
                    min_zoom: 7,
                    style_index: Some(self.style_idx),
                    ruined: None,
                });
            }
        }
    }

    /// Trellised crops: parallel canopy rows across the parcel, perpendicular spacing by its depth.
    fn push_trellis_rows(&mut self, canopy_inset: &[Pt], c_stats: &PolyStats, axis: RowAxis) {
        let RowAxis { angle: solar_axis, cos_s, sin_s } = axis;
        let local_pts: Vec<[f64; 2]> = canopy_inset
            .iter()
            .map(|p| {
                let dx = p[0] - c_stats.cx;
                let dy = p[1] - c_stats.cy;
                [dx * cos_s + dy * sin_s, -dx * sin_s + dy * cos_s]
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
        let row_step = crate::math::clamp_nan_hi(span_v / 14.0, 6.8, 9.2);
        let mut v = min_v + row_step * 0.5;
        while v <= max_v - row_step * 0.35 {
            let (u_min, u_max) = row_extent(&local_pts, v);
            let row_len = u_max - u_min - 1.6;
            if row_len >= 5.5 {
                let u_mid = (u_min + u_max) * 0.5;
                let wx = c_stats.cx + u_mid * cos_s - v * sin_s;
                let wy = c_stats.cy + u_mid * sin_s + v * cos_s;
                self.push_ground(
                    &rect_poly(row_len, 3.1, solar_axis, wx, wy), CityGroundKind::CanopyZone, 3.0, None, None, None,
                );
            }
            v += row_step;
        }
    }

    /// Orchard trees: a grid of round canopies inside the parcel.
    fn push_tree_grid(&mut self, canopy_inset: &[Pt], c_stats: &PolyStats, axis: RowAxis) {
        let RowAxis { angle: solar_axis, cos_s, sin_s } = axis;
        let step = crate::math::clamp_nan_hi((c_stats.area / 145.0).sqrt(), 9.0, 13.5);
        let tree_r = crate::math::clamp_nan_hi(step * 0.42, 3.6, 5.0);
        let mut min_u = f64::INFINITY;
        let mut max_u = f64::NEG_INFINITY;
        let mut min_v = f64::INFINITY;
        let mut max_v = f64::NEG_INFINITY;
        for p in canopy_inset {
            let dx = p[0] - c_stats.cx;
            let dy = p[1] - c_stats.cy;
            let u = dx * cos_s + dy * sin_s;
            let v = -dx * sin_s + dy * cos_s;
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
        let mut ly = min_v + step * 0.45;
        while ly <= max_v - step * 0.3 {
            let mut lx = min_u + step * 0.45;
            while lx <= max_u - step * 0.3 {
                let tx = c_stats.cx + lx * cos_s - ly * sin_s;
                let ty = c_stats.cy + lx * sin_s + ly * cos_s;
                if point_in_poly(tx, ty, canopy_inset) {
                    self.push_ground(
                        &regular_poly(6.0, tree_r, solar_axis, tx, ty), CityGroundKind::CanopyZone, 3.0, None, None, None,
                    );
                }
                lx += step;
            }
            ly += step;
        }
    }
}

/// The span along the row axis that the horizontal line at `v` covers inside the polygon.
fn row_extent(local_pts: &[[f64; 2]], v: f64) -> (f64, f64) {
    let ln = local_pts.len();
    let mut u_min = f64::INFINITY;
    let mut u_max = f64::NEG_INFINITY;
    for i in 0..ln {
        let p0 = local_pts[i];
        let p1 = local_pts[(i + 1) % ln];
        if (p0[1] <= v && p1[1] >= v) || (p1[1] <= v && p0[1] >= v) {
            let dy = p1[1] - p0[1];
            if dy.abs() < 1e-6 {
                u_min = f64::min(f64::min(u_min, p0[0]), p1[0]);
                u_max = f64::max(f64::max(u_max, p0[0]), p1[0]);
            } else {
                let u = p0[0] + ((v - p0[1]) / dy) * (p1[0] - p0[0]);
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
