//! Port of packages/generator/src/routes/generate-routes-args.ts.

use crate::core::WorldState;

/// `opts: { transport?: boolean }`.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct GenerateRoutesOpts {
    pub transport: Option<bool>,
}

/// The read phase sees the state immutably; `routesWaterLanes` (which writes it) takes it apart.
pub struct GenerateRoutesArgs<'s> {
    pub state: &'s WorldState,
    pub opts: GenerateRoutesOpts,
}
