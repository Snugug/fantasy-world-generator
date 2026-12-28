//! Attaching a world to `BakeoffWebGl2GpuEngine`: building or collecting its GPU scene, uploading
//! the upload-once buffers and the glyph atlas, and releasing the world attached before.

use std::sync::Arc;

use fmg_worldgen::bakeoff_tiles::{GlyphMetricsTable, SliceTileCache};
use fmg_worldgen::bakeoff_world_gpu::{WarmScene, WorldGpuCache};
use fmg_worldgen::loaded_world::LoadedWorld;
use wasm_bindgen::JsError;

use crate::bakeoff_runtime::{clamp_lat, decode_glyph_atlas};

use super::cities::CityGpuManager;
use super::gl_helpers::upload_glyph_atlas;
use super::terrain_rtt::TerrainRttGpu;
use super::world_gpu::{next_gpu_tag, GpuWorldBuffers};
use super::BakeoffWebGl2GpuEngine;

/// The glyph atlas as one 8-bit distance value per texel, row by row.
#[derive(Clone, Copy)]
pub struct GlyphAtlasImage<'a> {
    pub r8: &'a [u8],
    pub width: u32,
    pub height: u32,
}

pub(super) struct AttachedWorld {
    pub(super) world: Arc<LoadedWorld>,
    pub(super) slice_cache: Arc<SliceTileCache>,
    pub(super) atlas: Arc<GlyphMetricsTable>,
    pub(super) world_gpu: Arc<WorldGpuCache>,
    pub(super) terrain_rtt: TerrainRttGpu,
    pub(super) world_bufs: GpuWorldBuffers,
    pub(super) cities: CityGpuManager,
}

impl BakeoffWebGl2GpuEngine {
    /// Rust-internal direct world attachment (reused by `attach_world` and `WorldHandle`).
    pub fn attach_loaded_world(
        &mut self,
        world: Arc<LoadedWorld>,
        cache: Arc<SliceTileCache>,
        packed_glyph_metrics: &[f32],
        glyph_atlas_r8: &[u8],
        atlas_w: u32,
        atlas_h: u32,
    ) -> Result<Vec<f64>, JsError> {
        if self.disposed {
            return Err(JsError::new("BakeoffWebGl2GpuEngine already disposed"));
        }
        let atlas = decode_glyph_atlas(packed_glyph_metrics);
        world.ensure_tile_caches();
        let world_gpu = Arc::new(WorldGpuCache::build_from_cached(&world, &cache, &atlas));
        let image = GlyphAtlasImage { r8: glyph_atlas_r8, width: atlas_w, height: atlas_h };
        self.attach_world_gpu(world, cache, world_gpu, atlas, image)
    }

    /// Attaches a world whose scene was warmed on the pool: only its labels are still to build.
    pub fn attach_warm_world(
        &mut self,
        world: Arc<LoadedWorld>,
        warm: WarmScene,
        packed_glyph_metrics: &[f32],
        glyph_atlas_r8: &[u8],
        atlas_w: u32,
        atlas_h: u32,
    ) -> Result<Vec<f64>, JsError> {
        if self.disposed {
            return Err(JsError::new("BakeoffWebGl2GpuEngine already disposed"));
        }
        let atlas = decode_glyph_atlas(packed_glyph_metrics);
        let (world_gpu, cache) = WorldGpuCache::from_warm(&world, warm);
        let image = GlyphAtlasImage { r8: glyph_atlas_r8, width: atlas_w, height: atlas_h };
        self.attach_world_gpu(world, cache, Arc::new(world_gpu), atlas, image)
    }

    /// Rust-internal direct attachment from an already-compiled `Arc<WorldGpuCache>`.
    pub fn attach_world_gpu(
        &mut self,
        world: Arc<LoadedWorld>,
        slice_cache: Arc<SliceTileCache>,
        world_gpu: Arc<WorldGpuCache>,
        atlas: Arc<GlyphMetricsTable>,
        image: GlyphAtlasImage<'_>,
    ) -> Result<Vec<f64>, JsError> {
        if self.disposed {
            return Err(JsError::new("BakeoffWebGl2GpuEngine already disposed"));
        }
        self.programs.finish_links(&self.gl).map_err(|e| JsError::new(&e))?;
        self.clear_attached();

        let b = &world.state.meta.bounds;
        let bounds = vec![b.min_lon, b.min_lat, b.max_lon, b.max_lat];
        self.camera.center_lon = (b.min_lon + b.max_lon) * 0.5;
        self.camera.center_lat = clamp_lat((b.min_lat + b.max_lat) * 0.5);
        self.camera.planet_radius_m = world.state.meta.planet_radius_meters;

        let terrain_rtt = TerrainRttGpu::upload(&self.gl, &world_gpu.terrain)
            .map_err(|e| JsError::new(&e))?;
        let world_bufs = GpuWorldBuffers::upload(&self.gl, &world_gpu.scene, &world_gpu.labels)
            .map_err(|e| JsError::new(&e))?;
        let cities = CityGpuManager::new(&self.gl).map_err(|e| JsError::new(&e))?;

        if let Some(tex) = upload_glyph_atlas(&self.gl, image.r8, image.width, image.height)
            .map_err(|e| JsError::new(&e))?
        {
            self.glyph_atlas_tex = Some((tex, next_gpu_tag()));
        }
        self.attached = Some(AttachedWorld {
            world,
            slice_cache,
            atlas,
            world_gpu,
            terrain_rtt,
            world_bufs,
            cities,
        });
        Ok(bounds)
    }

    pub(super) fn clear_attached(&mut self) {
        if let Some(sync) = self.in_flight_sync.take() {
            self.gl.delete_sync(Some(&sync));
        }
        self.last_pending_terrain_tiles = 0;
        self.highlight_ring.clear(&self.gl);
        for (_, tile) in self.terrain_cache.clear() {
            tile.dispose(&self.gl);
        }
        if let Some((tex, _)) = self.glyph_atlas_tex.take() {
            self.gl.delete_texture(Some(&tex));
        }
        if let Some(mut att) = self.attached.take() {
            att.cities.dispose(&self.gl);
            att.world_bufs.dispose(&self.gl);
            att.terrain_rtt.dispose(&self.gl);
        }
    }
}
