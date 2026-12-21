//! Cooperative Rayon-safe single-flight lazy cell (`RayonOnceCell<T>`).
//!
//! Unlike `std::sync::OnceLock::get_or_init`, waiters yield back to Rayon's work-stealing loop
//! (`rayon::yield_now()`) instead of blocking OS/WASM worker threads in `atomic.wait32`, preventing
//! thread-pool starvation deadlocks when `init()` itself runs nested Rayon parallelism.

use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::OnceLock;

const EMPTY: u8 = 0;
const COMPUTING: u8 = 1;
const READY: u8 = 2;

/// Single-flight lazy cell safe to call concurrently from nested Rayon tasks.
pub struct RayonOnceCell<T> {
    state: AtomicU8,
    value: OnceLock<T>,
}

struct ResetOnPanic<'a>(&'a AtomicU8, bool);

impl Drop for ResetOnPanic<'_> {
    fn drop(&mut self) {
        if !self.1 {
            self.0.store(EMPTY, Ordering::Release);
        }
    }
}

impl<T> RayonOnceCell<T> {
    #[inline]
    pub const fn new() -> Self {
        Self { state: AtomicU8::new(EMPTY), value: OnceLock::new() }
    }

    /// Initializes the cell from an already-computed value (used during single-threaded setup).
    #[inline]
    pub fn set_precomputed(&self, val: T) {
        let _ = self.value.set(val);
        self.state.store(READY, Ordering::Release);
    }

    /// Lock-free O(1) read if already initialized.
    #[inline]
    pub fn get(&self) -> Option<&T> {
        if self.state.load(Ordering::Acquire) == READY {
            self.value.get()
        } else {
            None
        }
    }

    /// Single-flight initialization that yields cooperatively to Rayon instead of blocking threads.
    pub fn get_or_init<F: FnOnce() -> T>(&self, init: F) -> &T {
        if self.state.load(Ordering::Acquire) == READY {
            return self.value.get().expect("RayonOnceCell READY without value");
        }
        let mut init = Some(init);
        loop {
            if self.state.load(Ordering::Acquire) == READY {
                return self.value.get().expect("RayonOnceCell READY without value");
            }
            if self.state.compare_exchange(EMPTY, COMPUTING, Ordering::AcqRel, Ordering::Acquire).is_ok() {
                let mut guard = ResetOnPanic(&self.state, false);
                let val = (init.take().expect("init consumed once"))();
                let _ = self.value.set(val);
                self.state.store(READY, Ordering::Release);
                guard.1 = true;
                return self.value.get().expect("RayonOnceCell just initialized");
            }
            if matches!(rayon::yield_now(), None | Some(rayon::Yield::Idle)) {
                std::thread::yield_now();
            }
        }
    }
}

impl<T> Default for RayonOnceCell<T> {
    fn default() -> Self {
        Self::new()
    }
}
