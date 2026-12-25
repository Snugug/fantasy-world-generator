//! A SIGPROF stack sampler for the local world bench (Linux x86-64 glibc only): no profiler or
//! kernel setting needed. `start` arms a CPU-time interval timer whose signal lands on a running
//! thread; the handler records that thread's id and return addresses. `finish` writes the raw
//! samples and the process's memory map for `.parity/bench/prof.py` to symbolize.
#![allow(clippy::missing_safety_doc)]
use std::ffi::c_void;
use std::io::Write;
use std::sync::atomic::{AtomicUsize, Ordering};

const SIGPROF: i32 = 27;
const ITIMER_PROF: i32 = 2;
const SA_RESTART_SIGINFO: i32 = 0x1000_0000 | 4;
const MAX_DEPTH: usize = 62;
const CAPACITY: usize = 48 << 20;

#[repr(C)]
struct SigAction {
    handler: usize,
    mask: [u64; 16],
    flags: i32,
    restorer: usize,
}

#[repr(C)]
struct ITimerVal {
    interval: [i64; 2],
    value: [i64; 2],
}

extern "C" {
    fn backtrace(buf: *mut *mut c_void, size: i32) -> i32;
    fn sigaction(sig: i32, act: *const SigAction, old: *mut SigAction) -> i32;
    fn setitimer(which: i32, new: *const ITimerVal, old: *mut ITimerVal) -> i32;
    fn pthread_self() -> usize;
}

static mut SAMPLES: *mut usize = std::ptr::null_mut();
static USED: AtomicUsize = AtomicUsize::new(0);

extern "C" fn on_prof(_sig: i32, _info: *mut c_void, _ctx: *mut c_void) {
    let mut frames = [std::ptr::null_mut::<c_void>(); MAX_DEPTH];
    // SAFETY: `frames` holds MAX_DEPTH pointers; SAMPLES was allocated with CAPACITY words in `start`.
    unsafe {
        let depth = backtrace(frames.as_mut_ptr(), MAX_DEPTH as i32).max(0) as usize;
        let at = USED.fetch_add(depth + 2, Ordering::Relaxed);
        if at + depth + 2 > CAPACITY || SAMPLES.is_null() {
            return;
        }
        *SAMPLES.add(at) = pthread_self();
        *SAMPLES.add(at + 1) = depth;
        for (i, f) in frames[..depth].iter().enumerate() {
            *SAMPLES.add(at + 2 + i) = *f as usize;
        }
    }
}

fn arm(usec: i64) {
    let t = ITimerVal { interval: [0, usec], value: [0, usec] };
    // SAFETY: a valid itimerval; no old value wanted.
    unsafe { setitimer(ITIMER_PROF, &t, std::ptr::null_mut()) };
}

/// Starts sampling every `usec` microseconds of process CPU time.
pub fn start(usec: i64) {
    let mut warm = [std::ptr::null_mut::<c_void>(); 4];
    let buf = Box::leak(vec![0usize; CAPACITY].into_boxed_slice());
    // SAFETY: the first `backtrace` call loads the unwinder outside the handler; the handler is
    // installed before the timer is armed and SAMPLES is set before either.
    unsafe {
        backtrace(warm.as_mut_ptr(), 4);
        SAMPLES = buf.as_mut_ptr();
        let act = SigAction { handler: on_prof as *const () as usize, mask: [0; 16], flags: SA_RESTART_SIGINFO, restorer: 0 };
        sigaction(SIGPROF, &act, std::ptr::null_mut());
    }
    USED.store(0, Ordering::Relaxed);
    arm(usec);
}

/// Stops the timer; `resume` starts it again.
pub fn pause() {
    arm(0);
}

/// Samples again every `usec` microseconds after a `pause`.
pub fn resume(usec: i64) {
    arm(usec);
}

/// Stops sampling and writes `<path>.raw` (native-endian words) and `<path>.maps`.
pub fn finish(path: &str) {
    arm(0);
    let used = USED.load(Ordering::Relaxed).min(CAPACITY);
    // SAFETY: the timer is disarmed and `used` words of SAMPLES were written.
    let words = unsafe { std::slice::from_raw_parts(SAMPLES, used) };
    let mut out = std::io::BufWriter::new(std::fs::File::create(format!("{path}.raw")).expect("raw"));
    out.write_all(&(unsafe { pthread_self() }).to_ne_bytes()).expect("write");
    for w in words {
        out.write_all(&w.to_ne_bytes()).expect("write");
    }
    let maps = std::fs::read("/proc/self/maps").expect("maps");
    std::fs::write(format!("{path}.maps"), maps).expect("write maps");
}
