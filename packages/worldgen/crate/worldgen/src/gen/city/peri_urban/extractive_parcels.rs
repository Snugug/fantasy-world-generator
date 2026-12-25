//! Dedicated peri-urban Mine, Stone Quarry, or Saltworks complex (uphill/outer rocky fringe!)

use super::peri_emit::PeriFootprint;
use crate::gen::rural_economy::resolve_mine_deposit::SiteGround;
use super::belt_context::{ExtractiveKind, PeriUrbanBelt};
use super::parcel_classification::ParcelBody;
use super::parcel_seeding::PeriShape;
use crate::core::{ArchitecturalStyle, Biome, CityBuildingKind, CityGroundKind, TradeGood, WallMaterial};
use crate::gen::city::cadastral_fields::{bisect_convex_poly, inset_convex_poly, polygon_stats};
use crate::gen::rural_economy::resolve_mine_deposit;

impl PeriUrbanBelt<'_, '_> {
    /// A walled mine yard with two excavation benches, its headframe, smelter and timber store.
    fn populate_mine(&mut self, body: &ParcelBody) {
        let poly = &body.poly;
        let cell_ang = body.cell_ang;
        let (style, biome) = (self.style, self.biome);
        let mine_roll = if self.extraction.wants_gems { self.rng.range(0.01, 0.21) } else { self.rng.next_unit() };
        let dep = resolve_mine_deposit(
            style, biome,
            SiteGround {
                elev: self.climate.elev, temp_c: self.climate.temp_c, seismic: self.extraction.seismic,
                has_tectonics: self.extraction.has_tectonics, on_coast: self.extraction.on_coast,
            },
            mine_roll,
        );
        let mine_form = if dep.is_gem { "Gem mine" } else { "Ore mine" };
        let mine_good = dep.goods.first().copied().unwrap_or(TradeGood::Ore);
        let title = dep.mine_title;
        self.push_ground(poly, CityGroundKind::IndustrialYard, 1, Some(title), Some(mine_good), Some(mine_form));
        self.push_enclosure(poly, Some(WallMaterial::DryStone));
        // Stepped excavation benches inside the mine yard
        let bench1 = inset_convex_poly(poly, 14.0);
        if bench1.len() >= 3 && polygon_stats(&bench1).area >= 1200.0 {
            self.push_ground(&bench1, CityGroundKind::QuarryPit, 1, Some(title), Some(mine_good), Some(mine_form));
            let bench2 = inset_convex_poly(&bench1, 13.0);
            if bench2.len() >= 3 && polygon_stats(&bench2).area >= 450.0 {
                self.push_ground(
                    &bench2,
                    CityGroundKind::QuarryPit,
                    2,
                    Some(title),
                    Some(mine_good),
                    Some(mine_form),
                );
            }
        }
        // Headframe, ore smelter/sorting house, and timber store around the rim
        let rim = inset_convex_poly(poly, 9.0);
        if rim.len() >= 3 {
            let i1 = rim.len() / 2;
            let i2 = rim.len() / 3;
            let p0 = rim[0];
            let p1 = rim[i1];
            let p2 = rim[i2];
            self.push_peri_building(
                PeriFootprint { x: p0[0], y: p0[1], w: 14.0, d: 14.0, ang: cell_ang }, CityBuildingKind::MineHead,
                PeriShape::Oct, 3, 2,
            );
            self.push_peri_building(
                PeriFootprint { x: p1[0], y: p1[1], w: 19.0, d: 12.0, ang: cell_ang }, CityBuildingKind::Smelter,
                PeriShape::L, 2, 1,
            );
            // `p2 !== p0 && p2 !== p1`: the rim's corners are distinct objects, so this compares positions in the rim.
            if i2 != 0 && i2 != i1 {
                self.push_peri_building(
                    PeriFootprint { x: p2[0], y: p2[1], w: 15.0, d: 10.0, ang: cell_ang }, CityBuildingKind::Barn,
                    PeriShape::Rect, 2, 0,
                );
            }
        }
    }

    /// A walled stone quarry with two benches and a barn.
    fn populate_quarry(&mut self, body: &ParcelBody) {
        let poly = &body.poly;
        let cell_ang = body.cell_ang;
        let (style, biome) = (self.style, self.biome);
        let q_label = if biome == Biome::MediterraneanScrub || style == ArchitecturalStyle::GrecoRoman {
            "Marble Quarry"
        } else if self.climate.elev >= 850.0 {
            "Granite Quarry"
        } else {
            "Limestone Quarry"
        };
        self.push_ground(poly, CityGroundKind::IndustrialYard, 0, Some(q_label), Some(TradeGood::Stone), Some("Quarry"));
        self.push_enclosure(poly, Some(WallMaterial::DryStone));
        let bench1 = inset_convex_poly(poly, 12.0);
        if bench1.len() >= 3 && polygon_stats(&bench1).area >= 1200.0 {
            self.push_ground(&bench1, CityGroundKind::QuarryPit, 0, Some(q_label), Some(TradeGood::Stone), Some("Quarry"));
            let bench2 = inset_convex_poly(&bench1, 12.0);
            if bench2.len() >= 3 && polygon_stats(&bench2).area >= 450.0 {
                self.push_ground(&bench2, CityGroundKind::QuarryPit, 2, Some(q_label), Some(TradeGood::Stone), Some("Quarry"));
            }
        }
        if let Some(spot) = body.pick_interior_corner(10.0) {
            self.push_peri_building(
                PeriFootprint { x: spot[0], y: spot[1], w: 16.0, d: 10.0, ang: cell_ang }, CityBuildingKind::Barn,
                PeriShape::Rect, 2, 1,
            );
        }
    }

    /// A walled saltworks of evaporation pans with its boiling house.
    fn populate_saltworks(&mut self, body: &ParcelBody) {
        let poly = &body.poly;
        let cell_ang = body.cell_ang;
        let salt_label = if self.extraction.on_coast { "Coastal Saltern" } else { "Brine Saltworks" };
        let pans = bisect_convex_poly(poly, 2.0, 2.4, self.rng, 950.0, 14.0);
        for (pi, pan) in pans.iter().enumerate() {
            self.push_ground(pan, CityGroundKind::SaltPan, pi % 4, Some(salt_label), Some(TradeGood::Salt), Some("Saltworks"));
        }
        self.push_enclosure(poly, Some(WallMaterial::DryStone));
        if let Some(spot) = body.pick_interior_corner(12.0) {
            self.push_peri_building(
                PeriFootprint { x: spot[0], y: spot[1], w: 16.0, d: 10.0, ang: cell_ang }, CityBuildingKind::Kiln,
                PeriShape::Rect, 2, 1,
            );
        }
    }

    /// The settlement's one extractive complex, on the cell reserved for it.
    pub(super) fn populate_extractive_parcel(&mut self, body: &ParcelBody, extractive_kind: ExtractiveKind) {
        match extractive_kind {
            ExtractiveKind::Mine => self.populate_mine(body),
            ExtractiveKind::Quarry => self.populate_quarry(body),
            ExtractiveKind::Salt => self.populate_saltworks(body),
        }
    }
}
