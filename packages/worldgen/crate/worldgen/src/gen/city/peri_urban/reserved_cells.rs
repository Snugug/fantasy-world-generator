//! The cells set aside before farmland is laid out: the mine, quarry or saltworks of an
//! extractive settlement, and the industrial quarter outside the walls.

use super::build_peri_urban_belt_args::{ExtractiveKind, IndustrialRole, PeriUrbanBelt};
use crate::core::{EconomicSector as Sec, SettlementScaleBand, SettlementTerrainFeature, TradeGood as G};
use std::f64::consts::PI;

impl PeriUrbanBelt<'_, '_> {
    /// The clipped cell best suited to the extractive complex (`-1`: none).
    fn best_extractive_cell(&self, extractive_kind: ExtractiveKind) -> i64 {
        let ctx = self.ctx;
        let mut best_idx: i64 = -1;
        let mut best_score = f64::NEG_INFINITY;
        let uphill_ang = ctx.contour_angle_rad + PI * 0.5;
        for (i, cell) in self.clipped_cells.iter().enumerate() {
            if cell.squeezed_between_rails || cell.stats.area < 4200.0 {
                continue;
            }
            // Strongly prefer outer rocky/uphill perimeter AWAY from the main inter-city highway!
            let rf = cell.seed.ring_frac;
            let outer_bonus = if rf >= 0.58 {
                2.4
            } else if rf >= 0.38 {
                0.9
            } else {
                -1.2
            };
            // Keep extractive complexes reachable by haul lane (dist_road <= 220 m preferred)
            // while still sitting off the trunk highway centerline.
            let off_highway_bonus = if cell.dist_road >= 45.0 && cell.dist_road <= 220.0 {
                1.4
            } else if cell.dist_road < 45.0 {
                -0.6
            } else {
                -1.2
            };
            let river_pen = if cell.dist_river < 90.0 { -1.5 } else { 0.0 };
            let slope_align = if extractive_kind == ExtractiveKind::Salt {
                0.0
            } else {
                f64::cos(cell.ang - uphill_ang) * 2.1
            };
            let area_bonus = f64::min(1.0, cell.stats.area / 18_000.0);
            let score = outer_bonus + off_highway_bonus + river_pen + slope_align + area_bonus;
            if score > best_score {
                best_score = score;
                best_idx = i as i64;
            }
        }
        best_idx
    }

    /// 5A. Reserve a realistic outer-uphill peri-urban Mine, Stone Quarry, or Saltworks for extractive settlements
    pub(super) fn reserve_extractive_cell(&mut self) {
        let state = self.state;
        let settlement = self.settlement;
        self.extraction.seismic = state.cells.seismic_hazard.get(self.climate.cell_id).map_or(0.0, |v| *v as f64);
        self.extraction.has_tectonics = !state.tectonic_plates.is_empty();
        self.extraction.on_coast = settlement.physical_form.terrain_features.contains(&SettlementTerrainFeature::Harbor);
        let prod = &settlement.economy.production;
        let surplus = &settlement.economy.surplus_deficit;
        let sectors = &settlement.economy.sectors;
        self.extraction.wants_gems = prod.get_or0(G::Gems) > 0.04 || surplus.get_or0(G::Gems) > 0.02;
        self.extraction.wants_mine = self.extraction.wants_gems
            || surplus.get_or0(G::Ore) > 3.0
            || prod.get_or0(G::Ore) > 12.0
            || sectors.get_or0(Sec::Mining) >= 0.16;
        let wants_quarry = !self.extraction.wants_mine
            && (surplus.get_or0(G::Stone) > 10.0
                || sectors.get_or0(Sec::Quarrying) >= 0.14
                || (self.climate.elev >= 450.0 && self.climate.has_bluffs));
        let wants_salt = !self.extraction.wants_mine
            && !wants_quarry
            && self.extraction.on_coast
            && (surplus.get_or0(G::Salt) > 1.5 || prod.get_or0(G::Salt) > 4.0);
        self.extraction.kind = if self.extraction.wants_mine {
            Some(ExtractiveKind::Mine)
        } else if wants_quarry {
            Some(ExtractiveKind::Quarry)
        } else if wants_salt {
            Some(ExtractiveKind::Salt)
        } else {
            None
        };
        self.extraction.cell_idx = -1;
        if let Some(extractive_kind) = self.extraction.kind {
            if !self.clipped_cells.is_empty() {
                self.extraction.cell_idx = self.best_extractive_cell(extractive_kind);
            }
        }
        self.extraction.mine_center = if self.extraction.cell_idx >= 0 && self.extraction.kind == Some(ExtractiveKind::Mine) {
            let c = &self.clipped_cells[self.extraction.cell_idx as usize];
            Some([c.stats.cx, c.stats.cy])
        } else {
            None
        };
    }

