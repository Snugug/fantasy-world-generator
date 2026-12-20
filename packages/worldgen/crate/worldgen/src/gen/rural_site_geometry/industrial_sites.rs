//! The dry-land industrial cases of `synthesizeRuralSiteGeometry`: mine, quarry, logging camp,
//! smelter and kiln works.

use super::build_estate_voronoi::BuildingShape as Sh;
use super::fence_material_for_style::to_world;
use super::synthesize_rural_site_geometry::RuralSiteGeometry;
use crate::core::{ArchitecturalStyle, CityBuildingKind as BK, CityGroundKind as GK, CityWaterKind, TradeGood};
use crate::gen::city::geom_helpers::regular_poly;
use std::f64::consts::PI;

impl<'a> RuralSiteGeometry<'a> {
    /// Synthesizes a mine compound (excavation pits, tailings yard, sluice, headframe, smelter).
    pub(super) fn synthesize_mine(&mut self) {
        let site = self.site;
        let r = self.r;
        let primary_good = self.primary_good;
        let site_type_label = self.site_type_label;
        let (cos_a, sin_a) = (self.cos_a, self.sin_a);
        let w = |lx: f64, ly: f64| to_world(lx, ly, cos_a, sin_a);
        // Stepped open excavation / adit apron + tailings yard + ore-washing sluice + headframe & smelter
        let mine_pit_label = format!("{} Workings", site.specialty);
        self.push_parcel(-38.0, 16.0, 128.0, 96.0, GK::QuarryPit, 1.0, false, 0.0, Some(&mine_pit_label), primary_good, Some(site_type_label));
        self.push_parcel(-46.0, 20.0, 74.0, 54.0, GK::QuarryPit, 2.0, false, 0.0, Some(&mine_pit_label), primary_good, Some(site_type_label));
        self.push_parcel(58.0, 0.0, 108.0, 86.0, GK::IndustrialYard, 0.0, true, 0.0, Some("Mine Yard"), primary_good, Some(site_type_label));
        self.push_lane(&[w(-30.0, 0.0), w(r * 0.85, 0.0)], 4.0, 10.0);
        self.push_water_line(&[w(20.0, -48.0), w(96.0, -48.0)], CityWaterKind::Canal, 3.6, 11.0);
        self.push_building(18.0, 10.0, 20.0, 16.0, BK::MineHead, Sh::Rect, 3, 2.0, 0.0);
        self.push_building(56.0, 14.0, 24.0, 16.0, BK::Smelter, Sh::L, 2, 3.0, 0.0);
        self.push_building(56.0, -16.0, 20.0, 12.0, BK::Warehouse, Sh::Rect, 2, 1.0, 0.0);
        self.push_building(86.0, 8.0, 13.0, 10.0, BK::Residential, Sh::Rect, 1, 0.0, 0.0);
        self.push_building(86.0, -12.0, 13.0, 10.0, BK::Residential, Sh::Rect, 1, 0.0, 0.0);
    }

    /// Synthesizes a stepped quarry with stone-cutting yard and haul track.
    pub(super) fn synthesize_quarry(&mut self) {
        let site = self.site;
        let r = self.r;
        let (cos_a, sin_a) = (self.cos_a, self.sin_a);
        let w = |lx: f64, ly: f64| to_world(lx, ly, cos_a, sin_a);
        // Concentric stepped quarry benches + stone-cutting yard + haul track
        let q_label = format!("{} Quarry", site.specialty);
        let stone = Some(TradeGood::Stone);
        self.push_parcel(-22.0, 12.0, 152.0, 114.0, GK::QuarryPit, 0.0, false, 0.0, Some(&q_label), stone, Some("Quarry"));
        self.push_parcel(-26.0, 14.0, 106.0, 76.0, GK::QuarryPit, 1.0, false, 0.0, Some(&q_label), stone, Some("Quarry"));
        self.push_parcel(-30.0, 16.0, 60.0, 42.0, GK::QuarryPit, 2.0, false, 0.0, Some(&q_label), stone, Some("Quarry"));
        self.push_parcel(82.0, -10.0, 82.0, 68.0, GK::IndustrialYard, 0.0, true, 0.0, Some("Cutting Yard"), stone, Some("Quarry"));
        self.push_lane(&[w(35.0, -10.0), w(r * 0.88, -10.0)], 4.2, 10.0);
        self.push_building(72.0, 6.0, 24.0, 13.0, BK::Workshop, Sh::Rect, 2, 1.0, 0.0);
        self.push_building(74.0, -20.0, 18.0, 12.0, BK::Warehouse, Sh::Rect, 2, 2.0, 0.0);
        self.push_building(102.0, -6.0, 13.0, 10.0, BK::Residential, Sh::Rect, 1, 0.0, 0.0);
    }

