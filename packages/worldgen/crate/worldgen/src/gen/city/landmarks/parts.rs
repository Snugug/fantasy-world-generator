//! Port of packages/generator/src/city/landmarks/parts.ts.

use super::place_city_landmarks_args::PlaceCityLandmarks;
use crate::core::InstitutionKind;
use fmg_js::math;

impl<'s, 'a: 's> PlaceCityLandmarks<'s, 'a> {
    /// Part of `placeCityLandmarks`: the block at `item`, `itemWard`, `lmStyle`, `lmSpec`, `lmStyleIndex`, `wardRing` and what goes with them.
    pub fn place_city_landmarks_parts(&mut self, i: usize) {
        let mut it = self.place_city_landmarks_parts_base_radius_m(i);
        let ctx = self.ctx;
        let center = ctx.center;
        let ward_part = self.ward_part;
        if let Some(sb) = it.station_building.as_ref() {
            // The building stands on the town side behind the platforms, clear of everything the station
            // occupies over its length.
            it.rail_mode = sb.mode;
            it.pos = Some(sb.center);
            it.angle = sb.angle_rad;
        } else if it.item.kind == InstitutionKind::Skyport && ctx.transit_hubs.skyport_hub_meters.is_some() {
            let h = ctx.transit_hubs.skyport_hub_meters.unwrap();
            let p = [h[0], h[1]];
            it.pos = Some(p);
            it.angle = math::atan2(p[1] - center[1], p[0] - center[0]);
        } else if it.item.kind == InstitutionKind::TeleportationCircle && ctx.transit_hubs.teleport_hub_meters.is_some() {
            let h = ctx.transit_hubs.teleport_hub_meters.unwrap();
            it.pos = Some([h[0], h[1]]);
            it.angle = ctx.primary_axis_rad;
        } else if it.item.kind == InstitutionKind::Harbor || it.item.kind == InstitutionKind::NavalYard {
            if self.place_city_landmarks_parts_block1(&mut it) {
                return;
            }
        } else if it.item.kind == InstitutionKind::Plaza
            && !ctx.is_in_river(ward_part.plaza_center[0], ward_part.plaza_center[1], 4.0)
        {
            it.pos = Some([ward_part.plaza_center[0], ward_part.plaza_center[1]]);
        }
        if it.pos.is_none() && self.place_city_landmarks_parts_beside_street(&mut it) {
            return;
        }
        self.place_city_landmarks_parts_parts(&mut it);
    }
}
