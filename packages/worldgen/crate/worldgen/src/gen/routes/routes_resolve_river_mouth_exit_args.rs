//! Argument and working-state types for routes resolve river mouth exit.

use crate::core::WorldState;

pub struct RoutesResolveRiverMouthExitArgs<'s> {
    pub state: &'s WorldState,
    pub diag_meters: f64,
}
