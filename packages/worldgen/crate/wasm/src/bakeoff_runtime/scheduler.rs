//! Non-blocking bounded-concurrency Rayon tile compilation scheduler (`TileScheduler`):
//! - Built-in `scheduled` deduplication (`FxHashSet`) from enqueue until popped from `ready` or cancelled
//! - Center-first priority pending queue ordered by squared Mercator distance to viewport center
//! - Bounded active Rayon jobs (`max_active = (rayon::current_num_threads() / 2).clamp(2, 4)`)
//! - Cooperative `Arc<AtomicBool>` cancellation per active job
//! - Zero-allocation `pop_ready()` with `queue_wait_ms` + `compile_ms` telemetry
//! - Thread-local cached `web_sys::Performance` timer on `wasm32`

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use fmg_worldgen::bakeoff_tiles::{
    compile_slice_tile, CompiledSliceTile, GlyphMetricsTable, SliceTileCache,
};
use fmg_worldgen::loaded_world::LoadedWorld;

pub use super::cache::{
    should_pin_zoom, LruTileCache, DEFAULT_PIN_MAX_ZOOM, DEFAULT_TILE_CACHE_CAPACITY,
};
use super::camera::TileKey;
use super::scheduler_queue::{SchedulerState, SpawnSpec};

/// A compiled representative slice tile delivered asynchronously from a Rayon worker thread.
#[derive(Clone, Debug)]
pub struct ReadyTile {
    pub key: TileKey,
    pub tile: CompiledSliceTile,
    pub queue_wait_ms: f64,
    pub compile_ms: f64,
}

/// High-resolution monotonic timestamp in milliseconds (thread-local cached `Performance` on wasm32).
#[cfg(target_arch = "wasm32")]
pub fn now_ms() -> f64 {
    use std::cell::RefCell;
    use wasm_bindgen::JsCast;
    thread_local! {
        static PERF: RefCell<Option<Option<web_sys::Performance>>> = const { RefCell::new(None) };
    }
    PERF.with(|cell| {
        let mut slot = cell.borrow_mut();
        let perf = slot.get_or_insert_with(|| {
            js_sys::global()
                .dyn_into::<web_sys::WorkerGlobalScope>()
                .ok()
                .and_then(|g| g.performance())
        });
        perf.as_ref().map(|p| p.now()).unwrap_or_else(js_sys::Date::now)
    })
}

/// High-resolution monotonic timestamp in milliseconds (native host fallback).
#[cfg(not(target_arch = "wasm32"))]
pub fn now_ms() -> f64 {
    use std::sync::OnceLock;
    use std::time::Instant;
    static EPOCH: OnceLock<Instant> = OnceLock::new();
    EPOCH.get_or_init(Instant::now).elapsed().as_secs_f64() * 1000.0
}

#[inline]
fn default_max_active() -> usize {
    (rayon::current_num_threads() / 2).clamp(2, 4)
}

#[inline]
fn tile_center_dist_sq(key: TileKey, center_nx: f64, center_ny: f64) -> f64 {
    let inv_scale = 1.0 / (1u64 << key.z.min(30)) as f64;
    let dx = (key.x as f64 + 0.5) * inv_scale - center_nx;
    let dy = (key.y as f64 + 0.5) * inv_scale - center_ny;
    dx * dx + dy * dy
}

#[inline]
fn compile_tile_with_cancel(
    world: &LoadedWorld,
    cache: &SliceTileCache,
    atlas: &GlyphMetricsTable,
    key: TileKey,
    cancel: &AtomicBool,
) -> Option<CompiledSliceTile> {
    if cancel.load(Ordering::Relaxed) {
        return None;
    }
    // Cooperative cancellation hook: when Stage 1A merges `compile_slice_tile_cancellable`,
    // this single call site swaps straight to `compile_slice_tile_cancellable(..., cancel)`.
    let tile = compile_slice_tile(world, cache, atlas, key.z, key.x, key.y);
    if cancel.load(Ordering::Relaxed) {
        return None;
    }
    Some(tile)
}

struct SharedCore {
    world: Arc<LoadedWorld>,
    cache: Arc<SliceTileCache>,
    atlas: Arc<GlyphMetricsTable>,
    state: Mutex<SchedulerState>,
}

fn spawn_batch(core: &Arc<SharedCore>, batch: Vec<SpawnSpec>) {
    for spec in batch {
        let core = Arc::clone(core);
        rayon::spawn(move || run_worker_job(core, spec));
    }
}

fn run_worker_job(core: Arc<SharedCore>, spec: SpawnSpec) {
    let t_start = now_ms();
    let queue_wait_ms = (t_start - spec.enqueued_ms).max(0.0);
    let compiled = compile_tile_with_cancel(
        &core.world,
        &core.cache,
        &core.atlas,
        spec.key,
        &spec.cancel,
    );
    let compile_ms = (now_ms() - t_start).max(0.0);
    let next_batch = core
        .state
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .finish_job(&spec, compiled, queue_wait_ms, compile_ms);
    spawn_batch(&core, next_batch);
}

/// Non-blocking bounded-concurrency Rayon tile compiler queue owned by a worker engine.
pub struct TileScheduler {
    core: Arc<SharedCore>,
}

