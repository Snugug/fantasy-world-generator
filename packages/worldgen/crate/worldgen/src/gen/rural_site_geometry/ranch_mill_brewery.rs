//! The farming and food cases of `synthesizeRuralSiteGeometry` that need no file of their own:
//! pastoral ranch, windmill, and brewery / winery.

use super::build_estate_voronoi::BuildingShape as Sh;
use super::fence_material_for_style::to_world;
use super::synthesize_rural_site_geometry::RuralSiteGeometry;
use crate::core::{ArchitecturalStyle, CityBuildingKind as BK, CityGroundKind as GK, CityWaterKind, TradeGood};
use crate::gen::city::cadastral_fields::resolve_parcel_produce;
use crate::gen::city::geom_helpers::regular_poly;

impl<'a> RuralSiteGeometry<'a> {
    /// Synthesizes a pastoral ranch with fenced pastures, pond, stockyard, and barns.
    pub(super) fn synthesize_pastoral_ranch(&mut self) {
        let site = self.site;
        let r = self.r;
        let primary_good = self.primary_good;
        let (cos_a, sin_a) = (self.cos_a, self.sin_a);
        let w = |lx: f64, ly: f64| to_world(lx, ly, cos_a, sin_a);
        let lane_a = w(-r * 1.15, -14.0);
        let lane_b = w(r * 1.15, -14.0);
        self.push_lane(&[lane_a, lane_b], 3.2, 11.0);
        let cells = self.build_estate_voronoi(44.0, r * 1.12, lane_a, lane_b, 2.5);
        let sp_lower = site.specialty.to_lowercase();
        let has = |s: &str| sp_lower.contains(s);
        let ranch_pasture_label = if has("horse") {
            "Horse Pasture"
        } else if has("alpaca") {
            "Alpaca Pasture"
        } else if has("sheep") || has("wool") || has("mutton") {
            "Sheep Pasture"
        } else if has("dairy") || has("milk") || has("cheese") {
            "Dairy Pasture"
        } else if has("reindeer") || has("venison") {
            "Reindeer Range"
        } else {
            "Cattle Pasture"
        };
        for (idx, poly) in cells.iter().enumerate() {
            let is_hay = idx % 5 == 4;
            self.push_ground(
                poly,
                GK::Pasture,
                (idx % 4) as f64,
                9.0,
                Some(if is_hay { "Hay Meadow" } else { ranch_pasture_label }),
                Some(if is_hay { TradeGood::Livestock } else { primary_good.unwrap_or(TradeGood::Livestock) }),
                Some(if is_hay { "Meadow" } else { "Pasture" }),
            );
            self.push_enclosure(poly, 1.3, 12.0);
        }
        let [px, py] = w(-12.0, 42.0);
        self.push_water_area(&regular_poly(10.0, 14.0, 0.0, px, py), CityWaterKind::Pond, 11.0);
        // Stockyard pen, hay barn, shearing/dairy shed, steading house
        self.push_parcel(0.0, -14.0, 62.0, 40.0, GK::IndustrialYard, 1.0, true, 0.0, Some("Stockyard"), primary_good, Some("Stockyard"));
        self.push_building(-16.0, -10.0, 24.0, 13.0, BK::Barn, Sh::Rect, 2, 1.0, 0.0);
        self.push_building(15.0, -8.0, 18.0, 12.0, BK::Barn, Sh::L, 2, 2.0, 0.0);
        self.push_building(
            2.0,
            -26.0,
            16.0,
            11.0,
            BK::Residential,
            if site.style == ArchitecturalStyle::Nomadic { Sh::Round } else { Sh::Rect },
            1,
            0.0,
            0.0,
        );
    }

