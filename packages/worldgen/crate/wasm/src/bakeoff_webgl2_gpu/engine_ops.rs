//! Per-frame work of `BakeoffWebGl2GpuEngine`: lazy overlay GPU uploads, terrain RTT tile
//! batching, lazy city preparation, scene execution, capture and GPU byte accounting.

use std::sync::Arc;

use rayon::prelude::*;
use wasm_bindgen::JsError;
use web_sys::WebGl2RenderingContext as GL;

use crate::bakeoff_runtime::{resolve_slots_into, studio_draw_plan_ref, visible_world_bounds_nx_ny, TileKey};

use super::gl_helpers::flip_rgba_rows_top_down;
use super::render_exec::{execute_frame_draws, ExecCtx};
use super::render_plan::record_frame_draws;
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

    fn insert_terrain_tile(&mut self, key: TileKey, tile: TerrainTileTex) {
        self.terrain_tile_bytes += tile.gpu_bytes;
        for (_, evicted) in self.terrain_cache.insert_default_pinned(key, tile) {
            self.terrain_tile_bytes = self.terrain_tile_bytes.saturating_sub(evicted.gpu_bytes);
            evicted.dispose(&self.gl);
        }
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
                let res = self.attached.as_ref().unwrap().terrain_rtt.rasterize_tile_gpu(
                    &self.gl,
                    key,
                    self.caps.float_linear,
                    next_gpu_tag(),
                );
                if let Ok(tile) = res {
                    self.insert_terrain_tile(key, tile);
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
        let planes: Vec<(TileKey, Result<Vec<f32>, String>)> = keys
            .par_iter()
            .map(|&key| (key, compute_terrain_tile_elev_cpu(&world, key)))
            .collect();
        for (key, plane) in planes {
            if let Ok(elev) = plane {
                if let Ok(tile) = upload_terrain_tile_elev(&self.gl, &elev, self.caps.float_linear, next_gpu_tag()) {
                    self.insert_terrain_tile(key, tile);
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