impl TileScheduler {
    pub fn new(
        world: Arc<LoadedWorld>,
        cache: Arc<SliceTileCache>,
        atlas: Arc<GlyphMetricsTable>,
    ) -> Self {
        Self::with_max_active(world, cache, atlas, default_max_active())
    }

    pub fn with_max_active(
        world: Arc<LoadedWorld>,
        cache: Arc<SliceTileCache>,
        atlas: Arc<GlyphMetricsTable>,
        max_active: usize,
    ) -> Self {
        Self {
            core: Arc::new(SharedCore {
                world,
                cache,
                atlas,
                state: Mutex::new(SchedulerState::new(max_active)),
            }),
        }
    }

    #[inline]
    pub fn world(&self) -> &Arc<LoadedWorld> {
        &self.core.world
    }

    #[inline]
    pub fn cache(&self) -> &Arc<SliceTileCache> {
        &self.core.cache
    }

    #[inline]
    pub fn atlas(&self) -> &Arc<GlyphMetricsTable> {
        &self.core.atlas
    }

    #[inline]
    pub fn capital_coord(&self) -> (f64, f64) {
        self.core.cache.capital_coord()
    }

    #[inline]
    pub fn world_bounds(&self) -> [f64; 4] {
        let b = &self.core.world.state.meta.bounds;
        [b.min_lon, b.min_lat, b.max_lon, b.max_lat]
    }

    #[inline]
    pub fn planet_radius_m(&self) -> f64 {
        self.core.world.state.meta.planet_radius_meters
    }

    /// Maximum concurrent Rayon tile compilation jobs permitted by this scheduler.
    pub fn max_active(&self) -> usize {
        self.core.state.lock().unwrap_or_else(|e| e.into_inner()).max_active
    }

    /// Returns `true` if `key` is currently pending, compiling, or awaiting `pop_ready`.
    pub fn is_scheduled(&self, key: TileKey) -> bool {
        self.core.state.lock().unwrap_or_else(|e| e.into_inner()).scheduled.contains(&key)
    }

    /// Enqueues `key` if not already pending, active, or queued in `ready`.
    pub fn request_tile(&self, key: TileKey) -> bool {
        let now = now_ms();
        let (added, batch) = {
            let mut st = self.core.state.lock().unwrap_or_else(|e| e.into_inner());
            let added = st.enqueue_one(key, 0.0, now);
            let batch = st.take_spawn_batch();
            (added, batch)
        };
        spawn_batch(&self.core, batch);
        added
    }

    /// Enqueues all missing tiles prioritized center-first by squared Mercator distance to
    /// `(center_nx, center_ny)` and starts up to `max_active` Rayon jobs.
    pub fn request_tiles_prioritized(
        &self,
        missing: &[TileKey],
        center_nx: f64,
        center_ny: f64,
    ) -> usize {
        if missing.is_empty() {
            return 0;
        }
        let now = now_ms();
        let (added_count, batch) = {
            let mut st = self.core.state.lock().unwrap_or_else(|e| e.into_inner());
            let mut added = 0usize;
            for &key in missing {
                let d2 = tile_center_dist_sq(key, center_nx, center_ny);
                if st.enqueue_one(key, d2, now) {
                    added += 1;
                }
            }
            let batch = st.take_spawn_batch();
            (added, batch)
        };
        spawn_batch(&self.core, batch);
        added_count
    }

    /// Pops one compiled tile non-blockingly with zero heap allocation and releases its
    /// `scheduled` deduplication slot.
    pub fn pop_ready(&self) -> Option<ReadyTile> {
        let mut st = self.core.state.lock().unwrap_or_else(|e| e.into_inner());
        let item = st.ready.pop_front()?;
        st.scheduled.remove(&item.key);
        Some(item)
    }

    /// Drains up to `max_count` compiled tiles non-blockingly (compat wrapper over `pop_ready`).
    pub fn drain_ready(&self, max_count: usize) -> Vec<ReadyTile> {
        let mut st = self.core.state.lock().unwrap_or_else(|e| e.into_inner());
        let n = max_count.min(st.ready.len());
        let mut out = Vec::with_capacity(n);
        for _ in 0..n {
            if let Some(item) = st.ready.pop_front() {
                st.scheduled.remove(&item.key);
                out.push(item);
            }
        }
        out
    }

    /// Total tiles pending in queue + actively compiling + waiting in `ready`.
    pub fn pending_count(&self) -> usize {
        self.core.state.lock().unwrap_or_else(|e| e.into_inner()).scheduled.len()
    }

    /// Number of tiles currently waiting in the pending queue or compiling on Rayon threads.
    pub fn in_flight_count(&self) -> usize {
        let st = self.core.state.lock().unwrap_or_else(|e| e.into_inner());
        st.pending.len() + st.active.len()
    }

    /// Number of tiles currently executing on Rayon worker threads.
    pub fn active_count(&self) -> usize {
        self.core.state.lock().unwrap_or_else(|e| e.into_inner()).active.len()
    }

    pub fn ready_count(&self) -> usize {
        self.core.state.lock().unwrap_or_else(|e| e.into_inner()).ready.len()
    }

    /// Cancels all pending, active, and un-popped ready tiles not listed in `keep`, flipping
    /// cooperative `AtomicBool` cancel tokens on stale active Rayon jobs.
    pub fn cancel_stale(&self, keep: &[TileKey]) {
        self.core.state.lock().unwrap_or_else(|e| e.into_inner()).cancel_stale(keep);
    }
}
