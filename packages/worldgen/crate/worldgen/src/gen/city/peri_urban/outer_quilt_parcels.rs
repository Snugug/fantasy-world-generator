//! Outer agrarian quilt: river water-meadows, broad regional arable fields, and extensive outer
//! pastures, each laid out the way the settlement's agrarian regime works its land.

use super::peri_emit::PeriFootprint;
use super::belt_context::PeriUrbanBelt;
use super::parcel_classification::{ParcelBody, ParcelProximity};
use super::parcel_seeding::PeriShape;
use crate::core::{
    encode_meter_polyline, AgrarianRegime, ArchitecturalStyle, Biome, CityBuildingKind, CityGroundKind, CityWaterKind,
    CityWaterLine,
};
use crate::gen::city::cadastral_fields::{
    bisect_convex_poly, inset_convex_poly, point_in_poly, polygon_stats, slice_convex_poly_into_strips,
};
use crate::gen::city::geom_helpers::regular_poly;
use crate::gen::rural_economy::{RICE_PADDY_MONSOON_MIN_PRECIP_MM, RICE_PADDY_MONSOON_MIN_TEMP_C};

impl PeriUrbanBelt<'_, '_> {
    fn push_canal(&mut self, body: &ParcelBody, max_half_span: f64, width_meters: f64) {
        // Only emit field irrigation canals when genuinely fed by a nearby river corridor
        // (eliminating isolated 2-point dry-field floating canal stubs!).
        if self.river_segs.is_empty() {
            return;
        }
        let stats = &body.stats;
        let mut best_pt: Option<(f64, [f64; 2])> = None;
        for s in &self.river_segs {
            let dx = s[2] - s[0];
            let dy = s[3] - s[1];
            let l2 = dx * dx + dy * dy;
            let t = if l2 > 1e-6 {
                (((stats.cx - s[0]) * dx + (stats.cy - s[1]) * dy) / l2).clamp(0.0, 1.0)
            } else {
                0.0
            };
            let rx = s[0] + dx * t;
            let ry = s[1] + dy * t;
            let d = crate::math::len2(stats.cx - rx, stats.cy - ry);
            if d <= max_half_span * 1.45 && best_pt.is_none_or(|(bd, _)| d < bd) {
                best_pt = Some((d, [rx, ry]));
            }
        }
        let Some((d, r_pt)) = best_pt else { return };
        if d < 16.0 {
            return;
        }
        let mid = [(stats.cx + r_pt[0]) * 0.5, (stats.cy + r_pt[1]) * 0.5];
        let id = self.wl_id;
        self.wl_id += 1;
        self.water_lines.push(CityWaterLine {
            id,
            kind: CityWaterKind::Canal,
            coords: encode_meter_polyline(&[r_pt, mid, [stats.cx, stats.cy]]),
            width_meters,
            min_zoom: 10,
        });
    }

    /// A river water-meadow, sometimes with a barn.
    fn populate_water_meadow(&mut self, body: &ParcelBody) {
        let (poly, ci, cell_ang, produce_roll) = (&body.poly, body.ci, body.cell_ang, body.produce_roll);
        let pr = self.produce(CityGroundKind::Pasture, self.pick_pasture_roll(produce_roll), false, true, false);
        self.push_ground(poly, CityGroundKind::Pasture, ci % 4, Some(pr.label), Some(pr.good), Some(pr.form));
        self.push_enclosure(poly, None);
        if self.rng.next_unit() < 0.28 {
            if let Some(spot) = body.pick_interior_corner(15.0) {
                self.push_peri_building(
                    PeriFootprint { x: spot[0], y: spot[1], w: 16.0, d: 10.0, ang: cell_ang }, CityBuildingKind::Barn,
                    PeriShape::Rect, 2, 1,
                );
            }
        }
    }

