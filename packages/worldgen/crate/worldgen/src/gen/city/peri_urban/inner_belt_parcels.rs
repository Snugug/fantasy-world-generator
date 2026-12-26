//! Inner Von Thünen belt hugging the town edge: market gardens, draft paddocks, riverside
//! meadows and town pastures.

use super::peri_emit::PeriFootprint;
use super::belt_context::PeriUrbanBelt;
use super::parcel_classification::{ParcelBody, ParcelProximity};
use super::parcel_seeding::PeriShape;
use crate::core::{CityBuildingKind, CityGroundKind};
use crate::gen::city::cadastral_fields::{bisect_convex_poly, polygon_stats};

impl PeriUrbanBelt<'_, '_> {
    /// Small roadside garden plots, the first sometimes a draft paddock with its barn, and
    /// now and then a windmill.
    fn populate_roadside_gardens(&mut self, body: &ParcelBody) {
        let (poly, ci, cell_ang, stats) = (&body.poly, body.ci, body.cell_ang, &body.stats);
        let small_plots = bisect_convex_poly(poly, 2.0, 2.2, self.rng, 1050.0, 15.0);
        for (gi, plot) in small_plots.iter().enumerate() {
            let make_draft =
                gi == 0 && self.quotas.draft_paddocks_placed < self.quotas.max_draft_paddocks && self.rng.next_unit() < 0.45;
            if make_draft {
                self.quotas.draft_paddocks_placed += 1;
                let roll = self.rng.next_unit();
                let pr = self.produce(CityGroundKind::Pasture, roll, true, false, true);
                self.push_ground(plot, CityGroundKind::Pasture, (ci + gi) % 4, Some(pr.label), Some(pr.good), Some(pr.form));
                self.push_enclosure(plot, None);
                let p_stats = polygon_stats(plot);
                if p_stats.area >= 1200.0 {
                    self.push_peri_building(
                        PeriFootprint { x: p_stats.cx, y: p_stats.cy, w: 12.0, d: 8.0, ang: cell_ang },
                        CityBuildingKind::Barn, PeriShape::Rect, 1, 1,
                    );
                }
            } else {
                let roll = self.rng.next_unit();
                let pr = self.produce(CityGroundKind::Garden, roll, true, false, false);
                self.push_ground(plot, CityGroundKind::Garden, (ci + gi) % 4, Some(pr.label), Some(pr.good), Some(pr.form));
                self.push_enclosure(plot, None);
            }
        }
        if self.quotas.windmills_placed < self.quotas.max_windmills && self.rng.next_unit() < 0.25 {
            self.quotas.windmills_placed += 1;
            self.push_peri_building(
                PeriFootprint { x: stats.cx, y: stats.cy, w: 13.0, d: 13.0, ang: cell_ang }, CityBuildingKind::Mill,
                PeriShape::Oct, 3, 2,
            );
        }
    }

    /// A riverside water-meadow, sometimes with a barn.
    fn populate_riverside_meadow(&mut self, body: &ParcelBody) {
        let (poly, ci, cell_ang, produce_roll) = (&body.poly, body.ci, body.cell_ang, body.produce_roll);
        let pr = self.produce(CityGroundKind::Pasture, self.pick_pasture_roll(produce_roll), true, true, false);
        self.push_ground(poly, CityGroundKind::Pasture, ci % 4, Some(pr.label), Some(pr.good), Some(pr.form));
        self.push_enclosure(poly, None);
        if self.rng.next_unit() < 0.45 {
            if let Some(spot) = body.pick_interior_corner(14.0) {
                self.push_peri_building(
                    PeriFootprint { x: spot[0], y: spot[1], w: 16.0, d: 10.0, ang: cell_ang }, CityBuildingKind::Barn,
                    PeriShape::Rect, 2, 2,
                );
            }
        }
    }

    /// A town pasture, sometimes split into paddocks with one for draft animals, and a barn.
    fn populate_town_pasture(&mut self, body: &ParcelBody, near_river: bool) {
        let (poly, ci, cell_ang, stats, produce_roll) = (&body.poly, body.ci, body.cell_ang, &body.stats, body.produce_roll);
        if self.quotas.draft_paddocks_placed < self.quotas.max_draft_paddocks && stats.area > 7500.0 && self.rng.next_unit() < 0.30 {
            let parts = bisect_convex_poly(poly, 1.0, 2.6, self.rng, 2200.0, 18.0);
            for (pi, part) in parts.iter().enumerate() {
                let is_draft = pi == 0 && self.quotas.draft_paddocks_placed < self.quotas.max_draft_paddocks;
                if is_draft {
                    self.quotas.draft_paddocks_placed += 1;
                }
                let roll = self.rng.next_unit();
                let pr = self.produce(CityGroundKind::Pasture, self.pick_pasture_roll(roll), true, near_river, is_draft);
                self.push_ground(part, CityGroundKind::Pasture, (ci + pi) % 4, Some(pr.label), Some(pr.good), Some(pr.form));
                self.push_enclosure(part, None);
            }
        } else {
            let pr = self.produce(CityGroundKind::Pasture, self.pick_pasture_roll(produce_roll), true, near_river, false);
            self.push_ground(poly, CityGroundKind::Pasture, ci % 4, Some(pr.label), Some(pr.good), Some(pr.form));
            self.push_enclosure(poly, None);
        }
        if self.rng.next_unit() < 0.45 {
            if let Some(spot) = body.pick_interior_corner(14.0) {
                self.push_peri_building(
                    PeriFootprint { x: spot[0], y: spot[1], w: 16.0, d: 10.0, ang: cell_ang }, CityBuildingKind::Barn,
                    PeriShape::Rect, 2, 2,
                );
            }
        }
    }

    /// Garden plots away from the roads, now and then with a windmill.
    fn populate_garden_plots(&mut self, body: &ParcelBody) {
        let (poly, ci, cell_ang, stats) = (&body.poly, body.ci, body.cell_ang, &body.stats);
        let garden_plots = bisect_convex_poly(poly, 2.0, 2.2, self.rng, 1050.0, 15.0);
        for (gi, plot) in garden_plots.iter().enumerate() {
            let roll = self.rng.next_unit();
            let pr = self.produce(CityGroundKind::Garden, roll, true, false, false);
            self.push_ground(plot, CityGroundKind::Garden, (ci + gi) % 4, Some(pr.label), Some(pr.good), Some(pr.form));
            self.push_enclosure(plot, None);
        }
        if self.quotas.windmills_placed < self.quotas.max_windmills && self.rng.next_unit() < 0.30 {
            self.quotas.windmills_placed += 1;
            self.push_peri_building(
                PeriFootprint { x: stats.cx, y: stats.cy, w: 13.0, d: 13.0, ang: cell_ang }, CityBuildingKind::Mill,
                PeriShape::Oct, 3, 2,
            );
        }
    }

    /// Inner Von Thünen belt hugging the town edge
    pub(super) fn populate_inner_belt_parcel(&mut self, body: &ParcelBody, proximity: &ParcelProximity) {
        let near_river = proximity.near_river;
        let role_roll = body.role_roll;
        if !self.is_pastoral_only && proximity.near_road && role_roll < 0.58 {
            self.populate_roadside_gardens(body);
        } else if near_river {
            self.populate_riverside_meadow(body);
        } else if self.is_pastoral_only || role_roll < 0.62 + self.pasture_bias * 0.6 {
            self.populate_town_pasture(body, near_river);
        } else {
            self.populate_garden_plots(body);
        }
    }
}
