//! Per-institution landmark placement: resolves style/scale parameters, routes special
//! anchors (rail station, transit hubs, waterfront, central plaza) or street-side search,
//! reserves ground occupancy, and emits the `CityLandmarkFeature`.

use super::build_landmark_parts::{build_landmark_parts, parts_bounds_meters};
use super::place_city_landmarks::LandmarkPlacer;
use super::rail_station_building::{rail_station_building, RailStationBuildingSite};
use super::street_segment_index::{scale_size_meters, PendingInstitution};
use crate::core::{
    resolve_institution_label, ArchitecturalStyle, CityLandmarkFeature, InstitutionKind, Ward,
};
use crate::gen::architectural_styles::ArchitecturalStyleSpec;
use crate::gen::city::geom_helpers::{polygon_centroid, Pt};
use crate::gen::city::street_networks::RailAnchorMode;

/// Resolved style, ward geometry, and candidate placement state for one pending institution.
pub(super) struct LandmarkItem<'s> {
    pub i: usize,
    /// Pending institution record; its `scale` may be stepped down if no full-size site fits.
    pub item: PendingInstitution,
    pub item_ward: Option<&'s Ward>,
    pub lm_style: ArchitecturalStyle,
    pub lm_spec: &'static ArchitecturalStyleSpec,
    pub lm_style_index: u32,
    pub ward_ring: &'s [Pt],
    pub ward_center: Pt,
    pub s: f64,
    pub radius: f64,
    pub pos: Option<Pt>,
    pub angle: f64,
    pub rail_mode: RailAnchorMode,
    pub station_building: Option<RailStationBuildingSite>,
}

impl<'s, 'a: 's> LandmarkPlacer<'s, 'a> {
    /// Places the `i`-th pending institution using its special anchor (rail station, transit hub,
    /// waterfront, or central plaza) or street-side fallback search, then commits its feature.
    pub(super) fn place_institution(&mut self, i: usize) {
        let mut it = self.prepare_landmark_item(i);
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
            it.angle = f64::atan2(p[1] - center[1], p[0] - center[0]);
        } else if it.item.kind == InstitutionKind::TeleportationCircle && ctx.transit_hubs.teleport_hub_meters.is_some() {
            let h = ctx.transit_hubs.teleport_hub_meters.unwrap();
            it.pos = Some([h[0], h[1]]);
            it.angle = ctx.primary_axis_rad;
        } else if it.item.kind == InstitutionKind::Harbor || it.item.kind == InstitutionKind::NavalYard {
            if self.place_on_waterfront(&mut it) {
                return;
            }
        } else if it.item.kind == InstitutionKind::Plaza
            && !ctx.is_in_river(ward_part.plaza_center[0], ward_part.plaza_center[1], 4.0)
        {
            it.pos = Some([ward_part.plaza_center[0], ward_part.plaza_center[1]]);
        }
        if it.pos.is_none() && self.place_beside_street(&mut it) {
            return;
        }
        self.commit_landmark_feature(&mut it);
    }

    /// Resolves architectural style, ward polygon, footprint radius, and rail station site for
    /// pending institution `i`.
    fn prepare_landmark_item(&self, i: usize) -> LandmarkItem<'s> {
        let ctx = self.ctx;
        let ward_part = self.ward_part;
        let item = self.pending[i].clone();
        let item_ward = self.ward_by_id(&item.ward_id);
        let lm_style = ctx.palimpsest.landmark_style(item.kind, item_ward);
        let lm_spec = ctx.palimpsest.landmark_style_spec(item.kind, item_ward);
        let lm_style_index = ctx.palimpsest.landmark_style_index(item.kind, item_ward);
        let ward_at = ward_part.wards.iter().position(|w| w.ward_id == item.ward_id).unwrap_or(0);
        let ward_ring: &'s [Pt] = ward_part.ward_rings.get(ward_at).map_or(&ctx.dry_envelope, |r| r);
        let ward_center = polygon_centroid(ward_ring);
        let s = scale_size_meters(item.scale, lm_spec.tile_anchor.footprint_scale_multiplier);
        let radius = s * 0.72;
        let station_building = if item.kind == InstitutionKind::RailStation { rail_station_building(ctx) } else { None };
        LandmarkItem {
            i,
            item,
            item_ward,
            lm_style,
            lm_spec,
            lm_style_index,
            ward_ring,
            ward_center,
            s,
            radius,
            pos: None,
            angle: ctx.primary_axis_rad,
            rail_mode: RailAnchorMode::Terminus,
            station_building,
        }
    }

    /// Reserves ground occupancy, builds the landmark's sub-building parts, and appends the
    /// resulting `CityLandmarkFeature`.
    fn commit_landmark_feature(&mut self, it: &mut LandmarkItem<'s>) {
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
    /// house), or any other landmark's footprint circle.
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