    /// An open outer pasture, sometimes with a barn.
    fn populate_outer_pasture(&mut self, body: &ParcelBody) {
        let (poly, ci, cell_ang, produce_roll) = (&body.poly, body.ci, body.cell_ang, body.produce_roll);
        let pr = self.produce_no_ctx(CityGroundKind::Pasture, self.pick_pasture_roll(produce_roll));
        self.push_ground(poly, CityGroundKind::Pasture, ci % 4, Some(pr.label), Some(pr.good), Some(pr.form));
        self.push_enclosure(poly, None);
        if self.rng.next_unit() < 0.26 {
            if let Some(spot) = body.pick_interior_corner(16.0) {
                self.push_peri_building(
                    PeriFootprint { x: spot[0], y: spot[1], w: 17.0, d: 11.0, ang: cell_ang }, CityBuildingKind::Barn,
                    PeriShape::Rect, 2, 1,
                );
            }
        }
    }

    /// Flooded rice basins, sometimes with a barn.
    fn populate_rice_paddies(&mut self, body: &ParcelBody) {
        let (poly, ci, cell_ang) = (&body.poly, body.ci, body.cell_ang);
        let basins = bisect_convex_poly(poly, 2.0, 2.2, self.rng, 1400.0, 16.0);
        for (bi, basin) in basins.iter().enumerate() {
            let roll = self.rng.next_unit();
            let pr = self.produce_no_ctx(CityGroundKind::Paddy, roll);
            self.push_ground(basin, CityGroundKind::Paddy, (ci + bi) % 4, Some(pr.label), Some(pr.good), Some(pr.form));
        }
        if self.rng.next_unit() < 0.25 {
            if let Some(spot) = body.pick_interior_corner(14.0) {
                self.push_peri_building(
                    PeriFootprint { x: spot[0], y: spot[1], w: 13.0, d: 9.0, ang: cell_ang }, CityBuildingKind::Barn,
                    PeriShape::Rect, 1, 0,
                );
            }
        }
    }

    /// Narrow chinampa beds, alternately wet and dry, fed by a canal.
    fn populate_chinampa_beds(&mut self, body: &ParcelBody) {
        let (poly, ci, cell_ang) = (&body.poly, body.ci, body.cell_ang);
        let beds = slice_convex_poly_into_strips(poly, cell_ang, 3.0, 5.2);
        for (bi, bed) in beds.iter().enumerate() {
            let b_kind = if bi % 2 == 0 { CityGroundKind::Paddy } else { CityGroundKind::Field };
            let roll = self.rng.next_unit();
            let pr = self.produce_no_ctx(b_kind, roll);
            self.push_ground(bed, b_kind, (ci + bi) % 4, Some(pr.label), Some(pr.good), Some(pr.form));
        }
        self.push_canal(body, 80.0, 4.2);
    }

    /// Walled terraces following the contour.
    fn populate_hillside_terraces(&mut self, body: &ParcelBody) {
        let (poly, ci) = (&body.poly, body.ci);
        let bands = slice_convex_poly_into_strips(poly, self.ctx.contour_angle_rad, 3.0, 2.6);
        for (bi, band) in bands.iter().enumerate() {
            let roll = self.rng.next_unit();
            let pr = self.produce_no_ctx(CityGroundKind::Terrace, roll);
            self.push_ground(band, CityGroundKind::Terrace, (ci + bi) % 4, Some(pr.label), Some(pr.good), Some(pr.form));
            self.push_enclosure(band, None);
        }
    }

    /// Hedged bocage closes, alternately field and pasture, sometimes with a barn.
    fn populate_bocage_closes(&mut self, body: &ParcelBody) {
        let (poly, ci, cell_ang, stats) = (&body.poly, body.ci, body.cell_ang, &body.stats);
        let closes = if stats.area > 12_000.0 {
            bisect_convex_poly(poly, 1.0, 3.0, self.rng, 1050.0, 15.0)
        } else {
            vec![poly.clone()]
        };
        for (bi, close) in closes.iter().enumerate() {
            let c_kind = if bi % 2 == 0 { CityGroundKind::Field } else { CityGroundKind::Pasture };
            let roll = self.rng.next_unit();
            let pr = self.produce_no_ctx(c_kind, roll);
            self.push_ground(close, c_kind, (ci + bi) % 4, Some(pr.label), Some(pr.good), Some(pr.form));
            self.push_enclosure(close, None);
        }
        if self.rng.next_unit() < 0.28 {
            if let Some(spot) = body.pick_interior_corner(16.0) {
                self.push_peri_building(
                    PeriFootprint { x: spot[0], y: spot[1], w: 16.0, d: 10.0, ang: cell_ang }, CityBuildingKind::Barn,
                    PeriShape::L, 2, 1,
                );
            }
        }
    }

