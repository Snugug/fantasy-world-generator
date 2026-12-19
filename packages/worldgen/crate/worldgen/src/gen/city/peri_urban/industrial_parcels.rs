//! The peri-urban industrial quarter's parcels: the railside yard, the tannery or dyeworks,
//! and the kilns or foundry.

use super::build_peri_urban_belt_args::{IndustrialRole, PeriUrbanBelt};
use super::peri_urban_belt_populate_parcel_body_args::ParcelBody;
use super::push_canopy::PeriShape;
use crate::core::{CityBuildingKind, CityGroundKind, TradeGood, WallMaterial};
use crate::gen::city::cadastral_fields::{bisect_convex_poly, polygon_stats};

impl PeriUrbanBelt<'_, '_> {
    /// A railside timber or freight yard with a sawmill or warehouses.
    fn populate_rail_yard(&mut self, body: &ParcelBody) {
        let poly = &body.poly;
        let cell_ang = body.cell_ang;
        let settlement = self.settlement;
        let prod = &settlement.economy.production;
        let p = |k: &str| prod.get(k).copied().unwrap_or(0.0);
        let sectors = &settlement.economy.sectors;
        let has_timber = p("timber") > 15.0 || sectors.get("forestry").copied().unwrap_or(0.0) >= 0.08;
        self.push_ground(
            poly,
            CityGroundKind::IndustrialYard,
            0,
            Some(if has_timber { "Timber Yard" } else { "Freight Yard" }),
            Some(if has_timber { TradeGood::Timber } else { TradeGood::Stone }),
            Some("Railside yard"),
        );
        self.push_enclosure(poly, Some(WallMaterial::DryStone));
        let yards = bisect_convex_poly(poly, 1.0, 3.0, self.rng, 1400.0, 18.0);
        for (yi, yard) in yards.iter().enumerate() {
            let ys = polygon_stats(yard);
            let kind = if yi == 0 && has_timber { CityBuildingKind::Sawmill } else { CityBuildingKind::Warehouse };
            self.push_peri_building(ys.cx, ys.cy, 20.0, 11.0, cell_ang, kind, PeriShape::Rect, 2, yi as u32);
        }
    }

    /// A riverside tannery or dyeworks with its warehouses.
    fn populate_tannery(&mut self, body: &ParcelBody) {
        let poly = &body.poly;
        let cell_ang = body.cell_ang;
        let settlement = self.settlement;
        let prod = &settlement.economy.production;
        let p = |k: &str| prod.get(k).copied().unwrap_or(0.0);
        let is_dye = p("textiles") > p("leatherwork") * 1.25;
        self.push_ground(
            poly,
            CityGroundKind::IndustrialYard,
            2,
            Some(if is_dye { "Dyeworks" } else { "Tannery" }),
            Some(if is_dye { TradeGood::Textiles } else { TradeGood::Leatherwork }),
            Some("Industrial quarter"),
        );
        self.push_enclosure(poly, Some(WallMaterial::DryStone));
        let yards = bisect_convex_poly(poly, 1.0, 3.0, self.rng, 1400.0, 18.0);
        for (yi, yard) in yards.iter().enumerate() {
            let ys = polygon_stats(yard);
            let (kind, shape) = if yi == 0 {
                (CityBuildingKind::Tannery, PeriShape::L)
            } else {
                (CityBuildingKind::Warehouse, PeriShape::Rect)
            };
            self.push_peri_building(ys.cx, ys.cy, 20.0, 12.0, cell_ang, kind, shape, 2, yi as u32);
        }
    }

    /// An iron foundry, brickworks or pottery kilns outside the walls.
    fn populate_kiln_foundry(&mut self, body: &ParcelBody) {
        let poly = &body.poly;
        let cell_ang = body.cell_ang;
        let settlement = self.settlement;
        let prod = &settlement.economy.production;
        let p = |k: &str| prod.get(k).copied().unwrap_or(0.0);
        let ci = body.ci;
        let is_foundry = self.extraction.wants_mine || p("metalware") >= p("pottery");
        let is_brick = !is_foundry && ci % 2 == 0;
        let label = if is_foundry {
            "Iron Foundry"
        } else if is_brick {
            "Brickworks"
        } else {
            "Pottery Kilns"
        };
        let good = if is_foundry { TradeGood::Metalware } else { TradeGood::Pottery };
        self.push_ground(poly, CityGroundKind::IndustrialYard, 1, Some(label), Some(good), Some("Industrial quarter"));
        self.push_enclosure(poly, Some(WallMaterial::DryStone));
        let yards = bisect_convex_poly(poly, 1.0, 3.0, self.rng, 1400.0, 18.0);
        for (yi, yard) in yards.iter().enumerate() {
            let ys = polygon_stats(yard);
            let bk = if is_foundry {
                if yi == 0 {
                    CityBuildingKind::Smelter
                } else {
                    CityBuildingKind::Smithy
                }
            } else if yi == 0 {
                CityBuildingKind::Kiln
            } else {
                CityBuildingKind::Workshop
            };
            let shape = if bk == CityBuildingKind::Kiln { PeriShape::Round } else { PeriShape::L };
            self.push_peri_building(ys.cx, ys.cy, 19.0, 12.0, cell_ang, bk, shape, 2, yi as u32 + 1);
        }
    }

    /// The parcel of the industrial quarter with the role reserved for it.
    pub(super) fn populate_industrial_parcel(&mut self, body: &ParcelBody, ind_role: IndustrialRole) {
        match ind_role {
            IndustrialRole::RailYard => self.populate_rail_yard(body),
            IndustrialRole::Tannery => self.populate_tannery(body),
            IndustrialRole::KilnFoundry => self.populate_kiln_foundry(body),
        }
    }
}
