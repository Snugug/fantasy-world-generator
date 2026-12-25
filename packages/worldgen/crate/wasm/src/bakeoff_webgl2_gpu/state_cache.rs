//! WebGL2 redundant-call eliminator (`GlStateCache`): remembers the pipeline state set during a
//! frame so that a draw only issues the GL calls that change it.

use web_sys::{WebGl2RenderingContext as GL, WebGlTexture, WebGlVertexArrayObject};

use crate::bakeoff_runtime::StencilMode;
use super::gl_helpers::{
    apply_stencil_spec, stencil_spec_for_mode, symbol_stencil_spec, StencilSpec,
};

use super::programs::{ProgramBank, ProgramId};
use super::targets::MrtTargets;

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