    /// Irrigated fields fed by a canal.
    fn populate_irrigated_basin(&mut self, body: &ParcelBody) {
        let (poly, ci) = (&body.poly, body.ci);
        let halves = bisect_convex_poly(poly, 1.0, 4.4, self.rng, 1050.0, 15.0);
        for (bi, half) in halves.iter().enumerate() {
            let roll = self.rng.next_unit();
            let pr = self.produce_no_ctx(CityGroundKind::Field, roll);
            self.push_ground(half, CityGroundKind::Field, (ci + bi * 2) % 4, Some(pr.label), Some(pr.good), Some(pr.form));
        }
        self.push_canal(body, 75.0, 4.0);
    }

    /// A milpa: an orchard plot, or a field under scattered tree crowns.
    fn populate_milpa(&mut self, body: &ParcelBody) {
        let (poly, ci, cell_ang, produce_roll) = (&body.poly, body.ci, body.cell_ang, body.produce_roll);
        let m_kind = if ci % 4 == 0 { CityGroundKind::Orchard } else { CityGroundKind::Field };
        let pr = self.produce_no_ctx(m_kind, produce_roll);
        self.push_ground(poly, m_kind, ci % 4, Some(pr.label), Some(pr.good), Some(pr.form));
        if m_kind == CityGroundKind::Orchard {
            self.populate_orchard_canopies(poly, cell_ang, pr.is_trellis.unwrap_or(false));
        } else {
            let canopy_inset = inset_convex_poly(poly, 10.0);
            if canopy_inset.len() >= 3 {
                let c_stats = polygon_stats(&canopy_inset);
                for t in 0..6 {
                    let tx = c_stats.cx + self.rng.range(-0.36, 0.36) * (c_stats.max_x - c_stats.min_x);
                    let ty = c_stats.cy + self.rng.range(-0.36, 0.36) * (c_stats.max_y - c_stats.min_y);
                    if point_in_poly(tx, ty, &canopy_inset) {
                        let crown = regular_poly(7.0, 6.8, cell_ang + t as f64, tx, ty);
                        self.push_ground(&crown, CityGroundKind::CanopyZone, 3, None, None, None);
                    }
                }
            }
        }
    }

    /// Enclosed blocks of a centuriated grid.
    fn populate_centuriated_blocks(&mut self, body: &ParcelBody) {
        let (poly, ci) = (&body.poly, body.ci);
        let blocks = bisect_convex_poly(poly, 1.0, 3.0, self.rng, 1050.0, 15.0);
        for (bi, block) in blocks.iter().enumerate() {
            let roll = self.rng.next_unit();
            let pr = self.produce_no_ctx(CityGroundKind::Field, roll);
            self.push_ground(block, CityGroundKind::Field, (ci + bi) % 4, Some(pr.label), Some(pr.good), Some(pr.form));
            self.push_enclosure(block, None);
        }
    }

    /// Open-field furlongs: slice each organic furlong into 3-5 abutting single-crop strips
    fn populate_open_field_furlong(&mut self, body: &ParcelBody) {
        let (poly, ci, cell_ang, stats, produce_roll) = (&body.poly, body.ci, body.cell_ang, &body.stats, body.produce_roll);
        let strip_count = if stats.area > 16_000.0 {
            5.0
        } else if stats.area > 9_000.0 {
            4.0
        } else {
            3.0
        };
        let strips = slice_convex_poly_into_strips(poly, cell_ang, strip_count, 2.0);
        // Primary crop for the furlong, with realistic neighboring rotation strips & occasional fallow
        let primary_prod = self.produce_no_ctx(CityGroundKind::Field, produce_roll * 0.88);
        let secondary_prod = self.produce_no_ctx(CityGroundKind::Field, (produce_roll + 0.37) % 0.88);
        let fallow_prod = self.produce_no_ctx(CityGroundKind::Field, 0.96);
        let n = strips.len();
        for (si, strip) in strips.iter().enumerate() {
            let strip_prod = if si == n - 1 && self.rng.next_unit() < 0.28 {
                &fallow_prod
            } else if si % 2 == 1 && self.rng.next_unit() < 0.35 {
                &secondary_prod
            } else {
                &primary_prod
            };
            let (label, good, form) = (strip_prod.label, strip_prod.good, strip_prod.form);
            self.push_ground(strip, CityGroundKind::Field, (ci + si) % 4, Some(label), Some(good), Some(form));
        }
        if self.rng.next_unit() < 0.24 {
            if let Some(spot) = body.pick_interior_corner(16.0) {
                self.push_peri_building(
                    PeriFootprint { x: spot[0], y: spot[1], w: 17.0, d: 10.5, ang: cell_ang }, CityBuildingKind::Barn,
                    PeriShape::Rect, 2, 1,
                );
                let cot_x = spot[0] + f64::cos(cell_ang) * 16.0;
                let cot_y = spot[1] + f64::sin(cell_ang) * 16.0;
                if point_in_poly(cot_x, cot_y, poly) {
                    self.push_peri_building(
                        PeriFootprint { x: cot_x, y: cot_y, w: 11.0, d: 8.5, ang: cell_ang },
                        CityBuildingKind::Residential, PeriShape::Rect, 1, 0,
                    );
                }
            }
        }
    }

