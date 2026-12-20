//! Non-blocking Rayon tile compilation scheduler (`TileScheduler`) and deterministic bounded LRU
//! GPU tile cache (`LruTileCache`) shared by Candidates B & C.

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use fmg_worldgen::bakeoff_tiles::{
    compile_slice_tile, CompiledSliceTile, GlyphMetricsTable, SliceTileCache,
};
use fmg_worldgen::loaded_world::LoadedWorld;

use super::camera::TileKey;

/// Default bounded GPU tile cache capacity matching `TileGpuCache` (`384`).
pub const DEFAULT_TILE_CACHE_CAPACITY: usize = 384;

/// A compiled representative slice tile delivered asynchronously from a Rayon worker thread.
#[derive(Clone, Debug)]
pub struct ReadyTile {
    pub key: TileKey,
    pub tile: CompiledSliceTile,
    pub compile_ms: f64,
}

#[cfg(target_arch = "wasm32")]
fn now_ms() -> f64 {
    use wasm_bindgen::JsCast;
    js_sys::global()
        .dyn_into::<web_sys::WorkerGlobalScope>()
        .ok()
        .and_then(|g| g.performance())
        .map(|p| p.now())
        .unwrap_or_else(js_sys::Date::now)
}

#[cfg(not(target_arch = "wasm32"))]
fn now_ms() -> f64 {
    use std::sync::OnceLock;
    use std::time::Instant;
    static EPOCH: OnceLock<Instant> = OnceLock::new();
    EPOCH.get_or_init(Instant::now).elapsed().as_secs_f64() * 1000.0
}

/// Non-blocking Rayon tile compiler queue owned by a single `OffscreenCanvas` worker engine.
///
/// Missing tiles are dispatched onto `wasm-bindgen-rayon` worker threads via `rayon::spawn` and
/// drained non-blockingly on each `rAF` tick.
pub struct TileScheduler {
    world: Arc<LoadedWorld>,
    cache: Arc<SliceTileCache>,
    atlas: Arc<GlyphMetricsTable>,
    in_flight: Arc<Mutex<HashMap<TileKey, u64>>>,
    ready: Arc<Mutex<VecDeque<ReadyTile>>>,
    next_token: Arc<AtomicU64>,
}

impl TileScheduler {
    pub fn new(
        world: Arc<LoadedWorld>,
        cache: Arc<SliceTileCache>,
        atlas: Arc<GlyphMetricsTable>,
    ) -> Self {
        Self {
            world,
            cache,
            atlas,
            in_flight: Arc::new(Mutex::new(HashMap::new())),
            ready: Arc::new(Mutex::new(VecDeque::new())),
            next_token: Arc::new(AtomicU64::new(1)),
        }
    }

    #[inline]
    pub fn world(&self) -> &Arc<LoadedWorld> {
        &self.world
    }

    #[inline]
    pub fn cache(&self) -> &Arc<SliceTileCache> {
        &self.cache
    }

    #[inline]
    pub fn atlas(&self) -> &Arc<GlyphMetricsTable> {
        &self.atlas
    }

    #[inline]
    pub fn capital_coord(&self) -> (f64, f64) {
        self.cache.capital_coord()
    }

    #[inline]
    pub fn world_bounds(&self) -> [f64; 4] {
        let b = &self.world.state.meta.bounds;
        [b.min_lon, b.min_lat, b.max_lon, b.max_lat]
    }

    #[inline]
    pub fn planet_radius_m(&self) -> f64 {
        self.world.state.meta.planet_radius_meters
    }

    /// Enqueues `key` onto the Rayon worker pool if not already in flight.
    /// Returns `true` when newly dispatched, `false` if deduplicated.
    pub fn request_tile(&self, key: TileKey) -> bool {
        let token = {
            let mut flight = self.in_flight.lock().unwrap_or_else(|e| e.into_inner());
            if flight.contains_key(&key) {
                return false;
            }
            let tok = self.next_token.fetch_add(1, Ordering::Relaxed);
            flight.insert(key, tok);
            tok
        };

        let world = Arc::clone(&self.world);
        let cache = Arc::clone(&self.cache);
        let atlas = Arc::clone(&self.atlas);
        let in_flight = Arc::clone(&self.in_flight);
        let ready = Arc::clone(&self.ready);

        rayon::spawn(move || {
            let active = {
                let flight = in_flight.lock().unwrap_or_else(|e| e.into_inner());
                flight.get(&key).copied() == Some(token)
            };
            if !active {
                return;
            }
            let t0 = now_ms();
            let tile = compile_slice_tile(&world, &cache, &atlas, key.z, key.x, key.y);
            let compile_ms = (now_ms() - t0).max(0.0);

            let still_wanted = {
                let mut flight = in_flight.lock().unwrap_or_else(|e| e.into_inner());
                if flight.get(&key).copied() == Some(token) {
                    flight.remove(&key);
                    true
                } else {
                    false
                }
            };
            if still_wanted {
                let mut q = ready.lock().unwrap_or_else(|e| e.into_inner());
                q.push_back(ReadyTile { key, tile, compile_ms });
            }
        });
        true
    }

