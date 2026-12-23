//! Dense, generation-stamped maps from small integer keys (cell ids,
//! search states) for the generator's many short searches. `get` / `insert` behave exactly like
//! a `Map`'s (or `FxHashMap`'s) for lookups; iteration order is not offered, so they only replace
//! maps whose order is never observed.

use std::cell::RefCell;

pub struct DenseMap<T: Copy + Default> {
    vals: Vec<T>,
    stamp: Vec<u32>,
    gen: u32,
}

impl<T: Copy + Default> DenseMap<T> {
    pub fn new() -> Self {
        DenseMap { vals: Vec::new(), stamp: Vec::new(), gen: 1 }
    }

    /// Empties the map (O(1)).
    #[inline]
    pub fn clear(&mut self) {
        self.gen = self.gen.wrapping_add(1);
        if self.gen == 0 {
            self.stamp.fill(0);
            self.gen = 1;
        }
    }

    #[inline]
    pub fn get(&self, k: usize) -> Option<T> {
        if k < self.stamp.len() && self.stamp[k] == self.gen {
            Some(self.vals[k])
        } else {
            None
        }
    }

    /// Ensures backing storage can hold keys `0..cap` in one allocation without doubling churn.
    #[inline]
    pub fn ensure_capacity(&mut self, cap: usize) {
        if self.stamp.len() < cap {
            self.stamp.resize(cap, 0);
            self.vals.resize(cap, T::default());
        }
    }

    #[inline]
    pub fn insert(&mut self, k: usize, v: T) {
        if k >= self.stamp.len() {
            let n = (k + 1).max(self.stamp.len() * 2).max(64);
            self.stamp.resize(n, 0);
            self.vals.resize(n, T::default());
        }
        self.stamp[k] = self.gen;
        self.vals[k] = v;
    }
}

impl<T: Copy + Default> Default for DenseMap<T> {
    fn default() -> Self {
        Self::new()
    }
}

thread_local! {
    static F64_POOL: RefCell<Vec<DenseMap<f64>>> = const { RefCell::new(Vec::new()) };
    static USIZE_POOL: RefCell<Vec<DenseMap<usize>>> = const { RefCell::new(Vec::new()) };
}

/// Runs `f` with an empty `DenseMap<f64>` (reused across calls; nesting is fine).
pub fn with_f64_map<R>(f: impl FnOnce(&mut DenseMap<f64>) -> R) -> R {
    let mut m = F64_POOL.with(|p| p.borrow_mut().pop()).unwrap_or_default();
    m.clear();
    let r = f(&mut m);
    F64_POOL.with(|p| p.borrow_mut().push(m));
    r
}

/// Runs `f` with an empty `DenseMap<f64>` pre-sized for `cap` keys (zero doubling churn).
pub fn with_f64_map_sized<R>(cap: usize, f: impl FnOnce(&mut DenseMap<f64>) -> R) -> R {
    let mut m = F64_POOL.with(|p| p.borrow_mut().pop()).unwrap_or_default();
    m.clear();
    m.ensure_capacity(cap);
    let r = f(&mut m);
    F64_POOL.with(|p| p.borrow_mut().push(m));
    r
}

/// Runs `f` with an empty `DenseMap<usize>` (reused across calls; nesting is fine).
pub fn with_usize_map<R>(f: impl FnOnce(&mut DenseMap<usize>) -> R) -> R {
    let mut m = USIZE_POOL.with(|p| p.borrow_mut().pop()).unwrap_or_default();
    m.clear();
    let r = f(&mut m);
    USIZE_POOL.with(|p| p.borrow_mut().push(m));
    r
}

/// Drops thread-local pooled maps so WASM linear memory does not retain buffers across worlds.
pub(crate) fn clear_dense_pools_tls() {
    F64_POOL.with(|p| p.borrow_mut().clear());
    USIZE_POOL.with(|p| p.borrow_mut().clear());
}
