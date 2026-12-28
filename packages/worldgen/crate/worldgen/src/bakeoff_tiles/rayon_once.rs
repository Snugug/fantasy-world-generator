//! Deadlock-free single-flight lazy cell (`RayonOnceCell<T>`) safe across concurrent Rayon tasks.
//!
//! Avoids calling `rayon::yield_now()` while waiting so waiters never steal arbitrary global
//! `rayon::spawn` tasks onto their own stacks (preventing WASM stack overflow and multi-thread
//! stack-inversion cycles), and tracks the computing thread's tag to break same-thread re-entry
//! if an `init()` closure runs nested Rayon work-stealing.

use std::sync::atomic::{AtomicU64, AtomicU8, Ordering};
use std::sync::OnceLock;

const EMPTY: u8 = 0;
const COMPUTING: u8 = 1;
const READY: u8 = 2;

static NEXT_THREAD_TAG: AtomicU64 = AtomicU64::new(1);

thread_local! {
    static THREAD_TAG: u64 = NEXT_THREAD_TAG.fetch_add(1, Ordering::Relaxed);
}

#[inline]
fn current_thread_tag() -> u64 {
    THREAD_TAG.with(|&tag| tag)
}

/// Single-flight lazy cell safe to call concurrently from Rayon worker pools.
pub struct RayonOnceCell<T> {
    state: AtomicU8,
    owner: AtomicU64,
    value: OnceLock<T>,
}

struct ResetOnPanic<'a>(&'a AtomicU8, &'a AtomicU64, bool);

impl Drop for ResetOnPanic<'_> {
    fn drop(&mut self) {
        if !self.2 {
            self.1.store(0, Ordering::Release);
            let _ = self.0.compare_exchange(COMPUTING, EMPTY, Ordering::AcqRel, Ordering::Acquire);
        }
    }
}

impl<T> RayonOnceCell<T> {
    #[inline]
    pub const fn new() -> Self {
        Self { state: AtomicU8::new(EMPTY), owner: AtomicU64::new(0), value: OnceLock::new() }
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

    /// Single-flight initialization that prevents both stack-inversion cycles and self-reentry.
    pub fn get_or_init<F: FnOnce() -> T>(&self, init: F) -> &T {
        if self.state.load(Ordering::Acquire) == READY {
            return self.value.get().expect("RayonOnceCell READY without value");
        }
        let my_tag = current_thread_tag();
        let mut init = Some(init);
        let mut spins = 0u32;
        loop {
            if self.state.load(Ordering::Acquire) == READY {
                return self.value.get().expect("RayonOnceCell READY without value");
            }
            if self.state.compare_exchange(EMPTY, COMPUTING, Ordering::AcqRel, Ordering::Acquire).is_ok() {
                self.owner.store(my_tag, Ordering::Release);
                let mut guard = ResetOnPanic(&self.state, &self.owner, false);
                let val = (init.take().expect("init consumed once"))();
                let _ = self.value.set(val);
                self.owner.store(0, Ordering::Release);
                self.state.store(READY, Ordering::Release);
                guard.2 = true;
                return self.value.get().expect("RayonOnceCell just initialized");
            }
            // Same-thread re-entry (e.g. nested Rayon work-stealing popped another task that needs
            // this cell while our outer frame is still computing it): compute inline to break cycle.
            if self.owner.load(Ordering::Acquire) == my_tag {
                let val = (init.take().expect("init consumed once"))();
                let _ = self.value.set(val);
                self.state.store(READY, Ordering::Release);
                return self.value.get().expect("RayonOnceCell re-entrantly initialized");
            }
            if spins < 32 {
                spins += 1;
                std::hint::spin_loop();
            } else {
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
