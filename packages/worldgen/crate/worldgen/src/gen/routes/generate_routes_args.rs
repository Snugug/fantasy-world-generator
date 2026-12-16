//! Port of packages/generator/src/routes/generate-routes-args.ts.

use crate::core::WorldState;

/// The read phase sees the state immutably; `routesWaterLanes` (which writes it) takes it apart.
pub struct GenerateRoutesArgs<'s> {
    pub state: &'s WorldState,
}
