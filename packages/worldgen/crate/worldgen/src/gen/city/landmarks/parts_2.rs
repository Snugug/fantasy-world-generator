//! Port of packages/generator/src/city/landmarks/parts-2.ts.

use super::base_radius_m::LandmarkItem;
use super::build_landmark_parts::build_landmark_parts;
use super::place_city_landmarks_args::PlaceCityLandmarks;
use crate::core::{compute_quantized_bounds_meters, resolve_institution_label, CityLandmarkFeature, InstitutionKind};
use fmg_js::math;

impl<'s, 'a: 's> PlaceCityLandmarks<'s, 'a> {
    /// Part of `placeCityLandmarksParts`: `parts`, `minX`, `minY`, `maxX`, `maxY`, `localizedLabel` and what goes with them.
    pub fn place_city_landmarks_parts_parts(&mut self, it: &mut LandmarkItem<'s>) {
        let ctx = self.ctx;
        let pos = it.pos.expect("placed landmark");
        let building = ctx.station.as_ref().and_then(|st| st.building.as_ref());
        if let (InstitutionKind::RailStation, Some(b)) = (it.item.kind, building) {
            // Reserve the building and its forecourt (circles along each, half its depth across).
            let ux = math::cos(it.angle);
            let uy = math::sin(it.angle);
            let nx = -uy;
            let ny = ux;
            for (off, depth) in [(0.0, b.depth_m), (b.depth_m / 2.0 + b.forecourt_depth_m / 2.0, b.forecourt_depth_m)] {
                let rr = depth / 2.0;
                let n = fmg_js::max(1.0, (b.length_m / fmg_js::max(rr, 1.0)).ceil());
                let mut k = 0.0;
                while k <= n {
                    let along = -b.length_m / 2.0 + rr + ((b.length_m - 2.0 * rr) * k) / n;
                    self.occupancy.insert(pos[0] + ux * along + nx * off, pos[1] + uy * along + ny * off, rr);
                    k += 1.0;
                }
            }
        } else if it.item.kind == InstitutionKind::RailStation {
            self.occupancy.insert(pos[0], pos[1], it.s * 0.4);
        } else {
            self.occupancy.insert(pos[0], pos[1], it.radius);
        }
        let parts = build_landmark_parts(
            it.item.kind,
            it.item.scale,
            ctx,
            pos[0],
            pos[1],
            it.angle,
            it.rail_mode,
            Some(&mut self.street_index),
            Some(it.lm_style),
            Some(it.lm_spec),
        );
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
        let localized_label = resolve_institution_label(it.item.kind, it.lm_style, it.item.scale);
        let min_zoom = 10;
        let id = self.lm_seq;
        self.lm_seq += 1;
        self.landmarks.push(CityLandmarkFeature {
            id,
            institution_id: it.item.id.clone(),
            ward_id: it.item.ward_id.clone(),
            kind: it.item.kind,
            localized_label,
            scale: it.item.scale,
            parts,
            centroid: pos,
            bounds_meters: [min_x, min_y, max_x, max_y],
            min_zoom,
            style_index: Some(it.lm_style_index),
            ruined: None,
        });
    }
}
