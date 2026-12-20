//! Orchestrates city waterworks emission (spring sanctuary, moat, embankments, harbor works,
//! canals, basins, and style-specific reservoirs) and provides `push_water_area`.

use super::build_wall_circuit_ring::WaterAreaMask;
use super::fortification_state::WallsAndWaterState;
use super::generate_walls_and_water::WallsAndWaterArgs;
use super::harbor_works::emit_harbor_works;
use super::moat_builder::emit_river_integrated_moat;
use super::spring_sanctuary_basin::emit_reserved_spring_sanctuary;
use super::style_waterworks::{emit_baray, emit_canals, emit_karst_or_mill_pond, emit_stepwell};
use super::urban_basins::emit_urban_basins;
use super::urban_embankments::emit_urban_river_embankments;
use crate::core::{encode_meter_ring, CityWaterArea, CityWaterKind};
use crate::gen::city::geom_helpers::{ensure_closed_unique_ring, ensure_winding, Pt};

impl WallsAndWaterState<'_, '_> {
    /// Validates, winds, encodes, and appends a water-area polygon (and optional inner hole),
    /// recording its meter-space mask for building and landmark clearance.
    pub(super) fn push_water_area(&mut self, kind: CityWaterKind, ring_pts: &[Pt], min_zoom: u32, hole_pts: Option<&[Pt]>) {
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

/// Emits the civic spring sanctuary, wall moat, river embankments, harbor works,
/// urban canals, basins, and architectural-style reservoirs.
pub(super) fn emit_city_waterworks(args: &mut WallsAndWaterArgs, state: &mut WallsAndWaterState) {
    let ctx = args.ctx;
    let profile = args.profile;
    let settlement = state.settlement;
    let m_per_deg_lat = ctx.state.meta.planet_radius_meters * std::f64::consts::PI / 180.0;
    let m_per_deg_lon = m_per_deg_lat * (settlement.lat * std::f64::consts::PI / 180.0).cos().max(0.15);
    emit_reserved_spring_sanctuary(state, ctx, m_per_deg_lon, m_per_deg_lat);

    // River- & coast-integrated moat derived directly from realized `outer_wall_ring`.
    emit_river_integrated_moat(state, ctx, profile.wall_shape, m_per_deg_lon, m_per_deg_lat);
    // Continuous stone riverbank embankments along urban river reaches.
    emit_urban_river_embankments(state, ctx);
    emit_harbor_works(state, ctx);
    emit_canals(state, ctx);
    emit_urban_basins(state, ctx);
    emit_baray(state, ctx);
    emit_stepwell(state, ctx);
    emit_karst_or_mill_pond(state, ctx, profile);
}
