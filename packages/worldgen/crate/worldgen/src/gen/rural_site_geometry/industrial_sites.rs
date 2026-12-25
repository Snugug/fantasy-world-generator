//! The dry-land industrial cases of `synthesizeRuralSiteGeometry`: mine, quarry, logging camp,
//! smelter and kiln works.

use super::build_estate_voronoi::{ParcelUse, LocalRect};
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
        self.push_parcel(
            LocalRect { lx: -38.0, ly: 16.0, w: 128.0, d: 96.0, rot_offset: 0.0 }, GK::QuarryPit, 1.0, false,
            ParcelUse {
                detail_label: Some(&mine_pit_label), produce_good: primary_good, parcel_form: Some(site_type_label),
            },
        );
        self.push_parcel(
            LocalRect { lx: -46.0, ly: 20.0, w: 74.0, d: 54.0, rot_offset: 0.0 }, GK::QuarryPit, 2.0, false,
            ParcelUse {
                detail_label: Some(&mine_pit_label), produce_good: primary_good, parcel_form: Some(site_type_label),
            },
        );
        self.push_parcel(
            LocalRect { lx: 58.0, ly: 0.0, w: 108.0, d: 86.0, rot_offset: 0.0 }, GK::IndustrialYard, 0.0, true,
            ParcelUse {
                detail_label: Some("Mine Yard"), produce_good: primary_good, parcel_form: Some(site_type_label),
            },
        );
        self.push_lane(&[w(-30.0, 0.0), w(r * 0.85, 0.0)], 4.0, 10.0);
        self.push_water_line(&[w(20.0, -48.0), w(96.0, -48.0)], CityWaterKind::Canal, 3.6, 11.0);
        self.push_building(
            LocalRect { lx: 18.0, ly: 10.0, w: 20.0, d: 16.0, rot_offset: 0.0 }, BK::MineHead, Sh::Rect, 3, 2.0,
        );
        self.push_building(
            LocalRect { lx: 56.0, ly: 14.0, w: 24.0, d: 16.0, rot_offset: 0.0 }, BK::Smelter, Sh::L, 2, 3.0,
        );
        self.push_building(
            LocalRect { lx: 56.0, ly: -16.0, w: 20.0, d: 12.0, rot_offset: 0.0 }, BK::Warehouse, Sh::Rect, 2, 1.0,
        );
        self.push_building(
            LocalRect { lx: 86.0, ly: 8.0, w: 13.0, d: 10.0, rot_offset: 0.0 }, BK::Residential, Sh::Rect, 1, 0.0,
        );
        self.push_building(
            LocalRect { lx: 86.0, ly: -12.0, w: 13.0, d: 10.0, rot_offset: 0.0 }, BK::Residential, Sh::Rect, 1, 0.0,
        );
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
        self.push_parcel(
            LocalRect { lx: -22.0, ly: 12.0, w: 152.0, d: 114.0, rot_offset: 0.0 }, GK::QuarryPit, 0.0, false,
            ParcelUse { detail_label: Some(&q_label), produce_good: stone, parcel_form: Some("Quarry") },
        );
        self.push_parcel(
            LocalRect { lx: -26.0, ly: 14.0, w: 106.0, d: 76.0, rot_offset: 0.0 }, GK::QuarryPit, 1.0, false,
            ParcelUse { detail_label: Some(&q_label), produce_good: stone, parcel_form: Some("Quarry") },
        );
        self.push_parcel(
            LocalRect { lx: -30.0, ly: 16.0, w: 60.0, d: 42.0, rot_offset: 0.0 }, GK::QuarryPit, 2.0, false,
            ParcelUse { detail_label: Some(&q_label), produce_good: stone, parcel_form: Some("Quarry") },
        );
        self.push_parcel(
            LocalRect { lx: 82.0, ly: -10.0, w: 82.0, d: 68.0, rot_offset: 0.0 }, GK::IndustrialYard, 0.0, true,
            ParcelUse { detail_label: Some("Cutting Yard"), produce_good: stone, parcel_form: Some("Quarry") },
        );
        self.push_lane(&[w(35.0, -10.0), w(r * 0.88, -10.0)], 4.2, 10.0);
        self.push_building(
            LocalRect { lx: 72.0, ly: 6.0, w: 24.0, d: 13.0, rot_offset: 0.0 }, BK::Workshop, Sh::Rect, 2, 1.0,
        );
        self.push_building(
            LocalRect { lx: 74.0, ly: -20.0, w: 18.0, d: 12.0, rot_offset: 0.0 }, BK::Warehouse, Sh::Rect, 2, 2.0,
        );
        self.push_building(
            LocalRect { lx: 102.0, ly: -6.0, w: 13.0, d: 10.0, rot_offset: 0.0 }, BK::Residential, Sh::Rect, 1, 0.0,
        );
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
            LocalRect { lx: 0.0, ly: 0.0, w: 118.0, d: 76.0, rot_offset: 0.0 }, GK::IndustrialYard, 1.0, true,
            ParcelUse {
                detail_label: Some(if is_charcoal { "Charcoal Yard" } else { "Timber Yard" }),
                produce_good: Some(TradeGood::Timber), parcel_form: Some(site_type_label),
            },
        );
        self.push_lane(&[w(-r * 0.8, 0.0), w(r * 0.8, 0.0)], 3.8, 11.0);
        // Surrounding managed woodland & circular charcoal clamps
        for i in 0..10 {
            let ta = (i as f64 / 10.0) * PI * 2.0 + 0.15;
            let dist = r * (0.58 + (i % 2) as f64 * 0.16);
            let [wx, wy] = w(f64::cos(ta) * dist, f64::sin(ta) * dist * 0.78);
            let radius = self.rng.range(16.0, 24.0);
            self.push_ground(&regular_poly(8.0, radius, ta, wx, wy), GK::CanopyZone, 3.0, None, None, None);
        }
        if !is_charcoal {
            self.push_building(
                LocalRect { lx: -24.0, ly: 8.0, w: 28.0, d: 13.0, rot_offset: 0.0 }, BK::Sawmill, Sh::Rect, 2, 1.0,
            );
        } else {
            self.push_building(
                LocalRect { lx: -24.0, ly: 8.0, w: 14.0, d: 14.0, rot_offset: 0.0 }, BK::Kiln, Sh::Round, 2, 3.0,
            );
        }
        self.push_building(
            LocalRect { lx: 16.0, ly: 12.0, w: 22.0, d: 12.0, rot_offset: 0.0 }, BK::Warehouse, Sh::Rect, 2, 2.0,
        );
        self.push_building(
            LocalRect { lx: 24.0, ly: -14.0, w: 12.0, d: 12.0, rot_offset: 0.0 }, BK::Kiln, Sh::Round, 1, 3.0,
        );
        self.push_building(
            LocalRect { lx: 4.0, ly: -16.0, w: 12.0, d: 12.0, rot_offset: 0.0 }, BK::Kiln, Sh::Round, 1, 3.0,
        );
        self.push_building(
            LocalRect { lx: -26.0, ly: -16.0, w: 16.0, d: 11.0, rot_offset: 0.0 }, BK::Residential, Sh::Rect, 1, 0.0,
        );
    }

    /// Synthesizes a smelter or bloomery foundry yard.
    pub(super) fn synthesize_smelter(&mut self) {
        let r = self.r;
        let (cos_a, sin_a) = (self.cos_a, self.sin_a);
        let w = |lx: f64, ly: f64| to_world(lx, ly, cos_a, sin_a);
        self.push_parcel(
            LocalRect { lx: 0.0, ly: 0.0, w: 126.0, d: 86.0, rot_offset: 0.0 }, GK::IndustrialYard, 2.0, true,
            ParcelUse {
                detail_label: Some("Foundry Yard"), produce_good: Some(TradeGood::Metalware),
                parcel_form: Some("Smelter"),
            },
        );
        self.push_lane(&[w(-r * 0.8, -24.0), w(r * 0.8, -24.0)], 4.0, 11.0);
        self.push_building(
            LocalRect { lx: -26.0, ly: 12.0, w: 26.0, d: 18.0, rot_offset: 0.0 }, BK::Smelter, Sh::U, 3, 3.0,
        );
        self.push_building(
            LocalRect { lx: 16.0, ly: 14.0, w: 22.0, d: 14.0, rot_offset: 0.0 }, BK::Smithy, Sh::Rect, 2, 2.0,
        );
        self.push_building(
            LocalRect { lx: -24.0, ly: -18.0, w: 22.0, d: 12.0, rot_offset: 0.0 }, BK::Warehouse, Sh::Rect, 2, 1.0,
        );
        self.push_building(
            LocalRect { lx: 22.0, ly: -16.0, w: 14.0, d: 14.0, rot_offset: 0.0 }, BK::Kiln, Sh::Round, 2, 3.0,
        );
        self.push_building(
            LocalRect { lx: 44.0, ly: -16.0, w: 14.0, d: 14.0, rot_offset: 0.0 }, BK::Kiln, Sh::Round, 2, 3.0,
        );
    }

    /// Synthesizes a brickworks, glassworks, or pottery kiln yard with clay pit.
    pub(super) fn synthesize_kiln_works(&mut self) {
        let site = self.site;
        let r = self.r;
        let primary_good = self.primary_good;
        let site_type_label = self.site_type_label;
        let (cos_a, sin_a) = (self.cos_a, self.sin_a);
        let w = |lx: f64, ly: f64| to_world(lx, ly, cos_a, sin_a);
        self.push_parcel(
            LocalRect { lx: -68.0, ly: 8.0, w: 88.0, d: 72.0, rot_offset: 0.0 }, GK::QuarryPit, 1.0, false,
            ParcelUse {
                detail_label: Some("Clay Pit"), produce_good: primary_good, parcel_form: Some(site_type_label),
            },
        );
        self.push_parcel(
            LocalRect { lx: 34.0, ly: 0.0, w: 114.0, d: 84.0, rot_offset: 0.0 }, GK::IndustrialYard, 0.0, true,
            ParcelUse {
                detail_label: Some("Kiln Yard"), produce_good: primary_good, parcel_form: Some(site_type_label),
            },
        );
        self.push_lane(&[w(-10.0, -34.0), w(r * 0.82, -34.0)], 3.8, 11.0);
        // Updraft bottle kilns or climbing dragon kiln
        if site.style == ArchitecturalStyle::EastAsian {
            self.push_building(
                LocalRect { lx: 16.0, ly: 16.0, w: 46.0, d: 12.0, rot_offset: 0.0 }, BK::Kiln, Sh::Rect, 3, 3.0,
            );
        } else {
            self.push_building(
                LocalRect { lx: 8.0, ly: 16.0, w: 15.0, d: 15.0, rot_offset: 0.0 }, BK::Kiln, Sh::Round, 3, 3.0,
            );
            self.push_building(
                LocalRect { lx: 32.0, ly: 16.0, w: 15.0, d: 15.0, rot_offset: 0.0 }, BK::Kiln, Sh::Round, 3, 3.0,
            );
            self.push_building(
                LocalRect { lx: 56.0, ly: 16.0, w: 15.0, d: 15.0, rot_offset: 0.0 }, BK::Kiln, Sh::Round, 2, 3.0,
            );
        }
        self.push_building(
            LocalRect { lx: 26.0, ly: -14.0, w: 34.0, d: 13.0, rot_offset: 0.0 }, BK::Workshop, Sh::Rect, 2, 1.0,
        );
        self.push_building(
            LocalRect { lx: 64.0, ly: -12.0, w: 18.0, d: 12.0, rot_offset: 0.0 }, BK::Warehouse, Sh::Rect, 1, 2.0,
        );
    }
}
