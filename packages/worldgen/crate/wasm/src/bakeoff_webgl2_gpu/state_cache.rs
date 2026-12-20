//! WebGL2 redundant-call eliminator (`GlStateCache`), 6-mode stencil specs, and non-blocking
//! 3-query hardware GPU timing ring (`EXT_disjoint_timer_query_webgl2`).

use web_sys::{WebGl2RenderingContext as GL, WebGlQuery, WebGlTexture, WebGlVertexArrayObject};

use crate::bakeoff_runtime::StencilMode;
use crate::bakeoff_webgl2::state::{
    apply_stencil_spec, stencil_spec_for_mode, symbol_stencil_spec, StencilSpec,
};

use super::programs::{ProgramBank, ProgramId};
use super::targets::MrtTargets;

/// `EXT_disjoint_timer_query_webgl2` enum constants.
pub const TIME_ELAPSED_EXT: u32 = 0x88BF;
pub const GPU_DISJOINT_EXT: u32 = 0x8FBB;
const TIMER_RING_LEN: usize = 3;

/// Tracks active GL pipeline state to eliminate redundant driver calls across draw passes.
#[derive(Default)]
pub struct GlStateCache {
    program: Option<ProgramId>,
    vao_tag: u64,
    stencil: Option<StencilSpec>,
    scissor_enabled: Option<bool>,
    scissor_rect: Option<[i32; 4]>,
    aux_write_enabled: Option<bool>,
    tex0_tag: u64,
    override_count: i32,
}

impl GlStateCache {
    pub fn reset(&mut self) {
        self.program = None;
        self.vao_tag = 0;
        self.stencil = None;
        self.scissor_enabled = None;
        self.scissor_rect = None;
        self.aux_write_enabled = None;
        self.tex0_tag = 0;
        self.override_count = -1;
    }

    #[inline]
    pub fn use_program(&mut self, gl: &GL, bank: &ProgramBank, id: ProgramId) -> bool {
        if self.program == Some(id) {
            return true;
        }
        let Some(prog) = bank.get(id) else { return false };
        gl.use_program(Some(prog));
        self.program = Some(id);
        true
    }

    #[inline]
    pub fn bind_vao(&mut self, gl: &GL, tag: u64, vao: Option<&WebGlVertexArrayObject>) {
        if self.vao_tag == tag {
            return;
        }
        gl.bind_vertex_array(vao);
        self.vao_tag = tag;
    }

    #[inline]
    pub fn set_stencil_mode(&mut self, gl: &GL, mode: StencilMode) {
        self.set_stencil(gl, stencil_spec_for_mode(mode));
    }

    #[inline]
    pub fn set_symbol_stencil(&mut self, gl: &GL, is_ocean_pass: bool) {
        self.set_stencil(gl, symbol_stencil_spec(is_ocean_pass));
    }

    #[inline]
    fn set_stencil(&mut self, gl: &GL, spec: StencilSpec) {
        if self.stencil == Some(spec) {
            return;
        }
        apply_stencil_spec(gl, spec);
        self.stencil = Some(spec);
    }

    #[inline]
    pub fn set_scissor(&mut self, gl: &GL, rect: Option<[i32; 4]>) {
        match rect {
            Some(r) => {
                if self.scissor_enabled != Some(true) {
                    gl.enable(GL::SCISSOR_TEST);
                    self.scissor_enabled = Some(true);
                }
                if self.scissor_rect != Some(r) {
                    gl.scissor(r[0], r[1], r[2], r[3]);
                    self.scissor_rect = Some(r);
                }
            }
            None => {
                if self.scissor_enabled != Some(false) {
                    gl.disable(GL::SCISSOR_TEST);
                    self.scissor_enabled = Some(false);
                }
            }
        }
    }

    #[inline]
    pub fn set_aux_write(&mut self, gl: &GL, targets: &MrtTargets, enabled: bool) {
        if self.aux_write_enabled == Some(enabled) {
            return;
        }
        targets.set_aux_write_enabled(gl, enabled);
        self.aux_write_enabled = Some(enabled);
    }

