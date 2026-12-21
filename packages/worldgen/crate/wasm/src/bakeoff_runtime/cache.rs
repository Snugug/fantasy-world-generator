//! Deterministic bounded LRU GPU tile cache (`LruTileCache`) backed by `FxHashMap`
//! with zoom-based pinning (`DEFAULT_PIN_MAX_ZOOM = 5`, matching `OVERVIEW_ZOOM = 5.0`).

use rustc_hash::FxHashMap;

use super::camera::TileKey;

/// Default bounded GPU tile cache capacity matching `TileGpuCache` (`384`).
pub const DEFAULT_TILE_CACHE_CAPACITY: usize = 384;

/// Default maximum zoom level pinned in the GPU tile cache (`z <= 5`, matching `OVERVIEW_ZOOM`).
pub const DEFAULT_PIN_MAX_ZOOM: u32 = 5;

/// Returns `true` if tiles at zoom `z` should be pinned in the LRU cache by default.
#[inline]
pub const fn should_pin_zoom(z: u32) -> bool {
    z <= DEFAULT_PIN_MAX_ZOOM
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
    entries: FxHashMap<TileKey, CacheEntry<T>>,
}

impl<T> Default for LruTileCache<T> {
    fn default() -> Self {
        Self::new(DEFAULT_TILE_CACHE_CAPACITY)
    }
}

impl<T> LruTileCache<T> {
    pub fn new(capacity: usize) -> Self {
        let cap = capacity.max(1);
        Self {
            capacity: cap,
            tick: 0,
            entries: FxHashMap::with_capacity_and_hasher(cap, Default::default()),
        }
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

    /// Inserts `value` at `key`, pinning automatically when `key.z <= DEFAULT_PIN_MAX_ZOOM`.
    pub fn insert_default_pinned(&mut self, key: TileKey, value: T) -> Vec<(TileKey, T)> {
        self.insert_pinned(key, value, should_pin_zoom(key.z))
    }

    /// Inserts `value` at `key` with optional pinning and returns any replaced/evicted entries.
    pub fn insert_pinned(&mut self, key: TileKey, value: T, pinned: bool) -> Vec<(TileKey, T)> {
        let mut evicted = Vec::new();
        self.tick = self.tick.wrapping_add(1);
        let entry = CacheEntry { value, last_used: self.tick, pinned };
        if let Some(old) = self.entries.insert(key, entry) {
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
