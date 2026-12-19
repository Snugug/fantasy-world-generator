//! The harbor's works at the waterfront: the quay line and apron, the piers or river jetties
//! and the ocean breakwaters (the harbor half of push-water-area.ts).

use super::is_near_road_or_rail_corridor::WallsAndWaterIsNearRoadOrRailCorridor;
use crate::core::{encode_meter_polyline, CityWaterKind, CityWaterLine, InstitutionKind, SettlementScaleBand, SettlementTerrainFeature};
use crate::gen::city::geom_helpers::{rect_poly, Pt};
use crate::gen::city::site_context::get_world_water_index::HarborWaterfront;
use crate::gen::city::site_context::CitySiteContext;

/// The waterfront the harbor is built on and the size of its quay.
struct HarborWorks<'a, 'c> {
    ctx: &'a CitySiteContext<'c>,
    is_ocean: bool,
    anchor_point: Pt,
    tangent_angle_rad: f64,
    /// The unit normal from the shore into the water.
    nx: f64,
    ny: f64,
    quay_len: f64,
    quay_w: f64,
}

impl HarborWorks<'_, '_> {
    /// Whether an ocean harbor's point falls in (or within `margin_m` of) a river mouth.
    fn blocks_river_mouth(&self, x: f64, y: f64, margin_m: f64) -> bool {
        self.is_ocean && self.ctx.has_rivers() && self.ctx.is_in_river(x, y, margin_m)
    }

    /// The quay apron rectangle of length `len_m`, set 4 m back from the anchor.
    fn quay_apron(&self, len_m: f64) -> Vec<Pt> {
        let (anchor_point, nx, ny) = (self.anchor_point, self.nx, self.ny);
        rect_poly(len_m, self.quay_w, self.tangent_angle_rad, anchor_point[0] - nx * 4.0, anchor_point[1] - ny * 4.0)
    }

    /// Emit bank-conforming dry quay apron: check ALL corners and edges against river mouths & rail!
    fn quay_clear(&self, part: &WallsAndWaterIsNearRoadOrRailCorridor, len_m: f64) -> bool {
        let (ctx, anchor_point) = (self.ctx, self.anchor_point);
        let poly = self.quay_apron(len_m);
        if self.blocks_river_mouth(anchor_point[0], anchor_point[1], 16.0) {
            return false;
        }
        for i in 0..poly.len() {
            let a = poly[i];
            let b = poly[(i + 1) % poly.len()];
            if self.blocks_river_mouth(a[0], a[1], 12.0) || !ctx.is_on_allowed_bank(a[0], a[1]) {
                return false;
            }
            let steps = ((crate::math::len2(b[0] - a[0], b[1] - a[1]) / 18.0).ceil() as usize).clamp(1, 24);
            for s in 0..=steps {
                let t = s as f64 / steps as f64;
                if part.is_near_road_or_rail_corridor(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, 4.0) {
                    return false;
                }
            }
        }
        true
    }

    /// The quay apron at full length where that is clear, else at 45% of it, else none.
    fn emit_quay_apron(&self, part: &mut WallsAndWaterIsNearRoadOrRailCorridor) {
        let quay_len = self.quay_len;
        if self.quay_clear(part, quay_len) {
            part.push_water_area(CityWaterKind::Quay, &self.quay_apron(quay_len), 8, None);
        } else if self.quay_clear(part, quay_len * 0.45) {
            part.push_water_area(CityWaterKind::Quay, &self.quay_apron(quay_len * 0.45), 8, None);
        }
    }

    /// Whether any of a pier's or breakwater's root, middle and tip falls in a river mouth
    /// (by `mouth_m`) or near a road or rail corridor (by `corridor_m`).
    fn any_spot_blocked(&self, part: &WallsAndWaterIsNearRoadOrRailCorridor, spots: [Pt; 3], mouth_m: f64, corridor_m: f64) -> bool {
        spots.iter().any(|p| self.blocks_river_mouth(p[0], p[1], mouth_m))
            || spots.iter().any(|p| part.is_near_road_or_rail_corridor(p[0], p[1], corridor_m))
    }

    /// How far a pier runs out: by the settlement's size on the ocean, by the river's width on a river.
    fn pier_len(&self, scale_band: SettlementScaleBand) -> f64 {
        let river_half_w = self.ctx.local_river_runs.first().map(|r| r.half_width_m).unwrap_or(24.0);
        if self.is_ocean {
            match scale_band {
                SettlementScaleBand::Village => 42.0,
                SettlementScaleBand::Town => 60.0,
                SettlementScaleBand::City => 88.0,
                _ => 105.0,
            }
        } else {
            f64::min(26.0, f64::max(12.0, river_half_w * 0.55))
        }
    }

