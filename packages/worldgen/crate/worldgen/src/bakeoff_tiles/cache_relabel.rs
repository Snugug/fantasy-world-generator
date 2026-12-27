//! Bringing a built `SliceTileCache` to a world whose countries were renamed.

use super::cache::{build_country_labels, SliceTileCache};
use super::spatial_grid::MercatorCsrGrid;
use crate::loaded_world::LoadedWorld;

impl SliceTileCache {
    /// Rebuilds what this cache holds of country names, from `world`: the country labels, their
    /// grid and the extra characters. Everything else a rename leaves as it was.
    pub fn relabel_countries(&mut self, world: &LoadedWorld) {
        let labels = build_country_labels(&world.state);
        self.grids.country_labels = MercatorCsrGrid::build(labels.len(), |i| [labels[i].nx, labels[i].ny, labels[i].nx, labels[i].ny]);
        self.country_labels = labels;
        self.extra_chars = world.world_extra_chars();
    }
}
