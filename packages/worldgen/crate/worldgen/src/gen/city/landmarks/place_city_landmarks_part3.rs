//! Port of packages/generator/src/city/landmarks/place-city-landmarks-part3.ts.

use super::place_city_landmarks_args::PlaceCityLandmarks;
use super::push_part::push_landmark_part;
use super::street_segment_index::LANDMARK_STREET_MARGIN_M;
use crate::core::{
    compute_quantized_bounds_meters, ArchitectureLayeringMode, CityLandmarkFeature, CityLandmarkPart,
    CityLandmarkPartRole as Role, InstitutionKind, InstitutionScale, SettlementScaleBand,
};
use crate::gen::city::geom_helpers::{rect_poly, regular_poly, rotate_translate, Pt};
use fmg_js::math;
use std::f64::consts::PI;

impl<'s, 'a: 's> PlaceCityLandmarks<'s, 'a> {
    /// Part of `placeCityLandmarks`: Set-up.
    pub fn place_city_landmarks_place_city_landmarks_part3(&mut self) {
        let ctx = self.ctx;
        let ward_part = self.ward_part;
        let base_radius_m = ctx.base_radius_m;
        let center = ctx.center;
        let primary_axis_rad = ctx.primary_axis_rad;
        let scale_band = ctx.scale_band;
        let settlement = ctx.settlement;
        // Reoccupied ruins: place 2-3 inspectable ancient precursor ruin monuments (broken sanctum /
        // ruined watchtower / crumbling colonnade) right in the inner-to-mid town with breached silhouettes
        // and z15 micro-labels so the ruin heritage is unmistakable on the map.
        let (ArchitectureLayeringMode::ReoccupiedRuin, Some(_), Some(ruin_style_index)) =
            (ctx.palimpsest.layering_mode, ctx.palimpsest.substrate_style, ctx.palimpsest.substrate_style_index)
        else {
            return;
        };
        let village = scale_band == SettlementScaleBand::Village;
        let ruin_count = if village { 2 } else { 3 };
        let ruin_labels = ["Ruined Sanctuary", "Ancient Watchtower", "Crumbling Colonnade"];
        let primary_ward_id = settlement.wards.first().map(|w| w.id.clone()).unwrap_or_else(|| "ward-0".to_string());

        for ri in 0..ruin_count {
            let ri_f = ri as f64;
            let s: f64 = if ri == 0 {
                if village { 24.0 } else { 34.0 }
            } else if village {
                20.0
            } else {
                26.0
            };
            let rad = s * 0.76;
            let mut pos: Option<Pt> = None;
            let ang = primary_axis_rad + ri_f * 0.95;

            // Place primary ruins prominently inside the inner-to-mid urban core (visible immediately at z15)
            let min_r = fmg_js::max(
                ward_part.plaza_radius_m + rad + 10.0,
                base_radius_m * (if ri == 0 { 0.16 } else { 0.24 }),
            );
            let max_r = fmg_js::max(min_r + 55.0, base_radius_m * (if ri == 0 { 0.42 } else { 0.56 }));
            for attempt in 0..42 {
                let attempt_f = attempt as f64;
                let a = primary_axis_rad + ri_f * 2.1 + (attempt_f / 42.0) * PI * 2.0;
                let r = min_r + (((attempt % 7) as f64) / 7.0) * (max_r - min_r);
                let rx = center[0] + math::cos(a) * r;
                let ry = center[1] + math::sin(a) * r;
                if !ctx.is_inside_envelope(rx, ry) {
                    continue;
                }
                if ctx.is_in_water(rx, ry, rad * 0.5) {
                    continue;
                }
                if self.occupancy.overlaps(rx, ry, rad, 5.0) {
                    continue;
                }
                if self.is_blocked_spot(rx, ry, rad) {
                    continue;
                }
                let test_outer = if ri == 0 {
                    rect_poly(s * 1.32, s * 1.04, ang, rx, ry)
                } else if ri == 1 {
                    regular_poly(10.0, s * 0.78, ang, rx, ry)
                } else {
                    rect_poly(s * 1.28, s * 0.66, ang, rx, ry)
                };
                if !self.street_index.clear(&[test_outer], LANDMARK_STREET_MARGIN_M) {
                    continue;
                }
                pos = Some([rx, ry]);
                break;
            }
            let Some(pos) = pos else { continue };

            self.occupancy.insert(pos[0], pos[1], rad);
            let mut parts: Vec<CityLandmarkPart> = Vec::new();
            // `pushRuinPart` is `pushPart`'s code.
            let mut push_ruin_part = |raw_pts: &[Pt], role: Role, height_class: u8, roof_tone: u32| {
                push_landmark_part(&mut parts, raw_pts, role, height_class, roof_tone, None);
            };

            let at_local = |lx: f64, ly: f64| -> Pt { rotate_translate(&[[lx, ly]], ang, pos[0], pos[1])[0] };

            if ri == 0 {
                // Breached ancient sanctuary: pale stone rubble plinth + two opposing broken wall-wings with a wide breach + corner tower + fallen pillars
                push_ruin_part(&rect_poly(s * 1.30, s * 1.02, ang, pos[0], pos[1]), Role::Precinct, 1, 0);
                let west_wing = at_local(-s * 0.36, 0.0);
                push_ruin_part(&rect_poly(s * 0.24, s * 0.78, ang, west_wing[0], west_wing[1]), Role::Main, 2, 2);
                let north_wing = at_local(s * 0.08, s * 0.30);
                push_ruin_part(&rect_poly(s * 0.72, s * 0.22, ang, north_wing[0], north_wing[1]), Role::Main, 2, 2);
                let stub = at_local(s * 0.36, -s * 0.24);
                push_ruin_part(&regular_poly(8.0, s * 0.22, ang, stub[0], stub[1]), Role::Tower, 3, 3);
                let pillar = at_local(-s * 0.02, -s * 0.24);
                push_ruin_part(&rect_poly(s * 0.16, s * 0.16, ang + 0.3, pillar[0], pillar[1]), Role::Main, 2, 2);
            } else if ri == 1 {
                // Shattered watchtower: weathered circular plinth + breached outer bastion arc + remnant keep core
                push_ruin_part(&regular_poly(10.0, s * 0.74, ang, pos[0], pos[1]), Role::Precinct, 1, 0);
                let keep = at_local(-s * 0.16, s * 0.10);
                push_ruin_part(&regular_poly(8.0, s * 0.34, ang, keep[0], keep[1]), Role::Tower, 3, 3);
                let wall_stub = at_local(s * 0.30, -s * 0.18);
                push_ruin_part(&rect_poly(s * 0.42, s * 0.18, ang + 0.65, wall_stub[0], wall_stub[1]), Role::Main, 2, 2);
            } else {
                // Crumbling colonnade: plinth + row of 3 surviving stone pillar blocks
                push_ruin_part(&rect_poly(s * 1.24, s * 0.62, ang, pos[0], pos[1]), Role::Precinct, 1, 0);
                for ox in [-s * 0.38, 0.0, s * 0.38] {
                    let p = at_local(ox, s * 0.04);
                    push_ruin_part(&rect_poly(s * 0.18, s * 0.24, ang, p[0], p[1]), Role::Tower, 3, 3);
                }
            }

            if parts.is_empty() {
                continue;
            }
            let mut min_x = f64::INFINITY;
            let mut min_y = f64::INFINITY;
            let mut max_x = f64::NEG_INFINITY;
            let mut max_y = f64::NEG_INFINITY;
            for part in &parts {
                let b = compute_quantized_bounds_meters(&part.ring);
                if b[0] < min_x {
                    min_x = b[0];
                }
                if b[1] < min_y {
                    min_y = b[1];
                }
                if b[2] > max_x {
                    max_x = b[2];
                }
                if b[3] > max_y {
                    max_y = b[3];
                }
            }

            let id = self.lm_seq;
            self.lm_seq += 1;
            self.landmarks.push(CityLandmarkFeature {
                id,
                institution_id: format!("ruin-{}", ri + 1),
                ward_id: primary_ward_id.clone(),
                kind: if ri == 0 { InstitutionKind::Temple } else { InstitutionKind::Citadel },
                localized_label: ruin_labels[ri % ruin_labels.len()].to_string(),
                scale: if ri < 2 { InstitutionScale::Major } else { InstitutionScale::Standard },
                parts,
                centroid: pos,
                bounds_meters: [min_x, min_y, max_x, max_y],
                min_zoom: 10,
                style_index: Some(ruin_style_index),
                ruined: Some(true),
            });
        }
    }
}
