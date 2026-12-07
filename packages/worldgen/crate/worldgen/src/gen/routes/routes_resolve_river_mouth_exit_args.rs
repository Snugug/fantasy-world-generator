//! Port of packages/generator/src/routes/routes-resolve-river-mouth-exit-args.ts.
//!
//! The TS bundles `args`, `emitSeaRoutePart` and `diagMetersPart`; the shared working state is
//! passed separately (`&mut RoutesEmitSeaRoute`), so this holds the state and `diagMeters`.

use crate::core::WorldState;

pub struct RoutesResolveRiverMouthExitArgs<'s> {
    pub state: &'s WorldState,
    pub diag_meters: f64,
}
