//! Gardens, orchards and siege-provision fields in the open pockets inside the walls.

use super::build_peri_urban_belt_args::PeriUrbanBelt;
use super::lay_out_intramural_plots::IntraScratch;
use super::populate_orchard_canopies::poly_perimeter;
use super::split_poly_across_segments::split_poly_across_segments;
use crate::core::CityGroundKind;
use crate::gen::city::cadastral_fields::{
    bisect_convex_poly, clip_polygon_half_plane, inset_convex_poly, point_in_poly, polygon_stats, PolyStats,
    VoronoiParcelSeed,
};
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, Pt};

/// A dry open pocket between the streets inside the walls.
struct IntraPocket {
    poly: Vec<Pt>,
    st: PolyStats,
    thickness: f64,
}

impl IntraScratch {
    /// Deduplicate overlapping split pockets from adjacent Voronoi seeds
    fn is_duplicate_pocket(&self, st: &PolyStats) -> bool {
        for prev in &self.placed_centers {
            if crate::math::len2(st.cx - prev[0], st.cy - prev[1]) < 14.0 {
                return true;
            }
        }
        false
    }

    /// Whether any urban building or landmark sits inside or right next to this intramural pocket
    fn pocket_has_building(&self, poly: &[Pt], st: &PolyStats) -> bool {
        let n = poly.len();
        for bc in &self.b_clear {
            if bc[0] + bc[2] < st.min_x || bc[0] - bc[2] > st.max_x || bc[1] + bc[2] < st.min_y || bc[1] - bc[2] > st.max_y {
                continue;
            }
            if point_in_poly(bc[0], bc[1], poly) {
                return true;
            }
            let r2 = bc[2] * bc[2];
            for ei in 0..n {
                let pa = poly[ei];
                let pb = poly[(ei + 1) % n];
                if dist_point_to_segment_sq(bc[0], bc[1], pa[0], pa[1], pb[0], pb[1]) < r2 {
                    return true;
                }
            }
        }
        false
    }
}

impl PeriUrbanBelt<'_, '_> {
    /// The dry, inset pocket left of `sub`, if it is big and thick enough and crosses no corridor.
    fn intramural_pocket(&self, sub: Vec<Pt>) -> Option<IntraPocket> {
        let dry_sub = self.trim_poly_to_dry_land(sub, 5.0);
        if dry_sub.len() < 3 {
            return None;
        }
        let poly = inset_convex_poly(&dry_sub, 1.6);
        if poly.len() < 3 {
            return None;
        }
        let st = polygon_stats(&poly);
        let intra_thickness = st.area / f64::max(1.0, poly_perimeter(&poly));
        if st.area < 950.0 || intra_thickness < 6.5 {
            return None;
        }
        if !self.is_poly_strictly_dry(&poly, 5.0) {
            return None;
        }
        if self.poly_crosses_corridor(&poly) {
            return None;
        }
        Some(IntraPocket { poly, st, thickness: intra_thickness })
    }

    /// Verify centroid AND every vertex stay strictly INSIDE the outer wall curtain!
    fn pocket_inside_wall(&self, poly: &[Pt], st: &PolyStats) -> bool {
        let center = self.center;
        let c_ang = f64::atan2(st.cy - center[1], st.cx - center[0]);
        let c_rad = crate::math::len2(st.cx - center[0], st.cy - center[1]);
        let c_wall_r = self.wall_r_at(c_ang);
        if c_wall_r <= 0.0 || c_rad >= c_wall_r - 5.0 {
            return false;
        }
        for v in poly {
            let va = f64::atan2(v[1] - center[1], v[0] - center[0]);
            let vr = crate::math::len2(v[0] - center[0], v[1] - center[1]);
            let vw = self.wall_r_at(va);
            if vw <= 0.0 || vr >= vw - 2.0 {
                return false;
            }
        }
        true
    }

