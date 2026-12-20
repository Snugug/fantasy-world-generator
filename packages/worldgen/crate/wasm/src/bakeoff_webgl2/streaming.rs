//! Tile cache, streaming scheduler synchronization (cancel stale + prioritized request BEFORE
//! draining `pop_ready()`), failed-upload retry guard, and reusable scratch buffers for Candidate C.

use rustc_hash::FxHashMap;
use web_sys::WebGl2RenderingContext as GL;

use crate::bakeoff_runtime::{
    lon_lat_to_mercator, now_ms, resolve_slots_into, CameraState, LruTileCache, RenderSlot,
    TileKey, TileScheduler, DEFAULT_TILE_CACHE_CAPACITY,
};

use super::gpu_tile::{GpuTile, TileUploadScratch};
use super::stats::TileTimingSample;

const MAX_UPLOAD_RETRIES: u8 = 2;

/// Owns the GPU tile LRU cache, slot resolution buffers, retry guard, and tile timing samples.
pub struct TileStreamState {
    cache: LruTileCache<GpuTile>,
    cached_gpu_bytes: u64,
    next_vao_id: u64,
    requested_at: FxHashMap<TileKey, f64>,
    failed_uploads: FxHashMap<TileKey, u8>,
    slots_buf: Vec<RenderSlot>,
    missing_buf: Vec<TileKey>,
    to_request_buf: Vec<TileKey>,
    upload_scratch: TileUploadScratch,
    samples: Vec<TileTimingSample>,
}

impl TileStreamState {
    pub fn new() -> Self {
        Self {
            cache: LruTileCache::new(DEFAULT_TILE_CACHE_CAPACITY),
            cached_gpu_bytes: 0,
            next_vao_id: 0,
            requested_at: FxHashMap::default(),
            failed_uploads: FxHashMap::default(),
            slots_buf: Vec::with_capacity(24),
            missing_buf: Vec::with_capacity(24),
            to_request_buf: Vec::with_capacity(24),
            upload_scratch: TileUploadScratch::default(),
            samples: Vec::new(),
        }
    }

    pub fn clear(&mut self, gl: &GL) {
        self.requested_at.clear();
        self.failed_uploads.clear();
        self.samples.clear();
        for (_, mut tile) in self.cache.clear() {
            tile.dispose(gl);
        }
        self.cached_gpu_bytes = 0;
    }

    pub fn sync_requests(&mut self, camera: &CameraState, scheduler: &TileScheduler) {
        resolve_slots_into(
            camera,
            &|k| self.cache.contains(k),
            4,
            &mut self.slots_buf,
            &mut self.missing_buf,
        );
        self.to_request_buf.clear();
        for &k in &self.missing_buf {
            if self.failed_uploads.get(&k).copied().unwrap_or(0) < MAX_UPLOAD_RETRIES {
                self.to_request_buf.push(k);
            }
        }
        scheduler.cancel_stale(&self.to_request_buf);
        self.requested_at.retain(|k, _| self.to_request_buf.contains(k));
        if self.to_request_buf.is_empty() {
            return;
        }
        let now = now_ms();
        for &k in &self.to_request_buf {
            self.requested_at.entry(k).or_insert(now);
        }
        let [cx, cy] = lon_lat_to_mercator(camera.center_lon, camera.center_lat);
        scheduler.request_tiles_prioritized(&self.to_request_buf, cx, cy);
    }

    pub fn drain_ready(
        &mut self,
        gl: &GL,
        scheduler: &TileScheduler,
        upload_budget_ms: f64,
        float_linear: bool,
    ) -> usize {
        let drain_t0 = now_ms();
        let mut uploaded = 0usize;
        while let Some(ready) = scheduler.pop_ready() {
            let up_t0 = now_ms();
            let gpu_tile = match GpuTile::upload(
                gl,
                &ready.tile,
                &mut self.upload_scratch,
                float_linear,
                &mut self.next_vao_id,
            ) {
                Ok(t) => {
                    self.failed_uploads.remove(&ready.key);
                    t
                }
                Err(_) => {
                    *self.failed_uploads.entry(ready.key).or_insert(0) += 1;
                    self.requested_at.remove(&ready.key);
                    continue;
                }
            };
            let upload_ms = (now_ms() - up_t0).max(0.0);
            let min_total = ready.queue_wait_ms + ready.compile_ms + upload_ms;
            let total_ms = self
                .requested_at
                .remove(&ready.key)
                .map(|req| (now_ms() - req).max(min_total))
                .unwrap_or(min_total);

            self.cached_gpu_bytes += gpu_tile.gpu_bytes;
            for (_, mut evicted) in self.cache.insert_default_pinned(ready.key, gpu_tile) {
                self.cached_gpu_bytes = self.cached_gpu_bytes.saturating_sub(evicted.gpu_bytes);
                evicted.dispose(gl);
            }
            self.samples.push(TileTimingSample {
                z: ready.key.z,
                x: ready.key.x,
                y: ready.key.y,
                total_ms,
                queue_wait_ms: ready.queue_wait_ms,
                compile_ms: ready.compile_ms,
                cpu_prep_ms: ready.compile_ms,
                upload_ms,
            });
            uploaded += 1;
            if upload_budget_ms > 0.0 && (now_ms() - drain_t0) >= upload_budget_ms {
                break;
            }
        }
        uploaded
    }

    pub fn pump(
        &mut self,
        gl: &GL,
        camera: &CameraState,
        scheduler: &TileScheduler,
        upload_budget_ms: f64,
        float_linear: bool,
    ) -> u32 {
        self.sync_requests(camera, scheduler);
        if self.drain_ready(gl, scheduler, upload_budget_ms, float_linear) > 0 {
            self.sync_requests(camera, scheduler);
        }
        self.to_request_buf.len().max(scheduler.pending_count()) as u32
    }

    pub fn touch_slots(&mut self) {
        for slot in &self.slots_buf {
            let _ = self.cache.get(slot.data);
        }
    }

    pub fn resolve_for_capture(&mut self, camera: &CameraState) {
        resolve_slots_into(
            camera,
            &|k| self.cache.contains(k),
            4,
            &mut self.slots_buf,
            &mut self.missing_buf,
        );
    }

    #[inline]
    pub fn cache(&self) -> &LruTileCache<GpuTile> {
        &self.cache
    }

    #[inline]
    pub fn slots(&self) -> &[RenderSlot] {
        &self.slots_buf
    }

    #[inline]
    pub fn samples(&self) -> &[TileTimingSample] {
        &self.samples
    }

    #[inline]
    pub fn cached_gpu_bytes(&self) -> u64 {
        self.cached_gpu_bytes
    }
}

impl Default for TileStreamState {
    fn default() -> Self {
        Self::new()
    }
}
