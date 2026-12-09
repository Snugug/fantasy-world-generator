//! Port of packages/generator/src/rural-site-geometry/farmstead.ts.

use super::build_estate_voronoi::BuildingShape;
use super::fence_material_for_style::to_world;
use super::synthesize_rural_site_geometry_args::RuralSiteGeometry;
use crate::core::{AgrarianRegime, CityBuildingKind, CityGroundKind};
use crate::gen::city::cadastral_fields::{
    bisect_convex_poly, inset_convex_poly, point_in_poly, polygon_stats, resolve_parcel_produce, slice_convex_poly_into_strips,
};
use crate::gen::city::geom_helpers::regular_poly;
use std::f64::consts::PI;

impl<'a> RuralSiteGeometry<'a> {
    /// Part of `synthesizeRuralSiteGeometry`: the case farmstead
    pub fn rural_site_geometry_farmstead(&mut self) {
        let site = self.site;
        let (r, ang, cos_a, sin_a) = (self.r, self.ang, self.cos_a, self.sin_a);
        let (biome, temp_c, precip) = (self.biome, self.temp_c, self.precip);
        let primary_good = self.primary_good;
        let lane_a = to_world(-r * 1.15, 0.0, cos_a, sin_a);
        let lane_b = to_world(r * 1.15, 0.0, cos_a, sin_a);
        self.push_lane(&[lane_a, lane_b], 3.4, 11.0);
        let cells = self.build_estate_voronoi(42.0, r * 1.08, lane_a, lane_b, 2.5);
        for (idx, poly) in cells.iter().enumerate() {
            let stats = polygon_stats(poly);
            let cell_ang = ang + (if idx % 2 == 0 { PI * 0.5 } else { 0.0 }) + self.rng.range(-0.18, 0.18);
            if site.regime == AgrarianRegime::RicePaddy {
                let basins = bisect_convex_poly(poly, 2.0, 2.2, &mut self.rng, 1050.0, 15.0);
                for (bi, b) in basins.iter().enumerate() {
                    let roll = self.rng.next();
                    let p = resolve_parcel_produce(CityGroundKind::Paddy, site.regime, site.style, biome, temp_c, precip, roll, None);
                    self.push_ground(b, CityGroundKind::Paddy, ((idx + bi) % 4) as f64, 9.0, Some(p.label), Some(p.good), None);
                }
            } else if site.regime == AgrarianRegime::ChinampaBeds {
                let beds = slice_convex_poly_into_strips(poly, ang, 3.0, 5.0);
                for (bi, b) in beds.iter().enumerate() {
                    let k = if bi % 2 == 0 { CityGroundKind::Paddy } else { CityGroundKind::Field };
                    let roll = self.rng.next();
                    let p = resolve_parcel_produce(k, site.regime, site.style, biome, temp_c, precip, roll, None);
                    self.push_ground(b, k, ((idx + bi) % 4) as f64, 9.0, Some(p.label), Some(p.good), None);
                }
            } else if site.regime == AgrarianRegime::HillsideTerrace {
                let bands = slice_convex_poly_into_strips(poly, ang, 3.0, 2.6);
                for (bi, b) in bands.iter().enumerate() {
                    let roll = self.rng.next();
                    let p = resolve_parcel_produce(CityGroundKind::Terrace, site.regime, site.style, biome, temp_c, precip, roll, None);
                    self.push_ground(b, CityGroundKind::Terrace, ((idx + bi) % 4) as f64, 9.0, Some(p.label), Some(p.good), None);
                    self.push_enclosure(b, 1.2, 12.0);
                }
            } else if site.regime == AgrarianRegime::BocagePaddocks {
                let k = if idx % 3 == 0 { CityGroundKind::Pasture } else { CityGroundKind::Field };
                let roll = self.rng.next();
                let p = resolve_parcel_produce(k, site.regime, site.style, biome, temp_c, precip, roll, None);
                self.push_ground(poly, k, (idx % 4) as f64, 9.0, Some(p.label), Some(p.good), None);
                self.push_enclosure(poly, 1.3, 12.0);
            } else if site.regime == AgrarianRegime::AgroforestryMilpa {
                let k = if idx % 4 == 0 { CityGroundKind::Orchard } else { CityGroundKind::Field };
                let roll = self.rng.next();
                let p = resolve_parcel_produce(k, site.regime, site.style, biome, temp_c, precip, roll, None);
                self.push_ground(poly, k, (idx % 4) as f64, 9.0, Some(p.label), Some(p.good), None);
                let inset = inset_convex_poly(poly, 10.0);
                if inset.len() >= 3 {
                    for t in 0..3 {
                        let tx = stats.cx + self.rng.range(-0.32, 0.32) * (stats.max_x - stats.min_x);
                        let ty = stats.cy + self.rng.range(-0.32, 0.32) * (stats.max_y - stats.min_y);
                        if point_in_poly(tx, ty, &inset) {
                            self.push_ground(&regular_poly(7.0, 7.5, t as f64, tx, ty), CityGroundKind::CanopyZone, 3.0, 11.0, None, None, None);
                        }
                    }
                }
            } else {
                // Organic furlongs sliced into 3-4 abutting ox-plough strips reflecting the farmstead's specialty
                let strips = slice_convex_poly_into_strips(poly, cell_ang, if stats.area > 12_000.0 { 4.0 } else { 3.0 }, 2.0);
                let roll = self.rng.next();
                let fallback_prod =
                    resolve_parcel_produce(CityGroundKind::Field, site.regime, site.style, biome, temp_c, precip, roll, None);
                let use_site_crop = idx % 3 != 2;
                let label: &str = if use_site_crop { &site.specialty } else { fallback_prod.label };
                let good = if use_site_crop { primary_good.unwrap_or(fallback_prod.good) } else { fallback_prod.good };
                for (si, s) in strips.iter().enumerate() {
                    self.push_ground(s, CityGroundKind::Field, ((idx + si) % 4) as f64, 9.0, Some(label), Some(good), Some(fallback_prod.form));
                }
            }
        }
        // Central farmstead compound: yard, farmhouse, great barn, granary/threshing shed
        self.push_parcel(0.0, 0.0, 64.0, 42.0, CityGroundKind::IndustrialYard, 0.0, true, 0.0, Some("Farmyard"), primary_good, Some("Farmyard"));
        self.push_building(-16.0, 4.0, 20.0, 14.0, CityBuildingKind::Residential, BuildingShape::L, 2, 0.0, 0.0);
        self.push_building(14.0, 6.0, 26.0, 14.0, CityBuildingKind::Barn, BuildingShape::Rect, 2, 1.0, 0.0);
        self.push_building(16.0, -12.0, 14.0, 11.0, CityBuildingKind::Barn, BuildingShape::Round, 2, 2.0, 0.0);
        self.push_building(-18.0, -12.0, 14.0, 10.0, CityBuildingKind::Workshop, BuildingShape::Rect, 1, 3.0, 0.0);
    }
}