    #[inline]
    pub fn bind_tex0(&mut self, gl: &GL, tag: u64, tex: &WebGlTexture) {
        if self.tex0_tag == tag {
            return;
        }
        gl.active_texture(GL::TEXTURE0);
        gl.bind_texture(GL::TEXTURE_2D, Some(tex));
        self.tex0_tag = tag;
    }

    #[inline]
    pub fn set_line_overrides(&mut self, gl: &GL, bank: &ProgramBank, count: i32, boxes: &[f32]) {
        if self.override_count == count && count == 0 {
            return;
        }
        if let Some(ref loc) = bank.line_override_count_loc {
            gl.uniform1i(Some(loc), count);
        }
        if count > 0 {
            if let Some(ref loc) = bank.line_override_boxes_loc {
                gl.uniform4fv_with_f32_array(Some(loc), boxes);
            }
        }
        self.override_count = count;
    }
}

struct QuerySlot {
    query: WebGlQuery,
    in_flight: bool,
}

/// Non-blocking 3-query ring for `EXT_disjoint_timer_query_webgl2` (never stalls waiting for GPU).
pub struct TimerQueryRing {
    supported: bool,
    slots: Vec<QuerySlot>,
    active_slot: Option<usize>,
    cursor: usize,
    last_gpu_ms: Option<f64>,
}

impl TimerQueryRing {
    pub fn new(gl: &GL, supported: bool) -> Self {
        let mut slots = Vec::with_capacity(TIMER_RING_LEN);
        if supported {
            for _ in 0..TIMER_RING_LEN {
                if let Some(q) = gl.create_query() {
                    slots.push(QuerySlot { query: q, in_flight: false });
                }
            }
        }
        Self {
            supported: supported && !slots.is_empty(),
            slots,
            active_slot: None,
            cursor: 0,
            last_gpu_ms: None,
        }
    }

    /// Polls any finished GPU timer queries without blocking.
    pub fn poll(&mut self, gl: &GL) {
        if !self.supported {
            return;
        }
        let disjoint = gl
            .get_parameter(GPU_DISJOINT_EXT)
            .ok()
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        for slot in &mut self.slots {
            if !slot.in_flight {
                continue;
            }
            let avail = gl
                .get_query_parameter(&slot.query, GL::QUERY_RESULT_AVAILABLE)
                .as_bool()
                .unwrap_or(false);
            if !avail {
                continue;
            }
            slot.in_flight = false;
            if !disjoint {
                if let Some(ns) = gl.get_query_parameter(&slot.query, GL::QUERY_RESULT).as_f64() {
                    if ns.is_finite() && ns >= 0.0 {
                        self.last_gpu_ms = Some(ns * 1e-6);
                    }
                }
            }
        }
    }

    pub fn begin_frame(&mut self, gl: &GL) {
        self.poll(gl);
        if !self.supported || self.active_slot.is_some() {
            return;
        }
        let n = self.slots.len();
        for step in 0..n {
            let idx = (self.cursor + step) % n;
            if !self.slots[idx].in_flight {
                gl.begin_query(TIME_ELAPSED_EXT, &self.slots[idx].query);
                self.active_slot = Some(idx);
                self.cursor = (idx + 1) % n;
                return;
            }
        }
    }

    pub fn end_frame(&mut self, gl: &GL) {
        if let Some(idx) = self.active_slot.take() {
            gl.end_query(TIME_ELAPSED_EXT);
            self.slots[idx].in_flight = true;
        }
    }

    #[inline]
    pub fn take_last_gpu_ms(&mut self) -> Option<f64> {
        self.last_gpu_ms.take()
    }

    #[inline]
    pub fn last_gpu_ms(&self) -> Option<f64> {
        self.last_gpu_ms
    }

    pub fn dispose(&mut self, gl: &GL) {
        if self.active_slot.take().is_some() {
            gl.end_query(TIME_ELAPSED_EXT);
        }
        for slot in self.slots.drain(..) {
            gl.delete_query(Some(&slot.query));
        }
        self.supported = false;
        self.last_gpu_ms = None;
    }
}
