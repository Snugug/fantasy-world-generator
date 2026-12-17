//! Counting global allocator, CPU calibration kernel, and geometry helpers for `perf_regression_ratchet`.

use std::alloc::{GlobalAlloc, Layout, System};
use std::hint::black_box;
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

/// Fixed mixed FP + L2-stride memory reference kernel (~15–40 ms) used to normalize stage
/// durations against host CPU speed and background load.
fn run_calibration_kernel() -> f64 {
    const N: usize = 65_536;
    let mut buf = vec![0.0_f64; N];
    for (i, slot) in buf.iter_mut().enumerate() {
        *slot = (i as f64 + 1.0) * 0.000_123_456_7;
    }
    let t0 = Instant::now();
    let mut acc = 1.0_f64;
    let mut idx = 0usize;
    for _ in 0..2_500_000u32 {
        let v = buf[idx];
        acc = (acc * 0.999_999_1 + v * v + 1e-7).sqrt();
        idx = (idx.wrapping_mul(1_664_525).wrapping_add(1_013_904_223)) & (N - 1);
    }
    black_box(acc);
    t0.elapsed().as_secs_f64()
}

pub fn calibrate_ref_secs() -> f64 {
    let mut runs = [run_calibration_kernel(), run_calibration_kernel(), run_calibration_kernel()];
    runs.sort_by(|a, b| a.total_cmp(b));
    runs[1].max(1e-6)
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