    /// Whether a parcel in a `RicePaddy` settlement has enough water (monsoon rain or river
    /// canal reach) to sustain flooded paddy basins rather than dryland fields.
    fn parcel_supports_rice_paddy(&self, body: &ParcelBody, proximity: &ParcelProximity) -> bool {
        let rain_fed_monsoon = self.climate.precip >= RICE_PADDY_MONSOON_MIN_PRECIP_MM
            && self.climate.temp_c >= RICE_PADDY_MONSOON_MIN_TEMP_C;
        rain_fed_monsoon || proximity.near_river || (body.dist_river < 260.0 && body.ring_frac < 0.65)
    }

    /// Dryland fallback for outer/upland parcels beyond river-canal reach in a wet-regime settlement.
    fn populate_dryland_fallback(&mut self, body: &ParcelBody) {
        if self.climate.has_bluffs || self.climate.elev > 650.0 {
            self.populate_hillside_terraces(body);
        } else if self.style == ArchitecturalStyle::EastAsian {
            self.populate_centuriated_blocks(body);
        } else {
            self.populate_open_field_furlong(body);
        }
    }

    /// Outer agrarian quilt: river water-meadows, broad regional arable fields, and extensive outer pastures
    pub(super) fn populate_outer_quilt_parcel(&mut self, body: &ParcelBody, proximity: &ParcelProximity) {
        let role_roll = body.role_roll;
        let regime = self.regime;
        let pasture_bias = self.pasture_bias;
        let water_meadow_cutoff = if regime == AgrarianRegime::RicePaddy { 0.26 } else { 0.52 };
        if proximity.near_river && !self.is_pastoral_only && role_roll < water_meadow_cutoff {
            self.populate_water_meadow(body);
        } else if self.is_pastoral_only
            || regime == AgrarianRegime::PastoralSteppe
            || (body.ring_frac > 0.68 && role_roll > 0.72 - pasture_bias)
            || role_roll > 0.88 - pasture_bias
        {
            self.populate_outer_pasture(body);
        } else if regime == AgrarianRegime::RicePaddy {
            if self.parcel_supports_rice_paddy(body, proximity) {
                self.populate_rice_paddies(body);
            } else {
                self.populate_dryland_fallback(body);
            }
        } else if regime == AgrarianRegime::ChinampaBeds {
            if self.biome == Biome::Wetland || proximity.near_river || (body.dist_river < 240.0 && body.ring_frac < 0.65) {
                self.populate_chinampa_beds(body);
            } else {
                self.populate_milpa(body);
            }
        } else if regime == AgrarianRegime::HillsideTerrace {
            self.populate_hillside_terraces(body);
        } else if regime == AgrarianRegime::BocagePaddocks {
            self.populate_bocage_closes(body);
        } else if regime == AgrarianRegime::IrrigatedBasin {
            self.populate_irrigated_basin(body);
        } else if regime == AgrarianRegime::AgroforestryMilpa {
            self.populate_milpa(body);
        } else if regime == AgrarianRegime::CenturiatedGrid {
            self.populate_centuriated_blocks(body);
        } else {
            self.populate_open_field_furlong(body);
        }
    }
}
