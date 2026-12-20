//! Internal frame/resource orchestration helpers for `BakeoffWebGl2GpuEngine` (`AttachedWorld`,
//! terrain RTT tile batching, lazy city preparation, scene execution, and GPU byte accounting).

use std::sync::Arc;

use fmg_worldgen::bakeoff_tiles::{GlyphMetricsTable, SliceTileCache};
use fmg_worldgen::bakeoff_world_gpu::WorldGpuCache;
use fmg_worldgen::loaded_world::LoadedWorld;

use crate::bakeoff_runtime::{resolve_slots_into, slice_draw_plan_ref, visible_world_bounds_nx_ny};

use super::cities::CityGpuManager;
use super::render_exec::{execute_frame_draws, ExecCtx};
use super::render_plan::record_frame_draws;
use super::stats::{now_ms, TileTimingSample};
use super::terrain_rtt::{rasterize_tile_cpu_fallback, TerrainRttGpu};
use super::world_gpu::{next_gpu_tag, GpuWorldBuffers};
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
    pub(super) fn clear_attached(&mut self) {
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
            + self.targets.tracked_gpu_bytes()
            + self.ubos.gpu_bytes();
        if let Some(att) = self.attached.as_ref() {
            total += att.terrain_rtt.table_gpu_bytes
                + att.world_bufs.total_gpu_bytes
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

    fn rasterize_missing_batch(&mut self, budget: usize) {
        let Some(att) = self.attached.as_ref() else { return };
        let Some(empty_vao) = self.empty_vao.as_ref() else { return };
        let use_gpu_rtt = self.caps.color_buffer_float
            && att.terrain_rtt.begin_rtt_batch(&self.gl, &self.programs, empty_vao);

        for i in 0..budget {
            let key = self.missing_scratch[i];
            let t0 = now_ms();
            let res = if use_gpu_rtt {
                att.terrain_rtt.rasterize_tile_gpu(&self.gl, key, self.caps.float_linear, next_gpu_tag())
            } else {
                rasterize_tile_cpu_fallback(&self.gl, &att.world, key, self.caps.float_linear, next_gpu_tag())
            };
            let elapsed = (now_ms() - t0).max(0.0);
            if let Ok(tile) = res {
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
                    gpu_compute_ms: use_gpu_rtt.then_some(elapsed),
                    cpu_prep_ms: (!use_gpu_rtt).then_some(elapsed),
                    upload_ms: 0.0,
                });
            }
        }
        if use_gpu_rtt {
            att.terrain_rtt.end_rtt_batch(&self.gl);
        }
    }

    pub(super) fn prepare_and_draw_scene(&mut self, now: f64, allow_sync_cities: bool) -> usize {
        let Some(att) = self.attached.as_mut() else { return 0 };
        let Some(empty_vao) = self.empty_vao.as_ref() else { return 0 };
        let view_bounds = visible_world_bounds_nx_ny(&self.camera);
        att.cities.prepare_visible(
            &self.gl,
            view_bounds,
            self.camera.zoom,
            allow_sync_cities,
            &att.world,
            &att.slice_cache,
            &att.atlas,
            &att.world_gpu,
            &mut self.frame_scratch.visible_cities,
        );
        let draw_plan = slice_draw_plan_ref(self.theme);
        record_frame_draws(
            &self.camera,
            draw_plan,
            &self.slots_scratch,
            &att.world_gpu,
            &att.world_bufs,
            &att.cities,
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
}
