//! Port of packages/generator/src/city/station-layout/station-calls.ts.
//!
//! INTERFACE SETTLED BY THE CITY LEAD (site-context builds `StationLayoutInput`): keep these two
//! structs' fields as they are; the rest of the file is the station-layout port.

use super::station_layout::{StationEnd, StationLayout};
use crate::core::{AdministrativeTier, RailEraParams, RailService, RailStretchCapacity, Settlement};
use crate::gen::city::geom_helpers::Pt;
use fmg_js::JsSet;

/// A station's rail approach: one way a line leaves it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct StationApproach {
    pub route_id: u32,
    /// Outward bearing from the station, radians.
    pub bearing_rad: f64,
}

/// `StationLayoutInput.depotTargets`: a list, or a function giving it (called lazily, memoised by the caller).
#[derive(Clone, Copy)]
pub enum DepotTargets<'a> {
    List(&'a [Pt]),
    Lazy(&'a dyn Fn() -> Vec<Pt>),
}

/// `StationLayoutInput`. Closures are borrowed trait objects; `{ ...input, x }` is `StationLayoutInput { x, ..input.clone() }`.
#[derive(Clone)]
pub struct StationLayoutInput<'a> {
    pub settlement: &'a Settlement,
    pub rail_services: &'a [RailService],
    /// A rail route's two stations (for walking a service's stretches).
    pub route_ends: &'a dyn Fn(u32) -> Option<[u32; 2]>,
    pub approaches: &'a [StationApproach],
    pub hub: Pt,
    pub axis_rad: f64,
    /// Unit normal from the tracks towards the town.
    pub town_normal: Pt,
    pub terminus: bool,
    /// The town's quays (harbour anchor), if any.
    pub goods_target: Option<Pt>,
    /// Where a dock branch's goods depot may stand (dry points by the quays), nearest first.
    pub depot_targets: Option<DepotTargets<'a>>,
    /// Where a separate goods station for overflowing sidings heads. `None`: absent/undefined; `Some(None)`: null.
    pub commercial_target: Option<Option<Pt>>,
    /// Water or a regional road (keeps the yard off both).
    pub is_wet: &'a dyn Fn(f64, f64, f64) -> bool,
    /// Water alone (sea, lakes, rivers), within a margin. Defaults to `isWet`.
    pub is_water: Option<&'a dyn Fn(f64, f64, f64) -> bool>,
    /// The sea or a lake at a point (never bridged; a river is).
    pub is_open_water: Option<&'a dyn Fn(f64, f64) -> bool>,
    /// Places the freight branch and depot must keep off (the town's central plaza).
    pub keep_clear: Option<&'a dyn Fn(f64, f64, f64) -> bool>,
    /// `plain?: boolean` (absent = false).
    pub plain: bool,
    /// Internal (`layoutStation`): the end moved out to take the engine turntable.
    pub turntable_ext_at: Option<StationEnd>,
    /// Internal (`layoutStation`): custom extension length for `turntableExtAt`.
    pub turntable_ext_m: Option<f64>,
    /// Capacity of a stretch of track by route id (rail-capacity.ts).
    pub stretch_capacity: Option<&'a dyn Fn(u32) -> Option<&'a RailStretchCapacity>>,
    /// Passenger services whose trains are main-line trains.
    pub main_line_service_ids: Option<&'a JsSet<u32>>,
    /// The town's administrative tier.
    pub tier: Option<AdministrativeTier>,
    pub params: Option<&'a RailEraParams>,
}

/// `layoutStation(input)`.
pub fn layout_station(_input: &StationLayoutInput) -> StationLayout {
    todo!("station-layout port")
}
