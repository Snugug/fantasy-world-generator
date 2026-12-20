//! Shared upload-once GPU-First world scene builder for Issue #55 Contenders A (Rust WebGPU
//! GPU-First) and D (Rust WebGL2 GPU-First).
//!
//! Builds immutable upload-once world terrain tables (`WorldTerrainGpuTables`), 16×16 RTC chunked
//! world geometry (`WorldGpuScene`), upload-once world SDF label records (`WorldGpuLabels`), and
//! lazily compiled per-settlement `CityGpuScene`s via lock-free `OnceLock` slots.

pub mod city_scene;
mod city_scene_lines;
mod city_scene_polys;
mod label_mesh;
pub mod labels;
mod terrain_pack;
pub mod terrain_tables;
pub mod world_scene;
mod world_scene_lines;
mod world_scene_polys;

pub use city_scene::{CityGpuScene, ShadowClassRange, CITY_SHADOW_OFFSET_PER_CLASS_M};
pub use labels::{pack_label_records_bytes, pack_label_records_u32, GpuLabelRecord, WorldGpuLabels, GPU_LABEL_RECORD_WORDS};
pub use terrain_tables::{
    WorldTerrainGpuTables, ESCARPMENT_HEADER_FLOATS, ESCARPMENT_PROFILE_STRIDE, TERRAIN_GPU_GRID_DIM,
    VOLCANO_SPEC_FLOATS,
};
pub use world_scene::{
    ChunkDrawRange, ChunkKey, ChunkedLineLayer, ChunkedPolyLayer, WorldChunkMeta, WorldGpuScene, WORLD_CHUNK_COUNT,
    WORLD_CHUNK_DIM, WORLD_CHUNK_SCALE,
};

use crate::bakeoff_tiles::rayon_once::RayonOnceCell;
use crate::bakeoff_tiles::{GlyphMetricsTable, SliceTileCache};
use crate::loaded_world::LoadedWorld;
use std::sync::Arc;

/// Shared upload-once GPU-First cache for a single world (`Sync`-safe across Rayon workers).
///
/// Built once per world from `LoadedWorld` + `SliceTileCache` + `GlyphMetricsTable`.
/// Individual `CityGpuScene`s are compiled lazily on demand via lock-free `OnceLock` slots when
/// a settlement enters the camera frustum at `z >= 7` (zero upfront city pre-synthesis).
pub struct WorldGpuCache {
    pub terrain: WorldTerrainGpuTables,
    pub scene: WorldGpuScene,
    pub labels: WorldGpuLabels,
    cities: Vec<RayonOnceCell<Option<Arc<CityGpuScene>>>>,
}

impl WorldGpuCache {
    /// Builds all upload-once world GPU buffers concurrently via Rayon (terrain tables, 16×16 RTC
    /// world geometry, and world label records). Does NOT pre-synthesize any city!
    pub fn build(world: &mut LoadedWorld, slice_cache: &SliceTileCache, atlas: &GlyphMetricsTable) -> Self {
        world.ensure_tile_caches();
        let (terrain, (scene, labels)) = rayon::join(
            || WorldTerrainGpuTables::build(world),
            || rayon::join(|| WorldGpuScene::build(world, slice_cache), || WorldGpuLabels::build(slice_cache, atlas)),
        );
        let cities = (0..slice_cache.settlements.len()).map(|_| RayonOnceCell::new()).collect();
        Self { terrain, scene, labels, cities }
    }

    /// Lock-free O(1) lookup / single-flight lazy compilation of settlement `index`'s `CityGpuScene`.
    pub fn resolve_city_scene(
        &self,
        world: &LoadedWorld,
        slice_cache: &SliceTileCache,
        atlas: &GlyphMetricsTable,
        index: usize,
    ) -> Option<Arc<CityGpuScene>> {
        let slot = self.cities.get(index)?;
        slot.get_or_init(|| CityGpuScene::compile(world, slice_cache, atlas, index).map(Arc::new))
            .as_ref()
            .map(Arc::clone)
    }

    /// Returns whether settlement `index`'s `CityGpuScene` has already been compiled.
    #[inline]
    pub fn is_city_compiled(&self, index: usize) -> bool {
        self.cities.get(index).is_some_and(|slot| slot.get().is_some())
    }
}
