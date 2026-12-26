//! The peri-urban industrial quarter's parcels: the railside yard, the tannery or dyeworks,
//! and the kilns or foundry.

use super::peri_emit::PeriFootprint;
use super::belt_context::{IndustrialRole, PeriUrbanBelt};
use super::parcel_classification::ParcelBody;
use super::parcel_seeding::PeriShape;
use crate::core::{CityBuildingKind, CityGroundKind, EconomicSector, TradeGood, WallMaterial};
use crate::gen::city::cadastral_fields::{bisect_convex_poly, polygon_stats};

impl PeriUrbanBelt<'_, '_> {
    /// A railside timber or freight yard with a sawmill or warehouses.
    fn populate_rail_yard(&mut self, body: &ParcelBody) {
        let poly = &body.poly;
        let cell_ang = body.cell_ang;
        let settlement = self.settlement;
        let prod = &settlement.economy.production;
        let sectors = &settlement.economy.sectors;
        let has_timber = prod.get_or0(TradeGood::Timber) > 15.0 || sectors.get_or0(EconomicSector::Forestry) >= 0.08;
        self.push_ground(
            poly,
            CityGroundKind::IndustrialYard,
            0,
            Some(if has_timber { "Timber Yard" } else { "Freight Yard" }),
            if has_timber { Some(TradeGood::Timber) } else { None },
            Some("Railside yard"),
        );
        self.push_enclosure(poly, Some(WallMaterial::DryStone));
        let yards = bisect_convex_poly(poly, 1.0, 3.0, self.rng, 1400.0, 18.0);
        for (yi, yard) in yards.iter().enumerate() {
            let ys = polygon_stats(yard);
            let kind = if yi == 0 && has_timber { CityBuildingKind::Sawmill } else { CityBuildingKind::Warehouse };
            self.push_peri_building(
                PeriFootprint { x: ys.cx, y: ys.cy, w: 20.0, d: 11.0, ang: cell_ang }, kind, PeriShape::Rect, 2,
                yi as u32,
            );
        }
    }

    /// A riverside tannery or dyeworks with its warehouses.
    fn populate_tannery(&mut self, body: &ParcelBody) {
        let poly = &body.poly;
        let cell_ang = body.cell_ang;
        let settlement = self.settlement;
        let prod = &settlement.economy.production;
        let silk = prod.get_or0(TradeGood::SilkTextiles) + prod.get_or0(TradeGood::RawSilk);
        let textiles = prod.get_or0(TradeGood::Textiles);
        let is_dye = textiles + silk * 4.0 > prod.get_or0(TradeGood::Leatherwork) * 1.25;
        let is_silk_dye = is_dye && silk > 0.15 && silk * 4.0 >= textiles;
        let (label, good) = if is_silk_dye {
            ("Silk Dyeworks", TradeGood::SilkTextiles)
        } else if is_dye {
            ("Dyeworks", TradeGood::Textiles)
        } else {
            ("Tannery", TradeGood::Leatherwork)
        };
        self.push_ground(
            poly,
            CityGroundKind::IndustrialYard,
            2,
            Some(label),
            Some(good),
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
            self.push_peri_building(
                PeriFootprint { x: ys.cx, y: ys.cy, w: 20.0, d: 12.0, ang: cell_ang }, kind, shape, 2, yi as u32,
            );
        }
    }

    /// An iron foundry, brickworks or pottery kilns outside the walls.
    fn populate_kiln_foundry(&mut self, body: &ParcelBody) {
        let poly = &body.poly;
        let cell_ang = body.cell_ang;
        let settlement = self.settlement;
        let prod = &settlement.economy.production;
        let ci = body.ci;
        let is_foundry = self.extraction.wants_mine || prod.get_or0(TradeGood::Metalware) >= prod.get_or0(TradeGood::Pottery);
        let is_brick = !is_foundry && ci.is_multiple_of(2);
        let label = if is_foundry {
            "Iron Foundry"
        } else if is_brick {
            "Brickworks"
        } else {
            "Pottery Kilns"
        };
        let good = if is_foundry {
            Some(TradeGood::Metalware)
        } else if is_brick {
            None
        } else {
            Some(TradeGood::Pottery)
        };
        self.push_ground(poly, CityGroundKind::IndustrialYard, 1, Some(label), good, Some("Industrial quarter"));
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
            self.push_peri_building(
                PeriFootprint { x: ys.cx, y: ys.cy, w: 19.0, d: 12.0, ang: cell_ang }, bk, shape, 2, yi as u32 + 1,
            );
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
