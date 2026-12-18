//! Counting global allocator and geometry helpers for `perf_regression_ratchet`.

use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;

pub struct CountingAlloc;

static ALLOC_COUNT: AtomicU64 = AtomicU64::new(0);
static ALLOC_BYTES: AtomicU64 = AtomicU64::new(0);

unsafe impl GlobalAlloc for CountingAlloc {
    #[inline]
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        ALLOC_COUNT.fetch_add(1, Ordering::Relaxed);
        ALLOC_BYTES.fetch_add(layout.size() as u64, Ordering::Relaxed);
        unsafe { System.alloc(layout) }
    }

    #[inline]
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        ALLOC_COUNT.fetch_add(1, Ordering::Relaxed);
        ALLOC_BYTES.fetch_add(layout.size() as u64, Ordering::Relaxed);
        unsafe { System.alloc_zeroed(layout) }
    }

    #[inline]
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        ALLOC_COUNT.fetch_add(1, Ordering::Relaxed);
        ALLOC_BYTES.fetch_add(new_size as u64, Ordering::Relaxed);
        unsafe { System.realloc(ptr, layout, new_size) }
    }

    #[inline]
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        unsafe { System.dealloc(ptr, layout) }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct StageSample {
    pub name: &'static str,
    pub secs: f64,
    pub allocs: u64,
    pub bytes: u64,
}

pub fn measure<T>(name: &'static str, f: impl FnOnce() -> T) -> (T, StageSample) {
    let a0 = ALLOC_COUNT.load(Ordering::Relaxed);
    let b0 = ALLOC_BYTES.load(Ordering::Relaxed);
    let t0 = Instant::now();
    let val = f();
    let secs = t0.elapsed().as_secs_f64();
    let allocs = ALLOC_COUNT.load(Ordering::Relaxed).saturating_sub(a0);
    let bytes = ALLOC_BYTES.load(Ordering::Relaxed).saturating_sub(b0);
    (val, StageSample { name, secs, allocs, bytes })
}

pub fn ring_area_f64(flat: &[f64]) -> f64 {
    let n = flat.len() >> 1;
    let mut sum = 0.0;
    for i in 0..n {
        let j = (i + 1) % n;
        sum += flat[i * 2] * flat[j * 2 + 1] - flat[j * 2] * flat[i * 2 + 1];
    }
    sum.abs() * 0.5
}

/// The area of triangles laid out as `[x, y, blend]` per corner.
pub fn tris_area_xyb(tris: &[f64]) -> f64 {
    let mut sum = 0.0;
    for t in tris.as_chunks::<9>().0 {
        sum += ((t[3] - t[0]) * (t[7] - t[1]) - (t[4] - t[1]) * (t[6] - t[0])).abs() * 0.5;
    }
    sum
}
