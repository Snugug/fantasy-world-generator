//! Implements `tectonic_topology_sculpt_free_hill` for tectonics.

use super::find_nearest_cell::TectonicTopologyFindNearestCell;
use super::free_hill_bfs::tectonic_topology_sculpt_free_hill_sculpt_free_hill;
use super::strait_block::tectonic_topology_sculpt_free_hill_strait_block;

/// Part of `generateTectonicTopology`: the block at `contPlates`, `isThree`, `coreBlobPower`, ... .
pub fn tectonic_topology_sculpt_free_hill(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>) {
    let mut part = tectonic_topology_sculpt_free_hill_sculpt_free_hill(ctx);
    tectonic_topology_sculpt_free_hill_strait_block(ctx, &mut part);
}
