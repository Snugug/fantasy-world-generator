//! Lazy on-demand `CityGpuScene` Rayon synthesis & persistent `FxHashMap<usize, GpuCityEntry>`
//! cache (`CityGpuManager`) for Contender A: non-blocking `rayon::spawn` during panning and
//! parallel Rayon batching (`into_par_iter`) during `waitForSettled`.

#![cfg(web_sys_unstable_apis)]

use std::sync::{Arc, Mutex};

use fmg_worldgen::bakeoff_tiles::{GlyphMetricsTable, SliceTileCache};
use fmg_worldgen::bakeoff_world_gpu::{CityGpuScene, WorldGpuCache};
use fmg_worldgen::loaded_world::LoadedWorld;
use rayon::prelude::*;
use rustc_hash::{FxHashMap, FxHashSet};
use wasm_bindgen::JsError;
use web_sys::GpuDevice;

use crate::bakeoff_runtime::{mercator_to_lon_lat, visible_world_bounds_nx_ny, CameraState};

use super::city_gpu::GpuCityEntry;
use super::device::now_ms;
use super::layouts::GpuFirstLayouts;

struct ReadyCity {
    index: usize,
    scene: Option<Arc<CityGpuScene>>,
    compile_ms: f64,
}

/// Timing sample emitted when a lazy city finishes synthesis & GPU upload.
pub struct CityUploadSample {
    pub index: usize,
    pub compile_ms: f64,
    pub upload_ms: f64,
}

/// Manages lazy on-demand `CityGpuScene` synthesis (Rayon) and persistent GPU cache.
pub struct CityGpuManager {
    world: Arc<LoadedWorld>,
    slice_cache: Arc<SliceTileCache>,
    atlas: Arc<GlyphMetricsTable>,
    world_gpu_cache: Arc<WorldGpuCache>,
    cache: FxHashMap<usize, Option<GpuCityEntry>>,
    in_flight: FxHashSet<usize>,
    ready: Arc<Mutex<Vec<ReadyCity>>>,
    gpu_bytes: u64,
}

impl CityGpuManager {
    pub fn new(
        world: Arc<LoadedWorld>,
        slice_cache: Arc<SliceTileCache>,
        atlas: Arc<GlyphMetricsTable>,
        world_gpu_cache: Arc<WorldGpuCache>,
    ) -> Self {
        Self {
            world,
            slice_cache,
            atlas,
            world_gpu_cache,
            cache: FxHashMap::default(),
            in_flight: FxHashSet::default(),
            ready: Arc::new(Mutex::new(Vec::new())),
            gpu_bytes: 0,
        }
    }

    /// Returns settlement indices intersecting the viewport when `cam.zoom >= 7.0`.
    pub fn visible_settlement_indices(&self, cam: &CameraState) -> Vec<usize> {
        if cam.zoom < 7.0 {
            return Vec::new();
        }
        let [min_nx, min_ny, max_nx, max_ny] = visible_world_bounds_nx_ny(cam);
        let [min_lon, max_lat] = mercator_to_lon_lat(min_nx, min_ny);
        let [max_lon, min_lat] = mercator_to_lon_lat(max_nx, max_ny);
        self.slice_cache
            .settlements_in_bounds(min_lon, min_lat, max_lon, max_lat)
            .into_iter()
            .map(|s| s.index)
            .collect()
    }

    #[inline]
    pub fn get(&self, index: usize) -> Option<&GpuCityEntry> {
        self.cache.get(&index).and_then(Option::as_ref)
    }

    #[inline]
    pub fn pending_count(&self) -> usize {
        self.in_flight.len()
    }

    #[inline]
    pub fn tracked_gpu_bytes(&self) -> u64 {
        self.gpu_bytes
    }

