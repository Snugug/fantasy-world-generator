//! Port of packages/generator/src/rail/services-args.ts.

use crate::core::{Route, WorldState};
use fmg_js::JsSet;

/// The arguments of `deriveRailServices`, as its parts take them.
pub struct RailServicesArgs<'a> {
    pub state: &'a WorldState,
    pub rail_routes: &'a [&'a Route],
    /// Stations that are ports (the planner's water ports: a service may end at a port).
    pub ports: &'a JsSet<u32>,
}
