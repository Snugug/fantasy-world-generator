//! Shared upload-once GPU-First world scene builder for all 49 studio layers (Issue #55 Phase 2).
//!
//! Builds immutable upload-once world terrain tables (`WorldTerrainGpuTables`), 16×16 RTC chunked
//! eager world geometry (`WorldGpuScene`), upload-once 9-layer world SDF label records
//! (`WorldGpuLabels`), lock-free lazy on-demand world overlays (`resolve_poly_overlay` /
//! `resolve_line_overlay`), and lazily compiled per-settlement `CityGpuScene`s via `RayonOnceCell`.

pub mod city_scene;
mod city_scene_details;
mod city_scene_lines;
mod city_scene_polys;
mod label_mesh;
pub mod labels;
pub mod labels_layout;
mod labels_layout_regions;
pub mod labels_monotonic;
mod labels_regions;
mod labels_world;
pub mod line_lod;
mod overlay_chains;
mod overlay_lines;
mod overlay_polys;
mod overlay_rail_colors;
mod overlay_rail_services;
mod overlay_rings;
mod overlay_shares;
mod overlay_voronoi;
mod overlays;
pub mod rural_site_scene;
pub mod studio_layers;
mod terrain_pack;
mod warmup;
pub mod terrain_tables;
pub mod world_scene;
mod world_scene_lines;
mod world_scene_polys;
mod world_scene_waterfalls;

pub use city_scene::{CityGpuScene, ShadowClassRange, CITY_SHADOW_OFFSET_PER_CLASS_M};
pub use labels::{
    pack_label_records_bytes, pack_label_records_u32, GpuLabelRecord, WorldGpuLabels, GPU_LABEL_RECORD_WORDS,
    SYMBOL_KIND_ICON, SYMBOL_KIND_TEXT,
};
pub use labels_layout::{
    solve_world_label_layout, solve_world_label_layout_in_bounds, PlacedWorldSymbol, SolvedWorldLayout,
};
pub use labels_monotonic::{
    is_primary_point_layer, point_font_size, point_half_icon, point_label_candidate_boxes, point_layer_rank,
    settlement_zoom_scale, solve_monotonic_icon_zooms, BoxHashGrid, MonotonicCandidate, MAX_MONOTONIC_ZOOM,
    REALM_TITLE_SHIFTS, TILE_CSS_PX,
};
pub use line_lod::{OverviewLineLayers, OVERVIEW_LINE_LOD_MAX_ZOOM, OVERVIEW_ROUTES_LOD_MAX_ZOOM};
pub use overlay_rail_colors::{assign_rail_service_colors, service_lane_code};
pub use overlay_shares::pack_share_nibbles;
pub use rural_site_scene::{IndexedRuralSite, RuralSiteCache, RuralSiteGpuScene};
pub use studio_layers::{
    StudioLayerId, ALL_MARKER_CHARS, NATURAL_MARKER_CHARS, RURAL_SITE_MARKER_CHARS, STUDIO_LAYER_COUNT,
    VOLCANO_ACTIVE_CHAR, VOLCANO_DORMANT_CHAR,
};
pub use terrain_tables::{
    WorldTerrainGpuTables, ESCARPMENT_HEADER_FLOATS, ESCARPMENT_PROFILE_STRIDE, TERRAIN_GPU_GRID_DIM,
    VOLCANO_SPEC_FLOATS,
};
pub use warmup::{SceneWarmup, WarmScene};
pub use world_scene::{
    ChunkDrawRange, ChunkKey, ChunkedLineLayer, ChunkedPolyLayer, WorldChunkMeta, WorldGpuScene, WORLD_CHUNK_COUNT,
    WORLD_CHUNK_DIM, WORLD_CHUNK_SCALE,
};

use crate::bakeoff_tiles::rayon_once::RayonOnceCell;
use crate::bakeoff_tiles::{GlyphMetricsTable, SliceTileCache};
use crate::loaded_world::LoadedWorld;
use overlays::WorldOverlaySlots;
use std::sync::Arc;

/// Shared upload-once GPU-First cache for a single world (`Sync`-safe across Rayon workers).
///
/// Built once per world from `LoadedWorld` + `SliceTileCache` + `GlyphMetricsTable`.
/// Individual `CityGpuScene`s and all 15 on-demand world overlays are compiled lazily on first
/// request via lock-free `RayonOnceCell` slots (zero cold-start cost when hidden).
pub struct WorldGpuCache {
    pub terrain: WorldTerrainGpuTables,
    pub scene: WorldGpuScene,
    pub labels: WorldGpuLabels,
    overlays: WorldOverlaySlots,
    cities: Vec<RayonOnceCell<Option<Arc<CityGpuScene>>>>,
    pub rural_sites: RuralSiteCache,
}

