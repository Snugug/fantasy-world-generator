//! Farmstead for rural site geometry.

use crate::gen::city::cadastral_fields::resolve_parcel_produce::ParcelClimate;
use super::build_estate_voronoi::{BuildingShape, ParcelUse, LocalRect};
use super::fence_material_for_style::to_world;
use super::synthesize_rural_site_geometry::RuralSiteGeometry;
use crate::core::{AgrarianRegime, CityBuildingKind, CityGroundKind};
use crate::gen::city::cadastral_fields::{
    bisect_convex_poly, inset_convex_poly, point_in_poly, polygon_stats, resolve_parcel_produce, slice_convex_poly_into_strips,
    ParcelProduceInfo, PolyStats,
};
use crate::gen::city::geom_helpers::{regular_poly, Pt};
use std::f64::consts::PI;

impl<'a> RuralSiteGeometry<'a> {
    /// Synthesizes cadastral farmstead fields, access lane, and steading buildings.
    pub(super) fn synthesize_farmstead(&mut self) {
        let site = self.site;
        let (r, ang, cos_a, sin_a) = (self.r, self.ang, self.cos_a, self.sin_a);
        let primary_good = self.primary_good;
        let lane_a = to_world(-r * 1.15, 0.0, cos_a, sin_a);
        let lane_b = to_world(r * 1.15, 0.0, cos_a, sin_a);
        self.push_lane(&[lane_a, lane_b], 3.4, 11.0);
        let cells = self.build_estate_voronoi(42.0, r * 1.08, lane_a, lane_b, 2.5);
        for (idx, poly) in cells.iter().enumerate() {
            let stats = polygon_stats(poly);
            let cell_ang = ang + (if idx % 2 == 0 { PI * 0.5 } else { 0.0 }) + self.rng.range(-0.18, 0.18);
            if site.regime == AgrarianRegime::RicePaddy {
                self.push_paddy_basins(idx, poly);
            } else if site.regime == AgrarianRegime::ChinampaBeds {
                self.push_chinampa_beds(idx, poly);
            } else if site.regime == AgrarianRegime::HillsideTerrace {
                self.push_terrace_bands(idx, poly);
            } else if site.regime == AgrarianRegime::BocagePaddocks {
                self.push_bocage_paddock(idx, poly);
            } else if site.regime == AgrarianRegime::AgroforestryMilpa {
                self.push_milpa_plot(idx, poly, &stats);
            } else {
                self.push_open_field_furlong(idx, poly, &stats, cell_ang);
            }
        }
        // Central farmstead compound: yard, farmhouse, great barn, granary/threshing shed
        self.push_parcel(
            LocalRect { lx: 0.0, ly: 0.0, w: 64.0, d: 42.0, rot_offset: 0.0 }, CityGroundKind::IndustrialYard, 0.0,
            true,
            ParcelUse { detail_label: Some("Farmyard"), produce_good: primary_good, parcel_form: Some("Farmyard") },
        );
        self.push_building(
            LocalRect { lx: -16.0, ly: 4.0, w: 20.0, d: 14.0, rot_offset: 0.0 }, CityBuildingKind::Residential,
            BuildingShape::L, 2, 0.0,
        );
        self.push_building(
            LocalRect { lx: 14.0, ly: 6.0, w: 26.0, d: 14.0, rot_offset: 0.0 }, CityBuildingKind::Barn,
            BuildingShape::Rect, 2, 1.0,
        );
        self.push_building(
            LocalRect { lx: 16.0, ly: -12.0, w: 14.0, d: 11.0, rot_offset: 0.0 }, CityBuildingKind::Barn,
            BuildingShape::Round, 2, 2.0,
        );
        self.push_building(
            LocalRect { lx: -18.0, ly: -12.0, w: 14.0, d: 10.0, rot_offset: 0.0 }, CityBuildingKind::Workshop,
            BuildingShape::Rect, 1, 3.0,
        );
    }

    /// Draws the next roll and resolves what a parcel of `kind` grows on this farm.
    fn roll_parcel_produce(&mut self, kind: CityGroundKind) -> ParcelProduceInfo {
        let site = self.site;
        let roll = self.rng.next_unit();
        resolve_parcel_produce(
            kind, site.regime, site.style, self.biome, ParcelClimate { temp_c: self.temp_c, precip_mm: self.precip },
            roll, None,
        )
    }