    /// Drains any background-synthesized cities and uploads them within `budget_ms`.
    pub fn drain_ready(
        &mut self,
        device: &GpuDevice,
        layouts: &GpuFirstLayouts,
        budget_ms: f64,
    ) -> Result<Vec<CityUploadSample>, JsError> {
        let items: Vec<ReadyCity> = {
            let mut q = self.ready.lock().unwrap();
            std::mem::take(&mut *q)
        };
        if items.is_empty() {
            return Ok(Vec::new());
        }
        let t0 = now_ms();
        let mut samples = Vec::new();
        let mut deferred = Vec::new();
        for (i, item) in items.into_iter().enumerate() {
            if i > 0 && budget_ms > 0.0 && (now_ms() - t0) >= budget_ms {
                deferred.push(item);
                continue;
            }
            self.in_flight.remove(&item.index);
            let s = self.upload_one(device, layouts, item.index, item.scene.as_deref(), item.compile_ms)?;
            samples.push(s);
        }
        if !deferred.is_empty() {
            self.ready.lock().unwrap().extend(deferred);
        }
        Ok(samples)
    }

    /// Spawns non-blocking Rayon synthesis for any uncached visible settlements (used during pan).
    pub fn request_visible_async(&mut self, indices: &[usize]) {
        for &idx in indices {
            if self.cache.contains_key(&idx) || !self.in_flight.insert(idx) {
                continue;
            }
            let world = Arc::clone(&self.world);
            let slice = Arc::clone(&self.slice_cache);
            let atlas = Arc::clone(&self.atlas);
            let wgc = Arc::clone(&self.world_gpu_cache);
            let ready = Arc::clone(&self.ready);
            rayon::spawn(move || {
                let t0 = now_ms();
                let scene = wgc.resolve_city_scene(&world, &slice, &atlas, idx);
                let compile_ms = (now_ms() - t0).max(0.0);
                ready.lock().unwrap().push(ReadyCity { index: idx, scene, compile_ms });
            });
        }
    }

    /// Compiles ALL missing visible settlements in parallel via Rayon and uploads them immediately.
    pub fn settle_visible_sync(
        &mut self,
        device: &GpuDevice,
        layouts: &GpuFirstLayouts,
        indices: &[usize],
    ) -> Result<Vec<CityUploadSample>, JsError> {
        let mut samples = self.drain_ready(device, layouts, 0.0)?;
        let missing: Vec<usize> = indices
            .iter()
            .copied()
            .filter(|i| !self.cache.contains_key(i))
            .collect();
        if missing.is_empty() {
            return Ok(samples);
        }
        let world = &self.world;
        let slice = &self.slice_cache;
        let atlas = &self.atlas;
        let wgc = &self.world_gpu_cache;
        let compiled: Vec<(usize, Option<Arc<CityGpuScene>>, f64)> = missing
            .into_par_iter()
            .map(|idx| {
                let t0 = now_ms();
                let scene = wgc.resolve_city_scene(world, slice, atlas, idx);
                (idx, scene, (now_ms() - t0).max(0.0))
            })
            .collect();
        for (idx, scene, compile_ms) in compiled {
            self.in_flight.remove(&idx);
            if !self.cache.contains_key(&idx) {
                samples.push(self.upload_one(device, layouts, idx, scene.as_deref(), compile_ms)?);
            }
        }
        Ok(samples)
    }

    fn upload_one(
        &mut self,
        device: &GpuDevice,
        layouts: &GpuFirstLayouts,
        index: usize,
        scene: Option<&CityGpuScene>,
        compile_ms: f64,
    ) -> Result<CityUploadSample, JsError> {
        let t0 = now_ms();
        let entry = match scene {
            Some(sc) => {
                let e = GpuCityEntry::upload(device, layouts, sc)?;
                self.gpu_bytes += e.gpu_bytes;
                Some(e)
            }
            None => None,
        };
        let upload_ms = (now_ms() - t0).max(0.0);
        self.cache.insert(index, entry);
        Ok(CityUploadSample { index, compile_ms, upload_ms })
    }

    pub fn destroy(&mut self) {
        self.in_flight.clear();
        self.ready.lock().unwrap().clear();
        for (_, entry) in self.cache.drain() {
            if let Some(mut e) = entry {
                e.destroy();
            }
        }
        self.gpu_bytes = 0;
    }
}