    /// Downstream riverbank tannery & dyeworks quarter (keeps foul runoff out of town)
    fn best_tannery_cell(&self, roles: &[Option<IndustrialRole>]) -> Option<usize> {
        let ext = self.extraction.cell_idx;
        let mut best_tan_idx: Option<usize> = None;
        let mut best_tan_score = f64::NEG_INFINITY;
        for (i, cell) in self.clipped_cells.iter().enumerate() {
            if i as i64 == ext || roles[i].is_some() {
                continue;
            }
            if cell.squeezed_between_rails || cell.seed.ring_frac >= 0.42 || cell.dist_river > 120.0 {
                continue;
            }
            let score = (1.0 - cell.seed.ring_frac) * 2.0
                + (120.0 - cell.dist_river) * 0.02
                + if cell.dist_road < 140.0 { 0.6 } else { 0.0 };
            if score > best_tan_score {
                best_tan_score = score;
                best_tan_idx = Some(i);
            }
        }
        best_tan_idx
    }

    /// Outer-wall kilns, foundry & sawmill quarter (fire/smoke hazard kept outside urban walls)
    fn best_kiln_foundry_cell(&self, roles: &[Option<IndustrialRole>]) -> Option<usize> {
        let ext = self.extraction.cell_idx;
        let mut best_ind_idx: Option<usize> = None;
        let mut best_ind_score = f64::NEG_INFINITY;
        for (i, cell) in self.clipped_cells.iter().enumerate() {
            if i as i64 == ext || roles[i].is_some() {
                continue;
            }
            if cell.squeezed_between_rails || cell.seed.ring_frac >= 0.42 || cell.stats.area < 3200.0 {
                continue;
            }
            let score = (1.0 - cell.seed.ring_frac) * 2.0 + if cell.dist_road < 110.0 { 1.2 } else { 0.2 };
            if score > best_ind_score {
                best_ind_score = score;
                best_ind_idx = Some(i);
            }
        }
        best_ind_idx
    }

    /// 5B. Reserve a dedicated Peri-Urban Industrial Quarter right outside city walls
    pub(super) fn reserve_industrial_cells(&mut self) {
        let settlement = self.settlement;
        let prod = &settlement.economy.production;
        let n_cells = self.clipped_cells.len();
        let mut roles: Vec<Option<IndustrialRole>> = vec![None; n_cells];
        let wants_industrial_quarter = self.scale_band != SettlementScaleBand::Village
            || settlement.population >= 1800.0
            || prod.get_or0(G::Metalware) > 2.0
            || prod.get_or0(G::Leatherwork) > 2.0
            || prod.get_or0(G::Pottery) > 3.0;
        let ext = self.extraction.cell_idx;
        // Tight wedges squeezed between two converging rail lines near town become Railside Timber & Coal Yards
        let mut rail_yard_placed = false;
        for (i, cell) in self.clipped_cells.iter().enumerate() {
            if !cell.squeezed_between_rails || i as i64 == ext {
                continue;
            }
            if !rail_yard_placed && cell.seed.ring_frac < 0.48 && cell.stats.area >= 2600.0 {
                roles[i] = Some(IndustrialRole::RailYard);
                rail_yard_placed = true;
            }
        }
        if wants_industrial_quarter && n_cells > 2 {
            if !self.river_segs.is_empty() {
                if let Some(i) = self.best_tannery_cell(&roles) {
                    roles[i] = Some(IndustrialRole::Tannery);
                }
            }
            if let Some(i) = self.best_kiln_foundry_cell(&roles) {
                roles[i] = Some(IndustrialRole::KilnFoundry);
            }
        }
        self.industrial_cell_roles = roles;
    }
}
