use super::graph::PlanarRailGraphState;
use super::plan_memo::RailPlanMemo;
use crate::core::{Route, Settlement, WorldState};
use crate::gen::economy_trade::TrafficByClass;
use super::lay_layers::LaidGround;
use super::lay_rules::LayRules;
use crate::gen::terrain_ground::TerrainGround;
use rustc_hash::FxHashSet;

/// `continuing_first(station, first, others)`: which of `others` a track's trains continue on.
pub type ContinuingFirst<'e> = dyn FnMut(u32, u32, &[u32]) -> Option<u32> + 'e;

/// The arguments of [`super::emit::emit_station_to_station_routes`]. The planner's maps are taken as
/// lookups: `settlement_by_cell(c)`, the settlement in cell `c`; `chain_traffic(a, b)`, the traffic
/// between settlements a < b; `crossing_tangent(station, far)`, the way the line crossing `station`
/// leaves it towards `far`; `continuing_first(station, first, others)`, which of `others` (tracks by
/// first cell) the trains of track `first` continue on.
pub struct EmitRailArgs<'e, 'a> {
    pub state: &'a WorldState,
    pub rail_graph: &'e PlanarRailGraphState<'a>,
    pub settlement_by_cell: &'e dyn Fn(u32) -> Option<&'a Settlement>,
    pub node_nx: &'e [f64],
    pub node_ny: &'e [f64],
    /// Edge keys (`edge_key`).
    pub pinned_edges: &'e FxHashSet<u64>,
    pub existing_pinned_rail_routes: &'e [Route],
    pub start_route_id: u32,
    pub chain_traffic: &'e dyn Fn(u32, u32) -> Option<TrafficByClass>,
    pub busiest_tonnes: f64,
    pub lay_rules: &'e LayRules,
    /// Stations a line crosses across their axis: the way its track to each neighbouring station leaves (they keep their own line).
    pub crossing_tangent: &'e dyn Fn(u32, u32) -> Option<[f64; 2]>,
    /// At a junction station, which of the other tracks (by first cell) a track's trains continue on, or null.
    pub continuing_first: &'e mut ContinuingFirst<'e>,
    /// The lines' stretches between consecutive stations, as cells (for stretches through junctions in open country).
    pub station_stretches: &'e [&'e [u32]],
    pub memo: &'e mut RailPlanMemo<'a>,
    /// The world's one ground, for `lay_stretch`.
    pub ground: &'e TerrainGround,
    /// The world's laid-ground cache, for `lay_stretch`.
    pub laid_ground: &'e mut LaidGround,
}