    /// The piers (or river jetties) spaced along the quay.
    fn emit_piers(&self, part: &mut WallsAndWaterIsNearRoadOrRailCorridor, pier_len: f64) {
        let (ctx, is_ocean, anchor_point, tangent_angle_rad, nx, ny, quay_len) =
            (self.ctx, self.is_ocean, self.anchor_point, self.tangent_angle_rad, self.nx, self.ny, self.quay_len);
        let tx = -ny;
        let ty = nx;
        let pier_count = if is_ocean {
            match part.scale_band {
                SettlementScaleBand::Village => 3,
                SettlementScaleBand::Town => 4,
                SettlementScaleBand::City => 6,
                _ => 8,
            }
        } else {
            2
        };
        let pier_w = if is_ocean { 11.0 } else { 7.0 };
        for i in 0..pier_count {
            let frac = (i as f64 / (pier_count - 1) as f64 - 0.5) * if is_ocean { 0.86 } else { 0.65 };
            let root_x = anchor_point[0] + tx * (frac * quay_len);
            let root_y = anchor_point[1] + ty * (frac * quay_len);
            let px = root_x + nx * (pier_len * 0.45);
            let py = root_y + ny * (pier_len * 0.45);
            let tip_x = root_x + nx * (pier_len * 0.85);
            let tip_y = root_y + ny * (pier_len * 0.85);
            if self.any_spot_blocked(part, [[root_x, root_y], [px, py], [tip_x, tip_y]], 16.0, 8.0) {
                continue;
            }
            if is_ocean || ctx.is_in_water(tip_x, tip_y, 0.0) {
                part.push_water_area(CityWaterKind::Quay, &rect_poly(pier_w, pier_len, tangent_angle_rad, px, py), 10, None);
            }
        }
    }

    /// The two angled breakwaters flanking an ocean harbor.
    fn emit_breakwaters(&self, part: &mut WallsAndWaterIsNearRoadOrRailCorridor, pier_len: f64) {
        let (anchor_point, tangent_angle_rad, nx, ny, quay_len) = (self.anchor_point, self.tangent_angle_rad, self.nx, self.ny, self.quay_len);
        let tx = -ny;
        let ty = nx;
        let bw_len = f64::max(90.0, pier_len * 1.45);
        for side in [-0.52, 0.52] {
            let bw_root_x = anchor_point[0] + tx * (side * quay_len * 1.12);
            let bw_root_y = anchor_point[1] + ty * (side * quay_len * 1.12);
            let bx = bw_root_x + nx * (bw_len * 0.48);
            let by = bw_root_y + ny * (bw_len * 0.48);
            let bw_tip_x = bw_root_x + nx * (bw_len * 0.92);
            let bw_tip_y = bw_root_y + ny * (bw_len * 0.92);
            if self.any_spot_blocked(part, [[bw_root_x, bw_root_y], [bx, by], [bw_tip_x, bw_tip_y]], 18.0, 10.0) {
                continue;
            }
            part.push_water_area(
                CityWaterKind::Quay,
                &rect_poly(15.0, bw_len, tangent_angle_rad + if side > 0.0 { -0.35 } else { 0.35 }, bx, by),
                10,
                None,
            );
        }
    }
}

/// The quay line along the shore arc.
fn push_quay_line(part: &mut WallsAndWaterIsNearRoadOrRailCorridor, shore_arc: &[Pt], width_meters: f64, min_zoom: u32) {
    part.water_lines.push(CityWaterLine {
        id: part.water_line_id,
        kind: CityWaterKind::Quay,
        coords: encode_meter_polyline(shore_arc),
        width_meters,
        min_zoom,
    });
    part.water_line_id += 1;
}

/// A port's quay line, apron, piers and (on the ocean, past village size) breakwaters.
fn emit_port(part: &mut WallsAndWaterIsNearRoadOrRailCorridor, ctx: &CitySiteContext, hw: &HarborWaterfront) {
    let base_radius_m = part.base_radius_m;
    let scale_band = part.scale_band;
    let is_ocean = hw.is_ocean;
    let [nx, ny] = hw.water_normal;
    if hw.shore_arc.len() >= 2 {
        push_quay_line(part, &hw.shore_arc, if is_ocean { 12.0 } else { 8.5 }, 8);
    }
    let quay_len = if is_ocean {
        f64::min(440.0, f64::max(150.0, base_radius_m * 0.36))
    } else {
        f64::min(160.0, f64::max(65.0, base_radius_m * 0.18))
    };
    let quay_w = if is_ocean { 22.0 } else { 11.0 };
    let works = HarborWorks { ctx, is_ocean, anchor_point: hw.anchor_point, tangent_angle_rad: hw.tangent_angle_rad, nx, ny, quay_len, quay_w };
    works.emit_quay_apron(part);
    let pier_len = works.pier_len(scale_band);
    works.emit_piers(part, pier_len);
    if is_ocean && scale_band != SettlementScaleBand::Village {
        works.emit_breakwaters(part, pier_len);
    }
}

/// Harbor waterfront quay, ocean breakwaters, and water-facing piers/river jetties
pub(super) fn emit_harbor_works(part: &mut WallsAndWaterIsNearRoadOrRailCorridor, ctx: &CitySiteContext) {
    let settlement = part.settlement;
    let has_port_feature = part.terrain_features.contains(&SettlementTerrainFeature::Harbor)
        || settlement.institutions.iter().any(|inst| inst.kind == InstitutionKind::Harbor || inst.kind == InstitutionKind::NavalYard);
    if let (Some(hw), true) = (ctx.harbor_waterfront.as_ref(), has_port_feature) {
        emit_port(part, ctx, hw);
    } else if settlement.physical_form.terrain_features.contains(&SettlementTerrainFeature::RiverCrossing)
        && ctx.harbor_waterfront.is_some()
    {
        push_quay_line(part, &ctx.harbor_waterfront.as_ref().unwrap().shore_arc, 8.0, 11);
    }
}
