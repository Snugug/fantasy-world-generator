//! Port of packages/generator/src/city/landmarks/parts-2.ts: reserves a placed landmark's ground,
//! builds its parts and records the landmark feature.

use super::base_radius_m::LandmarkItem;
use super::build_landmark_parts::build_landmark_parts;
use super::place_city_landmarks_args::PlaceCityLandmarks;
use super::push_part::parts_bounds_meters;
use crate::core::{resolve_institution_label, CityLandmarkFeature, InstitutionKind};
use crate::gen::city::geom_helpers::Pt;

impl<'s, 'a: 's> PlaceCityLandmarks<'s, 'a> {
    /// Part of `placeCityLandmarksParts`: `parts`, `minX`, `minY`, `maxX`, `maxY`, `localizedLabel` and what goes with them.
    pub fn push_landmark_feature(&mut self, it: &mut LandmarkItem<'s>) {
        let ctx = self.ctx;
        let pos = it.pos.expect("placed landmark");
        self.reserve_landmark_ground(it, pos);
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
        let bounds_meters = parts_bounds_meters(&parts);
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
            bounds_meters,
            min_zoom,
            style_index: Some(it.lm_style_index),
            ruined: None,
        });
    }

    /// Marks the landmark's ground as occupied: a rail station's building and forecourt (or its
    /// house), any other landmark's circle.
    fn reserve_landmark_ground(&mut self, it: &LandmarkItem<'s>, pos: Pt) {
        let ctx = self.ctx;
        let building = ctx.station.as_ref().and_then(|st| st.building.as_ref());
        if let (InstitutionKind::RailStation, Some(b)) = (it.item.kind, building) {
            // Reserve the building and its forecourt (circles along each, half its depth across).
            let ux = f64::cos(it.angle);
            let uy = f64::sin(it.angle);
            let nx = -uy;
            let ny = ux;
            for (off, depth) in [(0.0, b.depth_m), (b.depth_m / 2.0 + b.forecourt_depth_m / 2.0, b.forecourt_depth_m)] {
                let rr = depth / 2.0;
                let n = f64::max(1.0, (b.length_m / f64::max(rr, 1.0)).ceil());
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
    }
}
