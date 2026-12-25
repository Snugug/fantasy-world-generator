//! A world's render scene, built on the Rayon pool while the calling thread does other work
//! (hands the finished world to the page).

use super::{WorldGpuLabels, WorldGpuScene, WorldTerrainGpuTables};
use crate::bakeoff_tiles::{GlyphMetricsTable, SliceTileCache};
use crate::loaded_world::LoadedWorld;
use std::sync::mpsc::{sync_channel, Receiver};
use std::sync::Arc;

/// A world's tile caches, terrain tables, world geometry and labels: everything of a
/// `WorldGpuCache` that is built from the world before a renderer is there to take it.
pub struct WarmScene {
    pub slice_cache: Arc<SliceTileCache>,
    pub terrain: WorldTerrainGpuTables,
    pub scene: WorldGpuScene,
    pub labels: WorldGpuLabels,
}

impl WarmScene {
    /// Builds the scene on the calling thread and the pool, with its labels set in `atlas`'s
    /// glyphs, and extracts the world's natural landmarks so the labels and summaries find them
    /// ready.
    pub fn build(world: &LoadedWorld, atlas: &GlyphMetricsTable) -> Self {
        let (slice_cache, _) = rayon::join(|| SliceTileCache::build(world), || world.natural_landmarks());
        let (terrain, (scene, labels)) = rayon::join(
            || WorldTerrainGpuTables::build(world),
            || {
                rayon::join(
                    || WorldGpuScene::build(world, &slice_cache),
                    || WorldGpuLabels::build(world, &slice_cache, atlas),
                )
            },
        );
        Self { slice_cache: Arc::new(slice_cache), terrain, scene, labels }
    }
}

/// A `WarmScene` being built on the pool.
pub struct SceneWarmup {
    built: Receiver<WarmScene>,
}

impl SceneWarmup {
    /// Starts building `world`'s scene on the pool, its labels set in `atlas`'s glyphs, and
    /// returns at once. Where there is no pool to run it, the scene is built here, before returning.
    pub fn start(world: Arc<LoadedWorld>, atlas: Arc<GlyphMetricsTable>) -> Self {
        let (send, built) = sync_channel(1);
        let build = move || {
            let warm = WarmScene::build(&world, &atlas);
            drop(world);
            let _ = send.send(warm);
        };
        if rayon::current_num_threads() < 2 {
            build();
        } else {
            rayon::spawn(build);
        }
        Self { built }
    }

    /// The built scene, waiting for it if the pool has not finished.
    pub fn finish(self) -> Option<WarmScene> {
        self.built.recv().ok()
    }
}
