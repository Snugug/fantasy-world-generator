//! Internal frame/resource orchestration helpers for `BakeoffWebGl2GpuEngine` (`AttachedWorld`,
//! direct `Arc<LoadedWorld>` attachment, lazy overlay GPU uploads, terrain RTT tile batching,
//! lazy city preparation, scene execution, and GPU byte accounting).

use std::sync::Arc;

use fmg_worldgen::bakeoff_tiles::{GlyphMetricsTable, SliceTileCache};
use fmg_worldgen::bakeoff_world_gpu::{WarmScene, WorldGpuCache};
use fmg_worldgen::loaded_world::LoadedWorld;
use wasm_bindgen::JsError;

use crate::bakeoff_runtime::{
    clamp_lat, decode_glyph_atlas, resolve_slots_into, studio_draw_plan_ref,
    visible_world_bounds_nx_ny, TileKey,
};

use super::cities::CityGpuManager;
use super::gl_helpers::{flip_rgba_rows_top_down, upload_glyph_atlas};
use super::render_exec::{execute_frame_draws, ExecCtx};
use web_sys::WebGl2RenderingContext as GL;
use super::render_plan::record_frame_draws;
use super::stats::{now_ms, TileTimingSample};
use super::terrain_rtt::{compute_terrain_tile_elev_cpu, upload_terrain_tile_elev, TerrainRttGpu, TerrainTileTex};
use super::world_gpu::{next_gpu_tag, GpuWorldBuffers};
use rayon::prelude::*;
use super::BakeoffWebGl2GpuEngine;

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
        self.attach_world_gpu(world, cache, world_gpu, atlas, glyph_atlas_r8, atlas_w, atlas_h)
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
        let (world_gpu, cache) = WorldGpuCache::from_warm(&world, warm, &atlas);
        self.attach_world_gpu(world, cache, Arc::new(world_gpu), atlas, glyph_atlas_r8, atlas_w, atlas_h)
    }

    /// Rust-internal direct attachment from an already-compiled `Arc<WorldGpuCache>`.
    #[allow(clippy::too_many_arguments)]
    pub fn attach_world_gpu(
        &mut self,
        world: Arc<LoadedWorld>,
        slice_cache: Arc<SliceTileCache>,
        world_gpu: Arc<WorldGpuCache>,
        atlas: Arc<GlyphMetricsTable>,
        glyph_atlas_r8: &[u8],
        atlas_w: u32,
        atlas_h: u32,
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

        if let Some((tex, bytes)) = upload_glyph_atlas(&self.gl, glyph_atlas_r8, atlas_w, atlas_h)
            .map_err(|e| JsError::new(&e))?
        {
            self.glyph_atlas_tex = Some((tex, next_gpu_tag()));
            self.glyph_atlas_bytes = bytes;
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
        self.highlight_ring.clear(&self.gl);
        for (_, tile) in self.terrain_cache.clear() {
            tile.dispose(&self.gl);
        }
        self.terrain_tile_bytes = 0;
        self.tile_samples.clear();
        if let Some((tex, _)) = self.glyph_atlas_tex.take() {
            self.gl.delete_texture(Some(&tex));
        }
        self.glyph_atlas_bytes = 0;
        if let Some(mut att) = self.attached.take() {
            att.cities.dispose(&self.gl);
            att.world_bufs.dispose(&self.gl);
            att.terrain_rtt.dispose(&self.gl);
        }
    }

    pub(super) fn tracked_gpu_bytes(&self) -> u64 {
        let mut total = self.terrain_tile_bytes
            + self.glyph_atlas_bytes
            + self.highlight_ring.gpu_bytes
            + self.targets.tracked_gpu_bytes()
            + self.ubos.gpu_bytes();
        if let Some(att) = self.attached.as_ref() {
            total += att.terrain_rtt.table_gpu_bytes
                + att.world_bufs.tracked_gpu_bytes()
                + att.cities.total_gpu_bytes;
        }
        total
    }

    pub(super) fn ensure_visible_terrain_tiles(&mut self, max_rtt_tiles: u32) -> usize {
        resolve_slots_into(
            &self.camera,
            &|k| self.terrain_cache.contains(k),
            4,
            &mut self.slots_scratch,
            &mut self.missing_scratch,
        );
        if self.missing_scratch.is_empty() {
            return 0;
        }
        let budget = if max_rtt_tiles == 0 {
            self.missing_scratch.len()
        } else {
            (max_rtt_tiles as usize).min(self.missing_scratch.len())
        };
        self.rasterize_missing_batch(budget);
        resolve_slots_into(
            &self.camera,
            &|k| self.terrain_cache.contains(k),
            4,
            &mut self.slots_scratch,
            &mut self.missing_scratch,
        );
        for slot in &self.slots_scratch {
            let _ = self.terrain_cache.get(slot.data);
        }
        self.missing_scratch.len()
    }

    fn insert_terrain_tile(&mut self, key: TileKey, tile: TerrainTileTex, elapsed: f64, is_gpu: bool) {
        self.terrain_tile_bytes += tile.gpu_bytes;
        for (_, evicted) in self.terrain_cache.insert_default_pinned(key, tile) {
            self.terrain_tile_bytes = self.terrain_tile_bytes.saturating_sub(evicted.gpu_bytes);
            evicted.dispose(&self.gl);
        }
        self.tile_samples.push(TileTimingSample {
            z: key.z,
            x: key.x,
            y: key.y,
            total_ms: elapsed,
            gpu_compute_ms: is_gpu.then_some(elapsed),
            cpu_prep_ms: (!is_gpu).then_some(elapsed),
            upload_ms: 0.0,
        });
    }

    fn rasterize_missing_batch(&mut self, budget: usize) {
        if self.attached.is_none() || self.empty_vao.is_none() {
            return;
        }
        let use_gpu_rtt = self.caps.color_buffer_float
            && !self.caps.is_software_renderer
            && self.attached.as_ref().unwrap().terrain_rtt.begin_rtt_batch(
                &self.gl,
                &self.programs,
                self.empty_vao.as_ref().unwrap(),
            );

        if use_gpu_rtt {
            for i in 0..budget {
                let key = self.missing_scratch[i];
                let t0 = now_ms();
                let res = self.attached.as_ref().unwrap().terrain_rtt.rasterize_tile_gpu(
                    &self.gl,
                    key,
                    self.caps.float_linear,
                    next_gpu_tag(),
                );
                if let Ok(tile) = res {
                    let elapsed = (now_ms() - t0).max(0.0);
                    self.insert_terrain_tile(key, tile, elapsed, true);
                }
            }
            if let Some(att) = self.attached.as_ref() {
                att.terrain_rtt.end_rtt_batch(&self.gl);
            }
            return;
        }

        // Software WebGL2 (SwiftShader/llvmpipe) or no EXT_color_buffer_float: rasterize batch in
        // parallel across the Rayon pool, then upload each R32F texture sequentially.
        let keys: Vec<TileKey> = self.missing_scratch[..budget].to_vec();
        let world = Arc::clone(&self.attached.as_ref().unwrap().world);
        let t0 = now_ms();
        let planes: Vec<(TileKey, Result<Vec<f32>, String>)> = keys
            .par_iter()
            .map(|&key| (key, compute_terrain_tile_elev_cpu(&world, key)))
            .collect();
        let per_tile_ms = (now_ms() - t0).max(0.0) / (planes.len().max(1) as f64);
        for (key, plane) in planes {
            if let Ok(elev) = plane {
                if let Ok(tile) = upload_terrain_tile_elev(&self.gl, &elev, self.caps.float_linear, next_gpu_tag()) {
                    self.insert_terrain_tile(key, tile, per_tile_ms, false);
                }
            }
        }
    }

    pub(super) fn prepare_and_draw_scene(&mut self, now: f64, allow_sync_cities: bool) -> usize {
        let Some(att) = self.attached.as_mut() else { return 0 };
        let Some(empty_vao) = self.empty_vao.as_ref() else { return 0 };

        // Lazy on-demand compilation & upload for any newly visible world overlays (0 ms when hidden).
        att.world_bufs
            .overlays
            .ensure_visible(&self.gl, self.visibility_mask, &att.world, &att.world_gpu);

        let view_bounds = visible_world_bounds_nx_ny(&self.camera);
        att.cities.prepare_visible(
            &self.gl, view_bounds, self.camera.zoom, allow_sync_cities,
            &att.world, &att.slice_cache, &att.atlas, &att.world_gpu,
            &mut self.frame_scratch.visible_cities,
        );
        att.cities.prepare_visible_rural(
            &self.gl, view_bounds, self.camera.zoom, allow_sync_cities,
            &att.world, &att.atlas, &att.world_gpu, &mut self.frame_scratch.visible_rural,
        );
        let draw_plan = studio_draw_plan_ref(self.theme);
        record_frame_draws(
            &self.camera,
            draw_plan,
            self.visibility_mask,
            &self.layer_opacities,
            &self.slots_scratch,
            &att.world_gpu,
            &att.world_bufs,
            &att.cities,
            &self.highlight_ring,
            &mut self.ubos,
            &mut self.frame_scratch,
        );
        let ctx = ExecCtx {
            gl: &self.gl,
            programs: &self.programs,
            targets: &self.targets,
            empty_vao,
            empty_vao_tag: self.empty_vao_tag,
            glyph_atlas: self.glyph_atlas_tex.as_ref().map(|(t, tag)| (t, *tag)),
            terrain_cache: &self.terrain_cache,
            world_bufs: &att.world_bufs,
            cities: &att.cities,
            highlight_ring: &self.highlight_ring,
        };
        self.last_draw_calls = execute_frame_draws(
            &ctx,
            self.theme,
            &self.camera,
            &mut self.ubos,
            &mut self.state_cache,
            &self.frame_scratch,
            now,
        );
        att.cities.pending_count()
    }

    pub(super) fn render_frame_inner(
        &mut self,
        now: f64,
        max_rtt_tiles: u32,
        allow_sync_cities: bool,
        wait_gpu_done: bool,
    ) -> u32 {
        if self.disposed || self.attached.is_none() {
            return 0;
        }
        let (fb_w, fb_h) = (self.camera.fb_width(), self.camera.fb_height());
        if self.targets.ensure(&self.gl, fb_w, fb_h, !self.caps.is_software_renderer).is_err() {
            return 0;
        }
        self.timer_ring.begin_frame(&self.gl);
        let remaining_tiles = self.ensure_visible_terrain_tiles(max_rtt_tiles);
        let pending_cities = self.prepare_and_draw_scene(now, allow_sync_cities);
        self.timer_ring.end_frame(&self.gl);
        if let Some(sync) = self.in_flight_sync.take() {
            self.gl.delete_sync(Some(&sync));
        }
        if wait_gpu_done {
            self.gl.finish();
            self.timer_ring.poll(&self.gl);
        } else {
            self.in_flight_sync = self.gl.fence_sync(GL::SYNC_GPU_COMMANDS_COMPLETE, 0);
            self.gl.flush();
        }
        (remaining_tiles + pending_cities) as u32
    }

    pub(super) fn capture_rgba_inner(&mut self) -> Result<Vec<u8>, JsError> {
        if self.disposed || self.attached.is_none() {
            return Err(JsError::new("BakeoffWebGl2GpuEngine not ready for capture"));
        }
        let _ = self.ensure_visible_terrain_tiles(0);
        let _ = self.prepare_and_draw_scene(0.0, true);
        self.gl.finish();

        let (w, h) = (self.camera.fb_width() as usize, self.camera.fb_height() as usize);
        let mut rgba = vec![0u8; w * h * 4];
        self.gl.bind_framebuffer(GL::FRAMEBUFFER, None);
        self.gl
            .read_pixels_with_opt_u8_array(
                0, 0, w as i32, h as i32, GL::RGBA, GL::UNSIGNED_BYTE, Some(&mut rgba),
            )
            .map_err(|e| JsError::new(&format!("readPixels failed: {e:?}")))?;
        flip_rgba_rows_top_down(&mut rgba, w, h);
        Ok(rgba)
    }
}
