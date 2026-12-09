//! Port of packages/generator/src/city/landmarks/base-radius-m.ts.

use super::place_city_landmarks_args::PlaceCityLandmarks;
use super::rail_station_building::{rail_station_building, RailStationBuildingSite};
use super::street_segment_index::{scale_size_meters, PendingInstitution};
use crate::core::{ArchitecturalStyle, InstitutionKind, Ward};
use crate::gen::architectural_styles::ArchitecturalStyleSpec;
use crate::gen::city::geom_helpers::{polygon_centroid, Pt};
use crate::gen::city::street_networks::RailAnchorMode;

/// Part of `placeCityLandmarksParts`: the per-institution locals (`item`, `itemWard`, `lmStyle`,
/// `lmSpec`, `lmStyleIndex`, `wardRing`, ... and the `{ now }` boxes `pos`, `angle`, `railMode`).
pub struct LandmarkItem<'s> {
    pub i: usize,
    /// `pending[i]`; its `scale` may be lowered while placing (written back to `pending[i]`).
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

impl<'s, 'a: 's> PlaceCityLandmarks<'s, 'a> {
    /// Part of `placeCityLandmarksParts`: `ctx`, `occupancy`, `rng`, `wardPart`, `baseRadiusM`, `center` and what goes with them.
    pub fn place_city_landmarks_parts_base_radius_m(&self, i: usize) -> LandmarkItem<'s> {
        let ctx = self.ctx;
        let ward_part = self.ward_part;
        let item = self.pending[i].clone();
        let item_ward = self.ward_by_id(&item.ward_id);
        let lm_style = ctx.palimpsest.landmark_style(item.kind, item_ward);
        let lm_spec = ctx.palimpsest.landmark_style_spec(item.kind, item_ward);
        let lm_style_index = ctx.palimpsest.landmark_style_index(item.kind, item_ward);
        let ward_ring: &'s [Pt] = match ward_part.ward_rings_by_id.get(&item.ward_id) {
            Some(r) => r,
            None => match ward_part.ward_rings_by_id.values().next() {
                Some(r) => r,
                None => &ctx.dry_envelope,
            },
        };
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
}