    /// Plants the pocket as an orchard or vineyard, as garden plots, or as a field.
    fn plant_intramural_pocket(&mut self, pocket: IntraPocket, slot: usize) {
        let IntraPocket { poly, st, thickness: intra_thickness } = pocket;
        let r_roll = self.rng.next();
        // Only genuinely large walled open grounds (>= 3,200 m²) can hold an intramural orchard,
        // vineyard, or siege field; smaller urban pockets become vegetable or herb gardens only!
        let large_enough_for_orchard_or_field = st.area >= 3200.0 && intra_thickness >= 12.5;
        if self.orchard_ok && large_enough_for_orchard_or_field && r_roll < 0.34 {
            let roll = self.rng.next();
            let p = self.produce(CityGroundKind::Orchard, roll, true, false, false);
            self.push_ground(&poly, CityGroundKind::Orchard, slot % 4, Some(p.label), Some(p.good), Some("Intramural orchard"));
            self.push_enclosure(&poly, None);
            let is_trellis = p.is_trellis.unwrap_or(false);
            let axis = if is_trellis { self.orchards.vineyard_axis_rad } else { self.orchards.axis_a };
            self.populate_orchard_canopies(&poly, axis, is_trellis);
        } else if !large_enough_for_orchard_or_field || r_roll < 0.74 {
            let plots = if st.area > 5000.0 {
                bisect_convex_poly(&poly, 1.0, 2.0, self.rng, 1050.0, 15.0)
            } else {
                vec![poly]
            };
            for (pi, plot) in plots.iter().enumerate() {
                let roll = self.rng.next();
                let p = self.produce(CityGroundKind::Garden, roll, true, false, false);
                self.push_ground(
                    plot,
                    CityGroundKind::Garden,
                    (slot + pi) % 4,
                    Some(p.label),
                    Some(p.good),
                    Some("Intramural garden"),
                );
                self.push_enclosure(plot, None);
            }
        } else {
            let roll = self.rng.next();
            let p = self.produce_no_ctx(CityGroundKind::Field, roll);
            self.push_ground(&poly, CityGroundKind::Field, slot % 4, Some(p.label), Some(p.good), Some("Intramural field"));
            self.push_enclosure(&poly, None);
        }
    }

    /// One parcel per call (`placeIntramuralCell(ii)`).
    pub(super) fn place_intramural_cell(&mut self, sc: &mut IntraScratch, ii: usize, seed: VoronoiParcelSeed, raw: &[Pt]) {
        let center = self.center;
        let a = f64::atan2(seed.y - center[1], seed.x - center[0]);
        let w_r = self.wall_r_at(a) - 6.0;
        let core_r = f64::max(45.0, w_r * 0.46);
        if w_r - core_r < 28.0 {
            return;
        }
        let cos_a = f64::cos(a);
        let sin_a = f64::sin(a);
        // Clip strictly INSIDE the outer wall and OUTSIDE the dense civic core
        let mut base_poly = clip_polygon_half_plane(raw, center[0] + cos_a * core_r, center[1] + sin_a * core_r, cos_a, sin_a);
        if base_poly.len() < 3 {
            return;
        }
        base_poly = clip_polygon_half_plane(&base_poly, center[0] + cos_a * w_r, center[1] + sin_a * w_r, -cos_a, -sin_a);
        if base_poly.len() < 3 {
            return;
        }

        // Split cleanly against every street, road, river, and inner/outer wall curtain!
        let sub_polys = split_poly_across_segments(base_poly, &sc.intra_segs, &sc.intra_split_boxes, 550.0);

        for (sp, sub) in sub_polys.into_iter().enumerate() {
            let Some(pocket) = self.intramural_pocket(sub) else { continue };
            if !self.pocket_inside_wall(&pocket.poly, &pocket.st) {
                continue;
            }
            if sc.is_duplicate_pocket(&pocket.st) {
                continue;
            }
            if sc.pocket_has_building(&pocket.poly, &pocket.st) {
                continue;
            }
            sc.placed_centers.push([pocket.st.cx, pocket.st.cy]);
            self.plant_intramural_pocket(pocket, ii + sp);
        }
    }
}
