//! Port of packages/generator/src/city/peri-urban/populate-parcel-body.ts.

use super::build_peri_urban_belt_args::{ExtractiveKind, IndustrialRole, PeriUrbanBelt};
use super::is_inner::populate_parcel_body_is_inner;
use super::populate_orchard_canopies::OrchardCluster;
use super::push_canopy::PeriShape;
use crate::core::{ArchitecturalStyle, Biome, CityBuildingKind, CityGroundKind, TradeGood, WallMaterial};
use crate::gen::city::cadastral_fields::{bisect_convex_poly, inset_convex_poly, polygon_stats};
use crate::gen::rural_economy::resolve_mine_deposit;

impl PeriUrbanBelt<'_, '_> {
    /// Part of `buildPeriUrbanBelt`: the body of `populateParcel`.
    pub fn populate_parcel_body(&mut self, idx: usize) {
        let body = self.populate_parcel_body_pick_interior_corner(idx);
        let poly = &body.poly;
        let ci = body.ci;
        let cell_ang = body.cell_ang;
        let style = self.style;
        let biome = self.biome;
        // Dedicated peri-urban Mine, Stone Quarry, or Saltworks complex (uphill/outer rocky fringe!)
        if idx as i64 == self.extractive_cell_idx {
            if let Some(extractive_kind) = self.extractive_kind {
                match extractive_kind {
                    ExtractiveKind::Mine => {
                        let mine_roll = if self.wants_gems { self.rng.range(0.01, 0.21) } else { self.rng.next() };
                        let dep = resolve_mine_deposit(
                            style,
                            biome,
                            self.elev,
                            self.temp_c,
                            self.seismic,
                            self.has_tectonics,
                            self.on_coast,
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
                            self.push_peri_building(p0[0], p0[1], 14.0, 14.0, cell_ang, CityBuildingKind::MineHead, PeriShape::Oct, 3, 2);
                            self.push_peri_building(p1[0], p1[1], 19.0, 12.0, cell_ang, CityBuildingKind::Smelter, PeriShape::L, 2, 1);
                            // `p2 !== p0 && p2 !== p1`: the rim's corners are distinct objects, so this compares positions in the rim.
                            if i2 != 0 && i2 != i1 {
                                self.push_peri_building(p2[0], p2[1], 15.0, 10.0, cell_ang, CityBuildingKind::Barn, PeriShape::Rect, 2, 0);
                            }
                        }
                    }
                    ExtractiveKind::Quarry => {
                        let q_label = if biome == Biome::MediterraneanScrub || style == ArchitecturalStyle::GrecoRoman {
                            "Marble Quarry"
                        } else if self.elev >= 850.0 {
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
                            self.push_peri_building(spot[0], spot[1], 16.0, 10.0, cell_ang, CityBuildingKind::Barn, PeriShape::Rect, 2, 1);
                        }
                    }
                    ExtractiveKind::Salt => {
                        let salt_label = if self.on_coast { "Coastal Saltern" } else { "Brine Saltworks" };
                        let pans = bisect_convex_poly(poly, 2.0, 2.4, self.rng, 950.0, 14.0);
                        for (pi, pan) in pans.iter().enumerate() {
                            self.push_ground(pan, CityGroundKind::SaltPan, pi % 4, Some(salt_label), Some(TradeGood::Salt), Some("Saltworks"));
                        }
                        self.push_enclosure(poly, Some(WallMaterial::DryStone));
                        if let Some(spot) = body.pick_interior_corner(12.0) {
                            self.push_peri_building(spot[0], spot[1], 16.0, 10.0, cell_ang, CityBuildingKind::Kiln, PeriShape::Rect, 2, 1);
                        }
                    }
                }
                return;
            }
        }
        let ind_role = self.populate_parcel_body_ind_role(&body);
        let settlement = self.settlement;
        let prod = &settlement.economy.production;
        let sectors = &settlement.economy.sectors;
        let p = |k: &str| prod.get(k).copied().unwrap_or(0.0);
        if let Some(ind_role) = ind_role {
            match ind_role {
                IndustrialRole::RailYard => {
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
                IndustrialRole::Tannery => {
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
                IndustrialRole::KilnFoundry => {
                    let is_foundry = self.wants_mine || p("metalware") >= p("pottery");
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
            }
            return;
        }
        // Never maroon plowed cropland or livestock pastures in a narrow spark-prone wedge between two rail lines!
        if body.squeezed_between_rails {
            return;
        }
        // Contiguous Orchard / Vineyard cluster (seamless plot with exterior-only perimeter wall & 100% fill!)
        if let Some(orchard_cluster) = body.orchard_cluster {
            let is_a = orchard_cluster == OrchardCluster::A;
            let c_prod = if is_a { self.cluster_a_prod } else { self.cluster_b_prod }.expect("cluster produce");
            let c_polys = if is_a { std::mem::take(&mut self.cluster_a_cells) } else { std::mem::take(&mut self.cluster_b_cells) };
            let is_trellis = c_prod.is_trellis.unwrap_or(false);
            let c_axis = if is_trellis {
                self.vineyard_axis_rad
            } else if is_a {
                self.orchard_axis_a
            } else {
                self.orchard_axis_b
            };
            self.push_ground(
                poly,
                CityGroundKind::Orchard,
                if is_a { 0 } else { 1 },
                Some(c_prod.label),
                Some(c_prod.good),
                Some(c_prod.form),
            );
            self.push_exterior_enclosure(poly, idx, &c_polys, None);
            if is_a {
                self.cluster_a_cells = c_polys;
            } else {
                self.cluster_b_cells = c_polys;
            }
            self.populate_orchard_canopies(poly, c_axis, is_trellis);
            if body.ring_frac < 0.36 && self.rng.next() < 0.35 {
                if let Some(spot) = body.pick_interior_corner(12.0) {
                    let b_kind = if c_prod.good == TradeGood::Wine || c_prod.good == TradeGood::Cider {
                        CityBuildingKind::Brewery
                    } else {
                        CityBuildingKind::Barn
                    };
                    self.push_peri_building(spot[0], spot[1], 14.0, 9.5, c_axis, b_kind, PeriShape::Rect, 2, 1);
                }
            }
            return;
        }
        let near_mine_pit = self.populate_parcel_body_near_mine_pit(&body);
        if near_mine_pit {
            let pr = self.produce_no_ctx(CityGroundKind::Pasture, 0.65);
            self.push_ground(poly, CityGroundKind::Pasture, ci % 4, Some(pr.label), Some(pr.good), Some("Upland pasture"));
            self.push_enclosure(poly, Some(WallMaterial::DryStone));
            return;
        }
        let is_inner_part = populate_parcel_body_is_inner(&body);
        let near_river = is_inner_part.near_river;
        let stats = &body.stats;
        let role_roll = body.role_roll;
        let produce_roll = body.produce_roll;
        if is_inner_part.is_inner {
            // Inner Von Thünen belt hugging the town edge
            if !self.is_pastoral_only && is_inner_part.near_road && role_roll < 0.58 {
                let small_plots = bisect_convex_poly(poly, 2.0, 2.2, self.rng, 1050.0, 15.0);
                for (gi, plot) in small_plots.iter().enumerate() {
                    let make_draft =
                        gi == 0 && self.draft_paddocks_placed < self.max_draft_paddocks && self.rng.next() < 0.45;
                    if make_draft {
                        self.draft_paddocks_placed += 1;
                        let roll = self.rng.next();
                        let pr = self.produce(CityGroundKind::Pasture, roll, true, false, true);
                        self.push_ground(plot, CityGroundKind::Pasture, (ci + gi) % 4, Some(pr.label), Some(pr.good), Some(pr.form));
                        self.push_enclosure(plot, None);
                        let p_stats = polygon_stats(plot);
                        if p_stats.area >= 1200.0 {
                            self.push_peri_building(p_stats.cx, p_stats.cy, 12.0, 8.0, cell_ang, CityBuildingKind::Barn, PeriShape::Rect, 1, 1);
                        }
                    } else {
                        let roll = self.rng.next();
                        let pr = self.produce(CityGroundKind::Garden, roll, true, false, false);
                        self.push_ground(plot, CityGroundKind::Garden, (ci + gi) % 4, Some(pr.label), Some(pr.good), Some(pr.form));
                        self.push_enclosure(plot, None);
                    }
                }
                if self.windmills_placed < self.max_windmills && self.rng.next() < 0.25 {
                    self.windmills_placed += 1;
                    self.push_peri_building(stats.cx, stats.cy, 13.0, 13.0, cell_ang, CityBuildingKind::Mill, PeriShape::Oct, 3, 2);
                }
            } else if near_river {
                let pr = self.produce(CityGroundKind::Pasture, self.pick_pasture_roll(produce_roll), true, true, false);
                self.push_ground(poly, CityGroundKind::Pasture, ci % 4, Some(pr.label), Some(pr.good), Some(pr.form));
                self.push_enclosure(poly, None);
                if self.rng.next() < 0.45 {
                    if let Some(spot) = body.pick_interior_corner(14.0) {
                        self.push_peri_building(spot[0], spot[1], 16.0, 10.0, cell_ang, CityBuildingKind::Barn, PeriShape::Rect, 2, 2);
                    }
                }
            } else if self.is_pastoral_only || role_roll < 0.62 + self.pasture_bias * 0.6 {
                if self.draft_paddocks_placed < self.max_draft_paddocks && stats.area > 7500.0 && self.rng.next() < 0.30 {
                    let parts = bisect_convex_poly(poly, 1.0, 2.6, self.rng, 2200.0, 18.0);
                    for (pi, part) in parts.iter().enumerate() {
                        let is_draft = pi == 0 && self.draft_paddocks_placed < self.max_draft_paddocks;
                        if is_draft {
                            self.draft_paddocks_placed += 1;
                        }
                        let roll = self.rng.next();
                        let pr = self.produce(CityGroundKind::Pasture, self.pick_pasture_roll(roll), true, near_river, is_draft);
                        self.push_ground(part, CityGroundKind::Pasture, (ci + pi) % 4, Some(pr.label), Some(pr.good), Some(pr.form));
                        self.push_enclosure(part, None);
                    }
                } else {
                    let pr = self.produce(CityGroundKind::Pasture, self.pick_pasture_roll(produce_roll), true, near_river, false);
                    self.push_ground(poly, CityGroundKind::Pasture, ci % 4, Some(pr.label), Some(pr.good), Some(pr.form));
                    self.push_enclosure(poly, None);
                }
                if self.rng.next() < 0.45 {
                    if let Some(spot) = body.pick_interior_corner(14.0) {
                        self.push_peri_building(spot[0], spot[1], 16.0, 10.0, cell_ang, CityBuildingKind::Barn, PeriShape::Rect, 2, 2);
                    }
                }
            } else {
                let garden_plots = bisect_convex_poly(poly, 2.0, 2.2, self.rng, 1050.0, 15.0);
                for (gi, plot) in garden_plots.iter().enumerate() {
                    let roll = self.rng.next();
                    let pr = self.produce(CityGroundKind::Garden, roll, true, false, false);
                    self.push_ground(plot, CityGroundKind::Garden, (ci + gi) % 4, Some(pr.label), Some(pr.good), Some(pr.form));
                    self.push_enclosure(plot, None);
                }
                if self.windmills_placed < self.max_windmills && self.rng.next() < 0.30 {
                    self.windmills_placed += 1;
                    self.push_peri_building(stats.cx, stats.cy, 13.0, 13.0, cell_ang, CityBuildingKind::Mill, PeriShape::Oct, 3, 2);
                }
            }
            return;
        }
        self.populate_parcel_body_part5(&body, &is_inner_part);
    }
}
