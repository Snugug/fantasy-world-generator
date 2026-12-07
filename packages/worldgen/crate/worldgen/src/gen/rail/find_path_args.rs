//! Port of packages/generator/src/rail/find-path-args.ts.
//!
//! The arguments of `findEngineeredRailPath`, as its parts take them. In the port the search's
//! parts take these as plain parameters (the metrics and the graph are borrowed `&mut` by the
//! search while the parts read them), so only the read-only ones are bundled here.

use crate::core::WorldState;
use rustc_hash::FxHashSet;

/// `FindPathArgs` (the read-only part; `heMetrics`, `railState` and `opts` travel as parameters).
#[derive(Clone, Copy)]
pub struct FindPathArgs<'r> {
    pub state: &'r WorldState,
    pub start_cell: u32,
    pub goal_cell: u32,
    pub settlement_cells: &'r FxHashSet<u32>,
    pub relaxed_turn_pass: bool,
}
