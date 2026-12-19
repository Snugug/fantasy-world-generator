//! Push water area (`WallsAndWaterPushWaterArea`, `emit_city_waterworks`) for walls and water.


use super::build_wall_circuit_ring::WaterAreaMask;
use super::generate_walls_and_water_args::GenerateWallsAndWaterArgs;
use super::harbor_works::emit_harbor_works;
use super::is_near_road_or_rail_corridor::WallsAndWaterIsNearRoadOrRailCorridor;
use super::moat_builder::emit_river_integrated_moat;
use super::style_waterworks::{emit_baray, emit_canals, emit_karst_or_mill_pond, emit_stepwell};
use super::urban_basins::emit_urban_basins;
use super::spring_sanctuary_basin::emit_reserved_spring_sanctuary;
use super::urban_embankments::emit_urban_river_embankments;
use crate::core::{encode_meter_ring, CityWaterArea, CityWaterKind};
use crate::gen::city::geom_helpers::{ensure_closed_unique_ring, ensure_winding, Pt};

impl WallsAndWaterIsNearRoadOrRailCorridor<'_, '_> {
    /// `pushWaterArea(kind, ringPts, minZoom, holePts?)`.
    pub fn push_water_area(&mut self, kind: CityWaterKind, ring_pts: &[Pt], min_zoom: u32, hole_pts: Option<&[Pt]>) {
        let Some(clean) = ensure_closed_unique_ring(ring_pts, 10.0) else { return };
        let clean_hole = match hole_pts {
            Some(h) => ensure_closed_unique_ring(h, 10.0),
            None => None,
        };
        let holes = clean_hole.as_ref().map(|h| vec![encode_meter_ring(&ensure_winding(h, false))]);
        let ring = encode_meter_ring(&ensure_winding(&clean, true));
        self.water_area_rings.push(WaterAreaMask { ring: clean, hole: clean_hole });
        self.water_areas.push(CityWaterArea { id: self.water_area_id, kind, ring, holes: Some(holes), min_zoom });
        self.water_area_id += 1;
    }
}

/// `pushWaterAreaPart` (the closure lives on the shared part state as a method).
pub struct WallsAndWaterPushWaterArea;

/// Part of `generateWallsAndWater`: the spring sanctuary, moat, embankments, harbor, canals,
/// basins and the reservoirs each building style brings.
pub fn emit_city_waterworks(
    args: &mut GenerateWallsAndWaterArgs,
    part: &mut WallsAndWaterIsNearRoadOrRailCorridor,
) -> WallsAndWaterPushWaterArea {
    let ctx = args.ctx;
    let profile = args.profile;
    let settlement = part.settlement;
    let m_per_deg_lat = ctx.state.meta.planet_radius_meters * std::f64::consts::PI / 180.0;
    let m_per_deg_lon = m_per_deg_lat * (settlement.lat * std::f64::consts::PI / 180.0).cos().max(0.15);
    emit_reserved_spring_sanctuary(part, ctx, m_per_deg_lon, m_per_deg_lat);

    // 2. River- & coast-integrated moat derived directly from realized `outer_wall_ring`!
    emit_river_integrated_moat(part, ctx, profile.wall_shape, m_per_deg_lon, m_per_deg_lat);
    // Continuous stone riverbank embankments along urban river reaches.
    emit_urban_river_embankments(part, ctx);
    emit_harbor_works(part, ctx);
    emit_canals(part, ctx);
    emit_urban_basins(part, ctx);
    emit_baray(part, ctx);
    emit_stepwell(part, ctx);
    emit_karst_or_mill_pond(part, ctx, profile);
    WallsAndWaterPushWaterArea
}