    /// Synthesizes a logging or charcoal camp with surrounding managed woodland.
    pub(super) fn synthesize_logging_camp(&mut self) {
        let site = self.site;
        let r = self.r;
        let site_type_label = self.site_type_label;
        let (cos_a, sin_a) = (self.cos_a, self.sin_a);
        let w = |lx: f64, ly: f64| to_world(lx, ly, cos_a, sin_a);
        let is_charcoal = site.specialty.to_lowercase().contains("charcoal");
        self.push_parcel(
            0.0,
            0.0,
            118.0,
            76.0,
            GK::IndustrialYard,
            1.0,
            true,
            0.0,
            Some(if is_charcoal { "Charcoal Yard" } else { "Timber Yard" }),
            Some(TradeGood::Timber),
            Some(site_type_label),
        );
        self.push_lane(&[w(-r * 0.8, 0.0), w(r * 0.8, 0.0)], 3.8, 11.0);
        // Surrounding managed woodland & circular charcoal clamps
        for i in 0..10 {
            let ta = (i as f64 / 10.0) * PI * 2.0 + 0.15;
            let dist = r * (0.58 + (i % 2) as f64 * 0.16);
            let [wx, wy] = w(f64::cos(ta) * dist, f64::sin(ta) * dist * 0.78);
            let radius = self.rng.range(16.0, 24.0);
            self.push_ground(&regular_poly(8.0, radius, ta, wx, wy), GK::CanopyZone, 3.0, 10.0, None, None, None);
        }
        if !is_charcoal {
            self.push_building(-24.0, 8.0, 28.0, 13.0, BK::Sawmill, Sh::Rect, 2, 1.0, 0.0);
        } else {
            self.push_building(-24.0, 8.0, 14.0, 14.0, BK::Kiln, Sh::Round, 2, 3.0, 0.0);
        }
        self.push_building(16.0, 12.0, 22.0, 12.0, BK::Warehouse, Sh::Rect, 2, 2.0, 0.0);
        self.push_building(24.0, -14.0, 12.0, 12.0, BK::Kiln, Sh::Round, 1, 3.0, 0.0);
        self.push_building(4.0, -16.0, 12.0, 12.0, BK::Kiln, Sh::Round, 1, 3.0, 0.0);
        self.push_building(-26.0, -16.0, 16.0, 11.0, BK::Residential, Sh::Rect, 1, 0.0, 0.0);
    }

    /// Synthesizes a smelter or bloomery foundry yard.
    pub(super) fn synthesize_smelter(&mut self) {
        let r = self.r;
        let (cos_a, sin_a) = (self.cos_a, self.sin_a);
        let w = |lx: f64, ly: f64| to_world(lx, ly, cos_a, sin_a);
        self.push_parcel(0.0, 0.0, 126.0, 86.0, GK::IndustrialYard, 2.0, true, 0.0, Some("Foundry Yard"), Some(TradeGood::Metalware), Some("Smelter"));
        self.push_lane(&[w(-r * 0.8, -24.0), w(r * 0.8, -24.0)], 4.0, 11.0);
        self.push_building(-26.0, 12.0, 26.0, 18.0, BK::Smelter, Sh::U, 3, 3.0, 0.0);
        self.push_building(16.0, 14.0, 22.0, 14.0, BK::Smithy, Sh::Rect, 2, 2.0, 0.0);
        self.push_building(-24.0, -18.0, 22.0, 12.0, BK::Warehouse, Sh::Rect, 2, 1.0, 0.0);
        self.push_building(22.0, -16.0, 14.0, 14.0, BK::Kiln, Sh::Round, 2, 3.0, 0.0);
        self.push_building(44.0, -16.0, 14.0, 14.0, BK::Kiln, Sh::Round, 2, 3.0, 0.0);
    }

    /// Synthesizes a brickworks, glassworks, or pottery kiln yard with clay pit.
    pub(super) fn synthesize_kiln_works(&mut self) {
        let site = self.site;
        let r = self.r;
        let primary_good = self.primary_good;
        let site_type_label = self.site_type_label;
        let (cos_a, sin_a) = (self.cos_a, self.sin_a);
        let w = |lx: f64, ly: f64| to_world(lx, ly, cos_a, sin_a);
        self.push_parcel(-68.0, 8.0, 88.0, 72.0, GK::QuarryPit, 1.0, false, 0.0, Some("Clay Pit"), primary_good, Some(site_type_label));
        self.push_parcel(34.0, 0.0, 114.0, 84.0, GK::IndustrialYard, 0.0, true, 0.0, Some("Kiln Yard"), primary_good, Some(site_type_label));
        self.push_lane(&[w(-10.0, -34.0), w(r * 0.82, -34.0)], 3.8, 11.0);
        // Updraft bottle kilns or climbing dragon kiln
        if site.style == ArchitecturalStyle::EastAsian {
            self.push_building(16.0, 16.0, 46.0, 12.0, BK::Kiln, Sh::Rect, 3, 3.0, 0.0);
        } else {
            self.push_building(8.0, 16.0, 15.0, 15.0, BK::Kiln, Sh::Round, 3, 3.0, 0.0);
            self.push_building(32.0, 16.0, 15.0, 15.0, BK::Kiln, Sh::Round, 3, 3.0, 0.0);
            self.push_building(56.0, 16.0, 15.0, 15.0, BK::Kiln, Sh::Round, 2, 3.0, 0.0);
        }
        self.push_building(26.0, -14.0, 34.0, 13.0, BK::Workshop, Sh::Rect, 2, 1.0, 0.0);
        self.push_building(64.0, -12.0, 18.0, 12.0, BK::Warehouse, Sh::Rect, 1, 2.0, 0.0);
    }
}