    /// Rice paddy: the cell bisected into bunded basins.
    fn push_paddy_basins(&mut self, idx: usize, poly: &[Pt]) {
        let basins = bisect_convex_poly(poly, 2.0, 2.2, &mut self.rng, 1050.0, 15.0);
        for (bi, b) in basins.iter().enumerate() {
            let p = self.roll_parcel_produce(CityGroundKind::Paddy);
            self.push_ground(b, CityGroundKind::Paddy, ((idx + bi) % 4) as f64, Some(p.label), p.trade_good, None);
        }
    }

    /// Chinampas: alternating wet and dry raised beds along the site axis.
    fn push_chinampa_beds(&mut self, idx: usize, poly: &[Pt]) {
        let beds = slice_convex_poly_into_strips(poly, self.ang, 3.0, 5.0);
        for (bi, b) in beds.iter().enumerate() {
            let k = if bi % 2 == 0 { CityGroundKind::Paddy } else { CityGroundKind::Field };
            let p = self.roll_parcel_produce(k);
            self.push_ground(b, k, ((idx + bi) % 4) as f64, Some(p.label), p.trade_good, None);
        }
    }

    /// Hillside terraces: walled contour bands along the site axis.
    fn push_terrace_bands(&mut self, idx: usize, poly: &[Pt]) {
        let bands = slice_convex_poly_into_strips(poly, self.ang, 3.0, 2.6);
        for (bi, b) in bands.iter().enumerate() {
            let p = self.roll_parcel_produce(CityGroundKind::Terrace);
            self.push_ground(b, CityGroundKind::Terrace, ((idx + bi) % 4) as f64, Some(p.label), p.trade_good, None);
            self.push_enclosure(b, 1.2, 12.0);
        }
    }

    /// Bocage: the whole cell as one hedged paddock, every third one pasture.
    fn push_bocage_paddock(&mut self, idx: usize, poly: &[Pt]) {
        let k = if idx.is_multiple_of(3) { CityGroundKind::Pasture } else { CityGroundKind::Field };
        let p = self.roll_parcel_produce(k);
        self.push_ground(poly, k, (idx % 4) as f64, Some(p.label), p.trade_good, None);
        self.push_enclosure(poly, 1.3, 12.0);
    }

    /// Milpa agroforestry: the whole cell as one plot, every fourth an orchard, dotted with trees.
    fn push_milpa_plot(&mut self, idx: usize, poly: &[Pt], stats: &PolyStats) {
        let k = if idx.is_multiple_of(4) { CityGroundKind::Orchard } else { CityGroundKind::Field };
        let p = self.roll_parcel_produce(k);
        self.push_ground(poly, k, (idx % 4) as f64, Some(p.label), p.trade_good, None);
        let inset = inset_convex_poly(poly, 10.0);
        if inset.len() >= 3 {
            for t in 0..3 {
                let tx = stats.cx + self.rng.range(-0.32, 0.32) * (stats.max_x - stats.min_x);
                let ty = stats.cy + self.rng.range(-0.32, 0.32) * (stats.max_y - stats.min_y);
                if point_in_poly(tx, ty, &inset) {
                    self.push_ground(
                        &regular_poly(7.0, 7.5, t as f64, tx, ty), CityGroundKind::CanopyZone, 3.0, None, None, None,
                    );
                }
            }
        }
    }

    /// Organic furlongs sliced into 3-4 abutting ox-plough strips reflecting the farmstead's specialty
    fn push_open_field_furlong(&mut self, idx: usize, poly: &[Pt], stats: &PolyStats, cell_ang: f64) {
        let site = self.site;
        let strips = slice_convex_poly_into_strips(poly, cell_ang, if stats.area > 12_000.0 { 4.0 } else { 3.0 }, 2.0);
        let fallback_prod = self.roll_parcel_produce(CityGroundKind::Field);
        let use_site_crop = idx % 3 != 2;
        let label: &str = if use_site_crop { &site.specialty } else { fallback_prod.label };
        let good = if use_site_crop { self.primary_good.or(fallback_prod.trade_good) } else { fallback_prod.trade_good };
        for (si, s) in strips.iter().enumerate() {
            self.push_ground(
                s, CityGroundKind::Field, ((idx + si) % 4) as f64, Some(label), good, Some(fallback_prod.form),
            );
        }
    }
}
