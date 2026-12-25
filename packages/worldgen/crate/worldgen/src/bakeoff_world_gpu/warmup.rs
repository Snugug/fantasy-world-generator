//! The part of a world's render scene that needs no glyph atlas, built on the Rayon pool while
//! the calling thread does other work (hands the finished world to the page, packs glyphs).

use super::{WorldGpuScene, WorldTerrainGpuTables};
use crate::bakeoff_tiles::SliceTileCache;
use crate::loaded_world::LoadedWorld;
use std::sync::mpsc::{sync_channel, Receiver};
use std::sync::Arc;

/// A world's tile caches, terrain tables and world geometry: everything `WorldGpuCache` holds
/// but the labels.
pub struct WarmScene {
    pub slice_cache: Arc<SliceTileCache>,
    pub terrain: WorldTerrainGpuTables,
    pub scene: WorldGpuScene,
}

impl WarmScene {
    /// Builds the scene on the calling thread and the pool, and extracts the world's natural
    /// landmarks so the labels and summaries find them ready.
    pub fn build(world: &LoadedWorld) -> Self {
        let (slice_cache, _) = rayon::join(|| SliceTileCache::build(world), || world.natural_landmarks());
        let (terrain, scene) =
            rayon::join(|| WorldTerrainGpuTables::build(world), || WorldGpuScene::build(world, &slice_cache));
        Self { slice_cache: Arc::new(slice_cache), terrain, scene }
    }
}

/// A `WarmScene` being built on the pool.
pub struct SceneWarmup {
    built: Receiver<WarmScene>,
}

impl SceneWarmup {
    /// Starts building `world`'s scene on the pool and returns at once. Where there is no pool
    /// to run it, the scene is built here, before returning.
    pub fn start(world: Arc<LoadedWorld>) -> Self {
        let (send, built) = sync_channel(1);
        let build = move || {
            let warm = WarmScene::build(&world);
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
