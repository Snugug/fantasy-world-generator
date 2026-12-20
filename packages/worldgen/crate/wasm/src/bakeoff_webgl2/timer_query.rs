//! Non-blocking 3-slot `EXT_disjoint_timer_query_webgl2` ring reading completed frame `N - 2`
//! GPU execution time in milliseconds without stalling the pipeline.

use web_sys::{WebGl2RenderingContext as GL, WebGlQuery};

pub const TIME_ELAPSED_EXT: u32 = 0x88BF;
pub const GPU_DISJOINT_EXT: u32 = 0x8FBB;
const RING_LEN: usize = 3;

/// Triple-buffered WebGL2 disjoint timer query ring.
pub struct TimerQueryRing {
    supported: bool,
    queries: [Option<WebGlQuery>; RING_LEN],
    in_flight: [bool; RING_LEN],
    write_idx: usize,
    active_slot: Option<usize>,
    last_gpu_ms: Option<f64>,
}

impl TimerQueryRing {
    pub fn new(gl: &GL) -> Self {
        let supported = gl
            .get_extension("EXT_disjoint_timer_query_webgl2")
            .ok()
            .flatten()
            .is_some();
        let mut queries: [Option<WebGlQuery>; RING_LEN] = [None, None, None];
        let mut ok = supported;
        if supported {
            for slot in &mut queries {
                if let Some(q) = gl.create_query() {
                    *slot = Some(q);
                } else {
                    ok = false;
                    break;
                }
            }
            if !ok {
                for slot in &mut queries {
                    if let Some(q) = slot.take() {
                        gl.delete_query(Some(&q));
                    }
                }
            } else {
                // Clear any stale disjoint state prior to the first measurement.
                let _ = gl.get_parameter(GPU_DISJOINT_EXT);
            }
        }
        Self {
            supported: ok,
            queries,
            in_flight: [false; RING_LEN],
            write_idx: 0,
            active_slot: None,
            last_gpu_ms: None,
        }
    }

    fn poll_slot(&mut self, gl: &GL, idx: usize) -> Option<f64> {
        if !self.in_flight[idx] {
            return None;
        }
        let q = self.queries[idx].as_ref()?;
        let available = gl
            .get_query_parameter(q, GL::QUERY_RESULT_AVAILABLE)
            .as_bool()
            .unwrap_or(false);
        if !available {
            return None;
        }
        self.in_flight[idx] = false;
        let ns = gl.get_query_parameter(q, GL::QUERY_RESULT).as_f64();
        let disjoint = gl
            .get_parameter(GPU_DISJOINT_EXT)
            .ok()
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        if disjoint {
            return None;
        }
        ns.filter(|v| v.is_finite() && *v >= 0.0).map(|v| v * 1e-6)
    }

    /// Non-blockingly harvests frame `N - 2` (and any overdue write slot), then starts timing
    /// the current frame if the write slot is free.
    pub fn begin_frame(&mut self, gl: &GL) {
        self.last_gpu_ms = None;
        if !self.supported || self.active_slot.is_some() {
            return;
        }
        let read_idx = (self.write_idx + 1) % RING_LEN;
        if let Some(ms) = self.poll_slot(gl, read_idx) {
            self.last_gpu_ms = Some(ms);
        }
        if self.in_flight[self.write_idx] {
            if let Some(ms) = self.poll_slot(gl, self.write_idx) {
                if self.last_gpu_ms.is_none() {
                    self.last_gpu_ms = Some(ms);
                }
            }
        }
        if !self.in_flight[self.write_idx] {
            if let Some(q) = self.queries[self.write_idx].as_ref() {
                gl.begin_query(TIME_ELAPSED_EXT, q);
                self.active_slot = Some(self.write_idx);
            }
        }
    }

    /// Ends the active GPU timer query for this frame and advances the ring cursor.
    pub fn end_frame(&mut self, gl: &GL) {
        let Some(slot) = self.active_slot.take() else {
            return;
        };
        gl.end_query(TIME_ELAPSED_EXT);
        self.in_flight[slot] = true;
        self.write_idx = (slot + 1) % RING_LEN;
    }

    /// Returns the most recently harvested completed GPU frame duration in ms, if available.
    #[inline]
    pub fn last_gpu_ms(&self) -> Option<f64> {
        self.last_gpu_ms
    }

    pub fn dispose(&mut self, gl: &GL) {
        if self.active_slot.take().is_some() {
            gl.end_query(TIME_ELAPSED_EXT);
        }
        for slot in &mut self.queries {
            if let Some(q) = slot.take() {
                gl.delete_query(Some(&q));
            }
        }
        self.in_flight = [false; RING_LEN];
        self.supported = false;
        self.last_gpu_ms = None;
    }
}