impl WorldGpuCache {
    /// Builds all upload-once world GPU buffers concurrently via Rayon (terrain tables, 16×16 RTC
    /// world geometry, and 9-layer world label records). Does NOT pre-synthesize any city or lazy overlay!
    pub fn build(world: &LoadedWorld, slice_cache: &SliceTileCache, atlas: &GlyphMetricsTable) -> Self {
        world.ensure_tile_caches();
        Self::build_from_cached(world, slice_cache, atlas)
    }

    /// The cache a warmed scene makes, and the tile cache it was built from.
    pub fn from_warm(world: &LoadedWorld, warm: WarmScene) -> (Self, Arc<SliceTileCache>) {
        let WarmScene { slice_cache, terrain, scene, labels } = warm;
        let cities = (0..slice_cache.settlements.len()).map(|_| RayonOnceCell::new()).collect();
        let rural_sites = RuralSiteCache::build(&world.state);
        (Self { terrain, scene, labels, overlays: WorldOverlaySlots::new(), cities, rural_sites }, slice_cache)
    }

    /// Builds `WorldGpuCache` from a shared `&LoadedWorld` whose tile caches were already
    /// initialized (e.g. by `SliceTileCache::build`).
    pub fn build_from_cached(world: &LoadedWorld, slice_cache: &SliceTileCache, atlas: &GlyphMetricsTable) -> Self {
        let (terrain, (scene, labels)) = rayon::join(
            || WorldTerrainGpuTables::build(world),
            || {
                rayon::join(
                    || WorldGpuScene::build(world, slice_cache),
                    || WorldGpuLabels::build(world, slice_cache, atlas),
                )
            },
        );
        let cities = (0..slice_cache.settlements.len()).map(|_| RayonOnceCell::new()).collect();
        let rural_sites = RuralSiteCache::build(&world.state);
        Self { terrain, scene, labels, overlays: WorldOverlaySlots::new(), cities, rural_sites }
    }

    /// Rebuilds this cache's world labels for `world`, whose names changed; terrain, geometry,
    /// overlays and compiled cities are kept.
    pub fn relabel(&mut self, world: &LoadedWorld, slice_cache: &SliceTileCache, atlas: &GlyphMetricsTable) {
        self.labels = WorldGpuLabels::build(world, slice_cache, atlas);
    }

    /// Lock-free O(1) lookup / single-flight lazy compilation of a world polygon overlay:
    /// `Biomes`, `Provinces`, `Municipalities`, `Religions`, `Languages`, `Cultures`, `LandUse`,
    /// or `SeismicZones`. Returns `None` for non-overlay layers.
    pub fn resolve_poly_overlay(
        &self,
        world: &LoadedWorld,
        layer_id: StudioLayerId,
    ) -> Option<Arc<ChunkedPolyLayer>> {
        self.overlays.resolve_poly(world, self.scene.world_merc_bounds, layer_id)
    }

    /// Lock-free O(1) lookup / single-flight lazy compilation of a world line overlay:
    /// `ProvinceBorders`, `MunicipalityBorders`, `FaultLines`, `RailServices`, `Airships`,
    /// `Teleportation`, or `Cells`. Returns `None` for non-overlay layers.
    pub fn resolve_line_overlay(
        &self,
        world: &LoadedWorld,
        layer_id: StudioLayerId,
    ) -> Option<Arc<ChunkedLineLayer>> {
        self.overlays.resolve_line(world, self.scene.world_merc_bounds, layer_id)
    }

    /// Returns whether lazy overlay `layer_id` has already been compiled.
    #[inline]
    pub fn is_overlay_compiled(&self, layer_id: StudioLayerId) -> bool {
        self.overlays.is_compiled(layer_id)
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

    /// Lock-free O(1) lookup / single-flight lazy compilation of standalone `RuralSite` `index`.
    pub fn resolve_rural_site_scene(
        &self,
        world: &LoadedWorld,
        atlas: &GlyphMetricsTable,
        index: usize,
    ) -> Option<Arc<RuralSiteGpuScene>> {
        self.rural_sites.resolve(world, atlas, index)
    }

    /// Returns whether standalone `RuralSite` `index` has already been compiled.
    #[inline]
    pub fn is_rural_site_compiled(&self, index: usize) -> bool {
        self.rural_sites.is_compiled(index)
    }
}