    /// Drains up to `max_count` compiled tiles non-blockingly for GPU upload during the current frame.
    pub fn drain_ready(&self, max_count: usize) -> Vec<ReadyTile> {
        let mut q = self.ready.lock().unwrap_or_else(|e| e.into_inner());
        let n = max_count.min(q.len());
        let mut out = Vec::with_capacity(n);
        for _ in 0..n {
            if let Some(item) = q.pop_front() {
                out.push(item);
            }
        }
        out
    }

    /// Number of tiles currently compiling on Rayon threads plus queued in `ready`.
    pub fn pending_count(&self) -> usize {
        self.in_flight_count() + self.ready_count()
    }

    pub fn in_flight_count(&self) -> usize {
        self.in_flight.lock().unwrap_or_else(|e| e.into_inner()).len()
    }

    pub fn ready_count(&self) -> usize {
        self.ready.lock().unwrap_or_else(|e| e.into_inner()).len()
    }

    /// Cancels any in-flight or un-drained ready tiles not listed in `keep`.
    pub fn cancel_stale(&self, keep: &[TileKey]) {
        {
            let mut flight = self.in_flight.lock().unwrap_or_else(|e| e.into_inner());
            flight.retain(|k, _| keep.contains(k));
        }
        {
            let mut q = self.ready.lock().unwrap_or_else(|e| e.into_inner());
            q.retain(|item| keep.contains(&item.key));
        }
    }
}

struct CacheEntry<T> {
    value: T,
    last_used: u64,
    pinned: bool,
}

/// Generic bounded LRU GPU tile cache returning evicted entries for deterministic GPU cleanup.
pub struct LruTileCache<T> {
    capacity: usize,
    tick: u64,
    entries: HashMap<TileKey, CacheEntry<T>>,
}

impl<T> Default for LruTileCache<T> {
    fn default() -> Self {
        Self::new(DEFAULT_TILE_CACHE_CAPACITY)
    }
}

impl<T> LruTileCache<T> {
    pub fn new(capacity: usize) -> Self {
        let cap = capacity.max(1);
        Self { capacity: cap, tick: 0, entries: HashMap::with_capacity(cap) }
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    #[inline]
    pub fn capacity(&self) -> usize {
        self.capacity
    }

    #[inline]
    pub fn contains(&self, key: TileKey) -> bool {
        self.entries.contains_key(&key)
    }

    #[inline]
    pub fn peek(&self, key: TileKey) -> Option<&T> {
        self.entries.get(&key).map(|e| &e.value)
    }

    pub fn get(&mut self, key: TileKey) -> Option<&T> {
        self.tick = self.tick.wrapping_add(1);
        let tick = self.tick;
        let entry = self.entries.get_mut(&key)?;
        entry.last_used = tick;
        Some(&entry.value)
    }

    pub fn get_mut(&mut self, key: TileKey) -> Option<&mut T> {
        self.tick = self.tick.wrapping_add(1);
        let tick = self.tick;
        let entry = self.entries.get_mut(&key)?;
        entry.last_used = tick;
        Some(&mut entry.value)
    }

    /// Inserts `value` at `key` (unpinned) and returns any replaced or LRU-evicted entries.
    pub fn insert(&mut self, key: TileKey, value: T) -> Vec<(TileKey, T)> {
        self.insert_pinned(key, value, false)
    }

    /// Inserts `value` at `key` with optional pinning and returns any replaced/evicted entries.
    pub fn insert_pinned(&mut self, key: TileKey, value: T, pinned: bool) -> Vec<(TileKey, T)> {
        let mut evicted = Vec::new();
        self.tick = self.tick.wrapping_add(1);
        if let Some(old) = self.entries.insert(key, CacheEntry { value, last_used: self.tick, pinned }) {
            evicted.push((key, old.value));
        }
        while self.entries.len() > self.capacity {
            let victim = self
                .entries
                .iter()
                .filter(|(_, e)| !e.pinned)
                .min_by_key(|(k, e)| (e.last_used, **k))
                .map(|(k, _)| *k);
            let Some(vkey) = victim else {
                break;
            };
            if let Some(old) = self.entries.remove(&vkey) {
                evicted.push((vkey, old.value));
            }
        }
        evicted
    }

    pub fn remove(&mut self, key: TileKey) -> Option<T> {
        self.entries.remove(&key).map(|e| e.value)
    }

    /// Drains all cached entries so the caller can destroy their GPU resources cleanly.
    pub fn clear(&mut self) -> Vec<(TileKey, T)> {
        self.entries.drain().map(|(k, e)| (k, e.value)).collect()
    }

    pub fn keys(&self) -> Vec<TileKey> {
        self.entries.keys().copied().collect()
    }
}
