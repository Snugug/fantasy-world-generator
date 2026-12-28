//! Per-frame work of `BakeoffWebGl2GpuEngine`: lazy overlay GPU uploads, terrain RTT tile
//! batching, lazy city preparation, scene execution and capture.

use rayon::prelude::*;
use wasm_bindgen::JsError;
use web_sys::WebGl2RenderingContext as GL;

use crate::bakeoff_runtime::{
    resolve_slots_into, studio_draw_plan_ref, visible_world_bounds_nx_ny, LruTileCache, TileKey,
};

use super::cities::{SiteSources, SiteView};
use super::gl_helpers::flip_rgba_rows_top_down;
use super::render_exec::{execute_frame_draws, ExecCtx, FrameGlState};
use super::render_plan::{record_frame_draws, FrameInputs};
use super::terrain_rtt::{compute_terrain_tile_elev_cpu, upload_terrain_tile_elev, TerrainTileTex};
use super::world_gpu::next_gpu_tag;
use super::BakeoffWebGl2GpuEngine;

impl BakeoffWebGl2GpuEngine {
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
        let inserted = self.rasterize_missing_batch(budget);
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
        // If no tiles could be created/uploaded (e.g. context loss or allocation failure), report
        // 0 remaining rather than trapping the host in an infinite zero-progress retry loop.
        if inserted == 0 { 0 } else { self.missing_scratch.len() }
    }

    fn rasterize_missing_batch(&mut self, budget: usize) -> usize {
        let (Some(att), Some(empty_vao)) = (self.attached.as_ref(), self.empty_vao.as_ref()) else {
            return 0;
        };
        let (gl, float_linear) = (&self.gl, self.caps.float_linear);
        let cache = &mut self.terrain_cache;
        let keys = &self.missing_scratch[..budget];
        let use_gpu_rtt = self.caps.color_buffer_float
            && !self.caps.is_software_renderer
            && att.terrain_rtt.begin_rtt_batch(gl, &self.programs, empty_vao);

        let mut inserted = 0usize;
        if use_gpu_rtt {
            for &key in keys {
                if let Ok(tile) = att.terrain_rtt.rasterize_tile_gpu(gl, key, float_linear, next_gpu_tag()) {
                    insert_terrain_tile(gl, cache, key, tile);
                    inserted += 1;
                }
            }
            att.terrain_rtt.end_rtt_batch(gl);
            return inserted;
        }

        // Software WebGL2 (SwiftShader/llvmpipe) or no EXT_color_buffer_float: rasterize batch in
        // parallel across the Rayon pool, then upload each R32F texture sequentially.
        let world = &*att.world;
        let planes: Vec<(TileKey, Result<Vec<f32>, String>)> = keys
            .par_iter()
            .map(|&key| (key, compute_terrain_tile_elev_cpu(world, key)))
            .collect();
        for (key, plane) in planes {
            let Ok(elev) = plane else { continue };
            if let Ok(tile) = upload_terrain_tile_elev(gl, &elev, float_linear, next_gpu_tag()) {
                insert_terrain_tile(gl, cache, key, tile);
                inserted += 1;
            }
        }
        inserted
    }

    pub(super) fn prepare_and_draw_scene(&mut self, allow_sync_cities: bool) -> usize {
        let Some(att) = self.attached.as_mut() else { return 0 };
        let Some(empty_vao) = self.empty_vao.as_ref() else { return 0 };

        // Lazy on-demand compilation & upload for any newly visible world overlays (0 ms when hidden).
        att.world_bufs
            .overlays
            .ensure_visible(&self.gl, self.visibility_mask, &att.world, &att.world_gpu);

        let view = SiteView {
            bounds: visible_world_bounds_nx_ny(&self.camera),
            zoom: self.camera.zoom,
            allow_sync: allow_sync_cities,
        };
        let src = SiteSources {
            world: &att.world,
            slice_cache: &att.slice_cache,
            atlas: &att.atlas,
            world_gpu: &att.world_gpu,
        };
        att.cities.prepare_visible(&self.gl, view, &src, &mut self.frame_scratch.visible_cities);
        att.cities.prepare_visible_rural(&self.gl, view, &src, &mut self.frame_scratch.visible_rural);
        let inputs = FrameInputs {
            cam: &self.camera,
            draw_plan: studio_draw_plan_ref(self.theme),
            visibility_mask: self.visibility_mask,
            layer_opacities: &self.layer_opacities,
            terrain_slots: &self.slots_scratch,
            world_gpu: &att.world_gpu,
            world_bufs: &att.world_bufs,
            cities: &att.cities,
            highlight_ring: &self.highlight_ring,
        };
        record_frame_draws(&inputs, &mut self.ubos, &mut self.frame_scratch);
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
        execute_frame_draws(
            &ctx,
            self.theme,
            &self.camera,
            FrameGlState {
                ubos: &mut self.ubos,
                state: &mut self.state_cache,
                label_streams: &mut self.label_streams,
            },
            &self.frame_scratch,
        );
        att.cities.pending_count()
    }

    pub(super) fn render_frame_inner(&mut self, max_rtt_tiles: u32) -> u32 {
        if self.disposed || self.attached.is_none() {
            self.last_pending_terrain_tiles = 0;
            return 0;
        }
        let (fb_w, fb_h) = (self.camera.fb_width(), self.camera.fb_height());
        if self.targets.ensure(&self.gl, fb_w, fb_h, !self.caps.is_software_renderer).is_err() {
            self.last_pending_terrain_tiles = 0;
            return 0;
        }
        let remaining_tiles = self.ensure_visible_terrain_tiles(max_rtt_tiles);
        self.last_pending_terrain_tiles = remaining_tiles as u32;
        let pending_cities = self.prepare_and_draw_scene(false);
        if let Some(sync) = self.in_flight_sync.take() {
            self.gl.delete_sync(Some(&sync));
        }
        self.in_flight_sync = self.gl.fence_sync(GL::SYNC_GPU_COMMANDS_COMPLETE, 0);
        self.gl.flush();
        (remaining_tiles + pending_cities) as u32
    }

    /// Returns `(width, height, RGBA rows top-down)` of the freshly drawn default framebuffer.
    pub(super) fn capture_rgba_inner(&mut self) -> Result<(u32, u32, Vec<u8>), JsError> {
        if self.disposed || self.attached.is_none() {
            return Err(JsError::new("BakeoffWebGl2GpuEngine not ready for capture"));
        }
        let _ = self.ensure_visible_terrain_tiles(0);
        let _ = self.prepare_and_draw_scene(true);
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
        Ok((w as u32, h as u32, rgba))
    }
}

/// Caches a freshly drawn terrain tile, releasing the textures of any tile it pushes out.
fn insert_terrain_tile(gl: &GL, cache: &mut LruTileCache<TerrainTileTex>, key: TileKey, tile: TerrainTileTex) {
    for (_, evicted) in cache.insert_default_pinned(key, tile) {
        evicted.dispose(gl);
    }
}