    /// Synthesizes a grain windmill mound surrounded by arable strips and granary.
    pub(super) fn synthesize_windmill(&mut self) {
        let site = self.site;
        let (r, ang) = (self.r, self.ang);
        let (cos_a, sin_a) = (self.cos_a, self.sin_a);
        let w = |lx: f64, ly: f64| to_world(lx, ly, cos_a, sin_a);
        // Flanking grain strips + circular mound + tower/post windmill + miller's cottage & granary
        let mill_crop = resolve_parcel_produce(GK::Field, site.regime, site.style, self.biome, self.temp_c, self.precip, 0.25, None);
        for i in -2i32..=2 {
            if i == 0 {
                continue;
            }
            let fi = i as f64;
            let grain = Some(TradeGood::Grain);
            self.push_parcel(fi * 48.0, 66.0, 40.0, 88.0, GK::Field, ((i + 3) % 4) as f64, false, 0.0, Some(mill_crop.label), grain, Some(mill_crop.form));
            self.push_parcel(fi * 48.0, -66.0, 40.0, 88.0, GK::Field, ((i + 4) % 4) as f64, false, 0.0, Some(mill_crop.label), grain, Some(mill_crop.form));
        }
        let [mx, my] = w(0.0, 0.0);
        self.push_ground(&regular_poly(12.0, 24.0, ang, mx, my), GK::Terrace, 1.0, 10.0, Some("Mill Mound"), Some(TradeGood::Grain), Some("Windmill"));
        self.push_lane(&[w(0.0, -18.0), w(r * 0.78, -18.0)], 3.4, 11.0);
        self.push_building(0.0, 0.0, 17.0, 17.0, BK::Mill, Sh::Oct, 3, 2.0, 0.0);
        self.push_building(36.0, -12.0, 16.0, 11.0, BK::Residential, Sh::Rect, 2, 0.0, 0.0);
        self.push_building(38.0, 10.0, 20.0, 12.0, BK::Granary, Sh::Rect, 2, 1.0, 0.0);
    }

    /// Synthesizes a winery vineyard estate or brewery courtyard.
    pub(super) fn synthesize_brewery_winery(&mut self) {
        let site = self.site;
        let r = self.r;
        let primary_good = self.primary_good;
        let site_type_label = self.site_type_label;
        let (cos_a, sin_a) = (self.cos_a, self.sin_a);
        let w = |lx: f64, ly: f64| to_world(lx, ly, cos_a, sin_a);
        let sp_lower = site.specialty.to_lowercase();
        if sp_lower.contains("wine") {
            let wine = Some(TradeGood::Wine);
            self.push_parcel(-76.0, 46.0, 98.0, 74.0, GK::Orchard, 1.0, true, 0.0, Some("Wine Vineyard"), wine, Some("Vineyard"));
            self.push_parcel(76.0, 46.0, 98.0, 74.0, GK::Orchard, 0.0, true, 0.0, Some("Wine Vineyard"), wine, Some("Vineyard"));
        } else if sp_lower.contains("cider") {
            let cider = Some(TradeGood::Cider);
            self.push_parcel(-76.0, 46.0, 98.0, 74.0, GK::Orchard, 1.0, true, 0.0, Some("Apple Orchard"), cider, Some("Orchard"));
            self.push_parcel(76.0, 46.0, 98.0, 74.0, GK::Orchard, 0.0, true, 0.0, Some("Apple Orchard"), cider, Some("Orchard"));
        } else {
            self.push_parcel(-76.0, 46.0, 98.0, 74.0, GK::Orchard, 1.0, true, 0.0, Some("Hop Yard"), Some(TradeGood::Spirits), Some("Hop yard"));
            self.push_parcel(76.0, 46.0, 98.0, 74.0, GK::Field, 0.0, true, 0.0, Some("Barley"), Some(TradeGood::Grain), Some("Open-field strip"));
        }
        self.push_parcel(0.0, -18.0, 88.0, 56.0, GK::IndustrialYard, 0.0, true, 0.0, Some("Brewhouse Court"), primary_good, Some(site_type_label));
        self.push_lane(&[w(-r * 0.78, -42.0), w(r * 0.78, -42.0)], 3.8, 11.0);
        self.push_building(-16.0, -14.0, 28.0, 16.0, BK::Brewery, Sh::L, 3, 1.0, 0.0);
        self.push_building(20.0, -12.0, 24.0, 14.0, BK::Warehouse, Sh::Rect, 2, 2.0, 0.0);
        self.push_building(0.0, -34.0, 16.0, 11.0, BK::Residential, Sh::Rect, 2, 0.0, 0.0);
    }
}
