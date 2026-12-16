//! What the rail network is generated from.

use crate::core::{Route, Settlement, TransportTechParams, WorldState};
use crate::gen::terrain_ground::TerrainGround;
use rustc_hash::FxHashSet;

/// The world, its settlements in plan order, the routes laid before rail, and the railway's tech.
pub struct GenerateRailArgs<'a> {
    pub state: &'a WorldState,
    pub ordered_settlements: &'a [&'a Settlement],
    pub river_threshold: f64,
    pub start_route_id: u32,
    pub existing_pinned_rail_routes: &'a [Route],
    pub water_port_ids: &'a FxHashSet<u32>,
    pub base_routes: &'a [Route],
    pub tech: &'a TransportTechParams,
    /// Whether idle lines are judged against the base network simulated after rail
    /// (`compute_city_metrics::simulate_post_rail_base`).
    pub simulate_post_rail_base: bool,
    /// The world's one terrain-ground cache.
    pub ground: &'a TerrainGround,
}
