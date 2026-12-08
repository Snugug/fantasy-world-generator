//! Port of packages/generator/src/rail/generate-args.ts.
//!
//! The arguments of `generateEngineeredRailRoutes`, as its parts take them.

use crate::core::{Route, Settlement, TransportTechParams, WorldState};
use crate::gen::terrain_ground::TerrainGround;
use fmg_js::JsSet;

/// `GenerateRailArgs`.
pub struct GenerateRailArgs<'a> {
    pub state: &'a WorldState,
    pub ordered_settlements: &'a [&'a Settlement],
    pub river_threshold: f64,
    pub start_route_id: u32,
    pub existing_pinned_rail_routes: &'a [Route],
    pub water_port_ids: &'a JsSet<u32>,
    pub base_routes: &'a [Route],
    pub tech: &'a TransportTechParams,
    /// Whether `simulatePostRailBase` was given. Its one caller (`generateRailNetwork`) passes a
    /// closure that captures only the state: it is
    /// `crate::gen::transport_networks::compute_city_metrics::simulate_post_rail_base`.
    pub simulate_post_rail_base: bool,
    /// The world's one terrain-ground cache (A2): a WeakMap in the TS, not an argument.
    pub ground: &'a TerrainGround,
}
