//! The read phase sees the state immutably; `routesWaterLanes` (which writes it) takes it apart.

use crate::core::WorldState;

/// The read phase sees the state immutably; `routesWaterLanes` (which writes it) takes it apart.
pub struct GenerateRoutesArgs<'s> {
    pub state: &'s WorldState,
}
